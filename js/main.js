/**
 * Atlas bootstrap: wires the store, viewport, markers, folio, trail and search
 * together. Campaign content is never referenced here – it all comes from
 * data/atlas.json and the location files it lists.
 */

import { AtlasStore } from './store.js';
import { Viewport } from './viewport.js';
import { MarkerLayer, escapeHTML } from './markers.js';
import { Folio } from './folio.js';
import { Archive } from './archive.js';
import { Eras } from './eras.js';
import { FogOfWar } from './fog.js';
import { typeOf, glyphSVG } from './types.js';
import { pickTerritory, territoryInfo, isTerritory } from './territories.js';

const $ = (id) => document.getElementById(id);

const els = {
  stage: $('stage'),
  world: $('world'),
  image: $('world-image'),
  areas: $('areas'),
  markers: $('markers'),
  title: $('atlas-title'),
  trail: $('trail'),
  seekInput: $('seek-input'),
  seekResults: $('seek-results'),
  folio: $('folio'),
  folioBody: $('folio-body'),
  folioClose: $('folio-close'),
  helm: $('helm'),
  hint: $('hint'),
  toast: $('toast'),
  tip: $('territory-tip'),
  modeBtn: document.querySelector('[data-action="mode"]'),
  archive: $('archive'),
  era: $('era'),
  atlas: $('atlas'),
  archiveBtn: $('archive-btn'),
  compass: document.querySelector('[data-action="north"] svg'),
};

const store = new AtlasStore();
const state = { mapId: null, selected: null };
let markers;
let folio;
let archive;
let eras = null;        // the ages of the world, if data/eras.json is there
let editor = null;
let fog = null;          // the fog of war over unnamed lands
let world3d = null;      // the 3D atlas, loaded on first use
let worldLoading = null;
let autoViewOn = false;  // zoom-driven view changes, live once the atlas has booted
const is3D = () => !!world3d?.active;

const viewport = new Viewport(els.stage, els.world, {
  onChange: () => { if (markers) markers.update(); watchZoom(); },
});
viewport.onZoomInput = noteZoomInput;

/* ---------- maps ---------- */

async function showMap(mapId) {
  const map = store.map(mapId);
  if (!map) { console.error(`[atlas] Unknown map "${mapId}"`); return; }
  if (state.mapId === mapId) return;
  const first = state.mapId === null;
  state.mapId = mapId;

  if (!first) els.stage.classList.add('is-swapping');
  const img = els.image;
  img.src = map.image;
  try { await img.decode(); } catch { /* the load event will still paint it */ }
  if (state.mapId !== mapId) return; // another switch overtook this one

  viewport.setMap(map.width, map.height, { maxZoom: map.maxZoom });
  markers.render(mapId);
  if (state.selected) markers.select(state.selected);
  document.documentElement.style.setProperty('--sea', map.background || '');
  requestAnimationFrame(() => els.stage.classList.remove('is-swapping'));
  renderTrail();
  if (fog) fog.canvas.hidden = mapId !== store.atlas.rootMap;
  // The relief model is of the world map; sub-maps stay illustrated.
  els.modeBtn.hidden = mapId !== store.atlas.rootMap || !canRaise;
}

/* ---------- selection ---------- */

async function select(id, { fly = true, history = true } = {}) {
  const loc = store.get(id);
  if (!loc) { toast(`No place called “${id}” is recorded.`); return; }
  // A place that does not stand in the era being shown brings the map back to the present.
  if (eras && Array.isArray(loc.at) && !store.inEra(loc)) {
    eras.goTo('present');
    toast(`${loc.name || loc.id} is not known in that age, so the map has returned to the present.`);
  }
  state.selected = loc.id;

  // A place whose own map is open stays there; anything else goes to its map.
  const insideOwnMap = loc.submap && loc.submap === state.mapId;
  const mapId = store.mapOf(loc);
  if (!insideOwnMap && mapId !== state.mapId) {
    if (is3D()) await leave3D();
    await showMap(mapId);
  }
  if (insideOwnMap) fly = false;

  markers.select(loc.id);
  world3d?.setSelected(isTerritory(loc) ? loc.id : null);
  folio.show(loc);
  updateInsets();
  renderTrail();
  if (history) setHash(loc.id);
  if (fly && Array.isArray(loc.at)) flyToLocation(loc);
  editor?.onSelect(loc);
}

function deselect() {
  state.selected = null;
  markers.select(null);
  world3d?.setSelected(null);
  folio.hide();
  updateInsets();
  renderTrail();
  setHash('');
  editor?.onSelect(null);
}

function flyToLocation(loc) {
  const { at, extent } = markers.focusFor(loc);
  const type = typeOf(loc);
  const [lo, hi] = loc.zoom || type.zoom || [0, Infinity];
  const fit = viewport.fitScale;
  let z;
  if (extent) {
    const { left, right, top, bottom } = viewport.insets;
    const freeW = viewport.vw - left - right;
    const freeH = viewport.vh - top - bottom;
    const s = Math.min(freeW / (extent[0] || 1), freeH / (extent[1] || 1)) * 0.72;
    z = s / fit;
  } else if (type.marker === 'label') {
    z = Math.max(currentZoom(), lo + 0.2, 1.2);
  } else {
    z = Math.max(currentZoom(), lo * 1.25, 1.8);
  }
  z = Math.min(z, Number.isFinite(hi) ? hi * 0.95 : z);
  if (is3D() || world3d?.busy) world3d.focus(at, z);
  else viewport.flyTo(at[0], at[1], z * fit);
}

/** Zoom in the 2D sense (1 = whole map fits), whichever view is showing. */
function currentZoom() {
  return is3D() ? world3d.adapter.zoom : viewport.zoom;
}

function updateInsets() {
  const f = els.folio;
  // offset* ignores the slide-in transform, so this is right mid-animation too.
  if (!folio.isOpen) viewport.setInsets({ right: 0, bottom: 0 });
  else if (window.innerWidth <= 720) viewport.setInsets({ right: 0, bottom: window.innerHeight - f.offsetTop });
  else viewport.setInsets({ right: window.innerWidth - f.offsetLeft, bottom: 0 });
  world3d?.setInsets(viewport.insets);
}

async function openSubmap(ownerId) {
  const owner = store.get(ownerId);
  if (!owner?.submap) return;
  await showMap(owner.submap);
  select(owner.id, { fly: false });
}

/** Leave a place's own map for the map it sits on. */
async function closeSubmap(ownerId) {
  const owner = store.get(ownerId);
  if (!owner) return;
  await showMap(store.mapOf(owner));
  select(owner.id);
}

/* ---------- trail (breadcrumbs) ---------- */

function renderTrail() {
  const sel = state.selected && store.get(state.selected);
  let chain = sel ? store.ancestry(sel) : [];
  if (!sel && state.mapId !== store.atlas.rootMap) {
    const owner = store.ownerOfMap(state.mapId);
    if (owner) chain = store.ancestry(owner);
  }
  const crumbs = chain.map((loc, i) => {
    const last = i === chain.length - 1;
    const name = escapeHTML(loc.name || loc.id);
    return last
      ? `<span class="trail__here" aria-current="location">${name}</span>`
      : `<a href="#${encodeURIComponent(loc.id)}" data-goto="${escapeHTML(loc.id)}">${name}</a>`;
  });
  els.trail.innerHTML = crumbs.length ? crumbs.join('<span class="trail__sep" aria-hidden="true">›</span>') : '';
  els.trail.hidden = !crumbs.length;
}

els.trail.addEventListener('click', (e) => {
  const a = e.target.closest('[data-goto]');
  if (!a) return;
  e.preventDefault();
  select(a.dataset.goto);
});

els.title.addEventListener('click', async () => {
  deselect();
  if (is3D()) { world3d.overview(); return; }
  if (state.mapId !== store.atlas.rootMap) await showMap(store.atlas.rootMap);
  viewport.reset();
});

/* ---------- search ---------- */

let results = [];
let active = -1;

function renderResults() {
  const q = els.seekInput.value;
  results = store.search(q);
  active = results.length ? 0 : -1;
  if (!q.trim()) { els.seekResults.hidden = true; return; }
  els.seekResults.hidden = false;
  if (!results.length) {
    els.seekResults.innerHTML = '<li class="seek__none">No place by that name</li>';
    return;
  }
  els.seekResults.innerHTML = results.map((loc, i) => {
    const t = typeOf(loc);
    const parent = store.parentOf(loc);
    return `<li role="option" data-i="${i}" class="${i === active ? 'is-active' : ''}">
      <span class="seek__seal">${t.marker === 'label' ? '<span class="kid__dot"></span>' : glyphSVG(loc.glyph || t.glyph)}</span>
      <span class="seek__name">${escapeHTML(loc.name || loc.id)}</span>
      <span class="seek__meta">${escapeHTML(t.label)}${parent ? ` · ${escapeHTML(parent.name || parent.id)}` : ''}</span>
    </li>`;
  }).join('');
}

function setActive(i) {
  active = (i + results.length) % results.length;
  [...els.seekResults.children].forEach((li, j) => li.classList.toggle('is-active', j === active));
}

function choose(i) {
  const loc = results[i];
  if (!loc) return;
  els.seekInput.value = '';
  els.seekResults.hidden = true;
  els.seekInput.blur();
  select(loc.id);
}

els.seekInput.addEventListener('input', renderResults);
els.seekInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' && results.length) { e.preventDefault(); setActive(active + 1); }
  else if (e.key === 'ArrowUp' && results.length) { e.preventDefault(); setActive(active - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
  else if (e.key === 'Escape') { els.seekInput.value = ''; els.seekResults.hidden = true; els.seekInput.blur(); }
});
els.seekInput.addEventListener('blur', () => setTimeout(() => { els.seekResults.hidden = true; }, 150));
els.seekInput.addEventListener('focus', () => { if (els.seekInput.value) renderResults(); });
els.seekResults.addEventListener('pointerdown', (e) => {
  const li = e.target.closest('[data-i]');
  if (li) { e.preventDefault(); choose(Number(li.dataset.i)); }
});

/* ---------- controls & keyboard ---------- */

els.helm.dataset.noPan = '';
els.helm.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const a = btn.dataset.action;
  if (a === 'mode') toggle3D();
  else if (a === 'zoom-in') nav.zoomBy(1.6);
  else if (a === 'zoom-out') nav.zoomBy(1 / 1.6);
  else if (a === 'reset') nav.reset();
  else if (a === 'rotate-left') world3d?.rotateBy(Math.PI / 6);
  else if (a === 'rotate-right') world3d?.rotateBy(-Math.PI / 6);
  else if (a === 'north') world3d?.northUp();
});
els.modeBtn.addEventListener('pointerenter', () => loadWorld().then((w) => w.prepare()).catch(() => {}));

/** Navigation commands go to whichever view is showing. */
const nav = {
  zoomBy: (f) => (is3D() ? world3d.zoomBy(f) : viewport.zoomBy(f)),
  reset: () => (is3D() ? world3d.overview() : viewport.reset()),
  panBy: (dx, dy) => (is3D() ? world3d.panBy(dx, dy) : viewport.panBy(dx, dy)),
};

document.addEventListener('keydown', (e) => {
  const typing = e.target.closest('input, textarea, select, [contenteditable]');
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  // While the archive is open the map stays put; only L closes the book.
  if (archive?.isOpen && e.key !== 'l' && e.key !== 'L') return;
  const step = 120;
  switch (e.key) {
    case '/': e.preventDefault(); els.seekInput.focus(); break;
    case '[': if (eras) eras.step(-1); break;
    case ']': if (eras) eras.step(1); break;
    case 'g': case 'G':
      if (!fog) return;
      fog.setEnabled(!fog.enabled);
      toast(fog.enabled ? 'The fog of war settles over the unknown lands.' : 'The fog of war lifts.');
      break;
    case 'l': case 'L': archive.isOpen ? archive.close() : archive.open(state.selected); break;
    case 'Escape': if (folio.isOpen) deselect(); break;
    case '+': case '=': nav.zoomBy(1.6); break;
    case '-': case '_': nav.zoomBy(1 / 1.6); break;
    case '0': nav.reset(); break;
    case 'ArrowLeft': e.preventDefault(); nav.panBy(step, 0); break;
    case 'ArrowRight': e.preventDefault(); nav.panBy(-step, 0); break;
    case 'ArrowUp': e.preventDefault(); nav.panBy(0, step); break;
    case 'ArrowDown': e.preventDefault(); nav.panBy(0, -step); break;
    case 'q': case 'Q': if (!is3D()) return; world3d.rotateBy(0.25); break;
    case 'e': case 'E': if (!is3D()) return; world3d.rotateBy(-0.25); break;
    case 'r': case 'R': if (!is3D()) return; world3d.tiltBy(0.12); break;
    case 'f': case 'F': if (!is3D()) return; world3d.tiltBy(-0.12); break;
    case 'n': case 'N': if (!is3D()) return; world3d.northUp(); break;
    default: return;
  }
  dismissHint();
});

// A plain click opens the territory under it, or closes the folio on open
// ground – but never acts on the first half of a double-click.
let clickTimer = 0;
els.stage.addEventListener('click', (e) => {
  if (e.target.closest('.mk') || (editor?.active && !is3D()) || world3d?.busy) return;
  clearTimeout(clickTimer);
  if (e.detail > 1) return;
  const id = territoryAt(e.clientX, e.clientY);
  clickTimer = setTimeout(() => {
    if (id && id !== state.selected) select(id);
    else if (folio.isOpen) deselect();
  }, 260);
});
els.stage.addEventListener('dblclick', () => clearTimeout(clickTimer));

/* ---------- territories: one hover state for both views ---------- */

let hoverTerritory = null;
let hoverFrame = 0;
let lastPointer = null;

function territoryAt(clientX, clientY) {
  if (!state.mapId) return null;
  let p;
  if (is3D()) p = world3d.pick(clientX, clientY);
  else if (world3d?.busy) p = null;
  else p = viewport.screenToWorld(clientX, clientY);
  if (!p) return null;
  return pickTerritory(store, state.mapId, p[0], p[1], state.selected)?.id || null;
}

function setTerritoryHover(id, overMarker = false) {
  if (id !== hoverTerritory) {
    hoverTerritory = id;
    if (!overMarker) markers.setHover(id);
    world3d?.setHover(id);
  }
  const loc = id && store.get(id);
  if (!loc || !lastPointer) {
    els.tip.classList.remove('is-on');
    return;
  }
  const info = territoryInfo(loc);
  const html = `<strong>${escapeHTML(info.name)}</strong><span>${escapeHTML(info.kind)}${info.faction ? ` · ${escapeHTML(info.faction)}` : ''}</span>`;
  if (els.tip.dataset.for !== id) { els.tip.innerHTML = html; els.tip.dataset.for = id; }
  els.tip.style.transform = `translate(${Math.round(lastPointer.x + 16)}px, ${Math.round(lastPointer.y + 18)}px)`;
  els.tip.classList.add('is-on');
}

els.stage.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  lastPointer = { x: e.clientX, y: e.clientY, target: e.target };
  if (hoverFrame) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0;
    const p = lastPointer;
    if (!p) return;
    if (els.stage.classList.contains('is-dragging') || world3d?.busy || world3d?.dragging) return setTerritoryHover(null, true);
    if (p.target.closest?.('.mk, .mk-pick')) {
      // Over a name: a realm's lettering lights its land, as the land itself does.
      hoverTerritory = null;
      world3d?.setHover(markers.hoverId);
      els.tip.classList.remove('is-on');
      return;
    }
    setTerritoryHover(territoryAt(p.x, p.y));
  });
});
els.stage.addEventListener('pointerleave', () => { lastPointer = null; setTerritoryHover(null); });

/* ---------- the 3D atlas ---------- */

const canRaise = 'Worker' in window && !!document.createElement('canvas').getContext('webgl2');

function loadWorld() {
  if (!worldLoading) {
    worldLoading = import('./world3d/world3d.js').then(({ World3D }) => {
      const root = store.map(store.atlas.rootMap);
      const image = new Image();
      image.src = root.image;
      world3d = new World3D({
        store, stage: els.stage, markersLayer: els.markers, mapId: store.atlas.rootMap,
        image, viewport2d: viewport, markers, fog,
      });
      world3d.onUserMove = dismissHint;
      world3d.onZoomInput = noteZoomInput;
      world3d.onFrame = () => { els.compass.style.transform = `rotate(${world3d.heading}rad)`; watchZoom(); };
      return world3d;
    });
    worldLoading.catch((err) => { console.error('[atlas] 3D view unavailable:', err); worldLoading = null; });
  }
  return worldLoading;
}

function setModeLabel(mode) {
  const b = els.modeBtn;
  b.classList.toggle('is-busy', mode === 'busy');
  b.querySelector('.helm__label').textContent = mode === '3d' ? 'Lay it flat' : mode === 'busy' ? (is3D() ? 'Folding…' : 'Raising…') : 'Raise the land';
  b.setAttribute('aria-pressed', mode === '3d' ? 'true' : 'false');
}

function toggle3D() {
  if (world3d?.busy) return;
  return is3D() ? leave3D() : raise3D();
}

async function raise3D(opts) {
  if (world3d?.busy || is3D() || state.mapId !== store.atlas.rootMap) return;
  setModeLabel('busy');
  try {
    const w = await loadWorld();
    setTerritoryHover(null);
    await w.enter(opts);
    setModeLabel('3d');
    dismissHint();
  } catch (err) {
    console.error(err);
    setModeLabel('2d');
    toast('The land could not be raised on this device.');
  }
  rearm();
}

async function leave3D(opts) {
  if (!world3d || !world3d.active) return;
  setModeLabel('busy');
  setTerritoryHover(null);
  await world3d.exit(opts);
  setModeLabel('2d');
  rearm();
}

/*
 * Zooming changes the view by itself: zoom in far enough on the flat map and
 * the land rises; zoom back out of the 3D world and it lays itself flat.
 * The two thresholds are apart, so the view never flips back and forth, and
 * each fires only when it is crossed by the reader's own zooming. Flying to
 * a place never changes the view, and neither does choosing a view with the
 * button: after "Lay it flat" deep in, zooming further stays flat.
 */
const AUTO_VIEW = {
  raiseAt: 2.2,      // 2D zoom (1 = whole map) at which the land rises
  flattenAt: 1.45,   // 3D zoom at which it lays itself flat again
  prepareAt: 1.35,   // start building the 3D world on the way in
  enterMs: 2000,     // shorter transitions than the button's, to keep pace
  exitMs: 1700,
};
const armed = { raise: true, flatten: false };
let lastZoomInput = -1e9;
let autoBusy = false;

function noteZoomInput() { lastZoomInput = performance.now(); }

function rearm() {
  const z = currentZoom();
  armed.raise = !is3D() && z < AUTO_VIEW.raiseAt * 0.9;
  armed.flatten = is3D() && z > AUTO_VIEW.flattenAt * 1.15;
}

function watchZoom() {
  if (!autoViewOn || !canRaise || editor || autoBusy || world3d?.busy) return;
  if (!state.mapId || state.mapId !== store.atlas.rootMap) return;
  const z = currentZoom();
  const byHand = performance.now() - lastZoomInput < 600;
  if (is3D()) {
    if (z > AUTO_VIEW.flattenAt * 1.15) armed.flatten = true;
    else if (armed.flatten && byHand && z <= AUTO_VIEW.flattenAt) autoView('flat');
    return;
  }
  if (z < AUTO_VIEW.raiseAt * 0.9) armed.raise = true;
  if (z >= AUTO_VIEW.prepareAt && byHand) loadWorld().then((w) => w.prepare()).catch(() => {});
  if (armed.raise && byHand && z >= AUTO_VIEW.raiseAt) autoView('raise');
}

async function autoView(to) {
  autoBusy = true;
  armed.raise = armed.flatten = false;
  try {
    if (to === 'flat') return await leave3D({ ms: AUTO_VIEW.exitMs });
    // The world may still be building: wait for it, then make sure the
    // reader hasn't zoomed back out (or moved on) in the meantime.
    const w = await loadWorld();
    await w.prepare();
    if (is3D() || w.busy || state.mapId !== store.atlas.rootMap || viewport.zoom < AUTO_VIEW.raiseAt * 0.9) return;
    await raise3D({ ms: AUTO_VIEW.enterMs, settle: 0.82 });
  } catch {
    /* the button reports problems; zooming just stays flat */
  } finally {
    autoBusy = false;
    rearm();
  }
}

/* ---------- eras ---------- */

/** Show the map as it stood in an era: its places, borders, models and notes. */
function applyEra(era) {
  store.setEra(era);
  els.atlas.dataset.era = era.tone || 'present';
  const sel = state.selected && store.get(state.selected);
  if (sel && Array.isArray(sel.at) && !store.inEra(sel)) deselect();
  if (state.mapId) {
    markers.render(state.mapId);
    if (state.selected) markers.select(state.selected);
  }
  store.emit();       // the 3D borders and models, and the archive, follow
  folio.refresh();
  dismissHint();
  if (!state.selected) frameEra(era);
}

/** In an era of only a few known places, bring them all into view. */
function frameEra(era) {
  if (!Array.isArray(era.places) || !state.mapId) return;
  const here = store.onMap(state.mapId);
  if (!here.length) return;
  if (here.length === 1) { flyToLocation(here[0]); return; }
  const pts = here.flatMap((l) => (Array.isArray(l.area) ? l.area : [l.at]));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  flyToLocation({ at: [(x0 + x1) / 2, (y0 + y1) / 2], area: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], type: 'region' });
}

async function loadEras() {
  try {
    const res = await fetch('data/eras.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const list = (await res.json()).eras || [];
    if (!list.length) return;
    eras = new Eras({ root: els.era, list, onChange: applyEra });
    store.setEra(eras.era);
    els.atlas.dataset.era = eras.era.tone || 'present';
    els.era.hidden = false;
  } catch (err) {
    console.warn('[atlas] No eras:', err);
  }
}

/* ---------- hint & toast ---------- */

let hintGone = false;
function dismissHint() {
  if (hintGone) return;
  hintGone = true;
  els.hint.classList.add('is-gone');
}
['pointerdown', 'wheel'].forEach((ev) => els.stage.addEventListener(ev, dismissHint, { once: true, passive: true }));
setTimeout(dismissHint, 9000);

let toastTimer = 0;
export function toast(msg, ms = 2600) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  els.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.remove('is-on');
    setTimeout(() => { els.toast.hidden = true; }, 300);
  }, ms);
}

/* ---------- deep links ---------- */

function setHash(id) {
  const url = id ? `#${encodeURIComponent(id)}` : location.pathname + location.search;
  history.replaceState(null, '', url);
}

window.addEventListener('hashchange', () => {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id && id !== state.selected) select(id, { history: false });
});

/* ---------- boot ---------- */

async function boot() {
  try {
    await store.load('data/atlas.json');
  } catch (err) {
    console.error(err);
    els.hint.textContent = location.protocol === 'file:'
      ? 'The atlas must be served over http (see README) – browsers will not read its data from a local file.'
      : 'The atlas data could not be read. See the browser console for details.';
    els.hint.classList.add('is-error');
    return;
  }
  await loadEras();

  const title = store.atlas.title || 'Atlas';
  document.title = title;
  els.title.innerHTML = `<span>${escapeHTML(title)}</span>`;

  markers = new MarkerLayer({
    layer: els.markers,
    areas: els.areas,
    store,
    viewport,
    onSelect: (id) => select(id),
  });

  folio = new Folio({
    root: els.folio,
    body: els.folioBody,
    closeBtn: els.folioClose,
    store,
    onNavigate: (id) => select(id),
    onClose: () => deselect(),
    onOpenMap: (id) => openSubmap(id),
    onCloseMap: (id) => closeSubmap(id),
    getMapId: () => state.mapId,
    extras: (loc) => (editor ? editor.folioTools(loc) : ''),
    note: (loc) => (eras && !eras.isPresent ? store.eraNote(loc) : ''),
  });

  archive = new Archive({
    root: els.archive,
    button: els.archiveBtn,
    store,
    folio,
    // "Go there": select the place and fly to it, in whichever view is up.
    onGo: (id) => select(id),
    getSelected: () => state.selected,
    onOpen: () => { els.archiveBtn.classList.add('is-on'); dismissHint(); },
    onClose: () => { els.archiveBtn.classList.remove('is-on'); els.stage.focus({ preventScroll: true }); },
  });

  window.addEventListener('resize', () => updateInsets());

  if (new URLSearchParams(location.search).has('edit')) {
    const { Editor } = await import('./editor.js');
    editor = new Editor({
      store, viewport, markers, stage: els.stage, toast,
      getState: () => state,
      select: (id, opts) => select(id, opts),
      refresh: () => {
        markers.render(state.mapId);
        if (state.selected) markers.select(state.selected);
        folio.refresh();
        renderTrail();
      },
    });
  }

  // Fog of war over the world map: lands no named place reaches stay in mist.
  // It follows the store, so eras and placement edits move it too.
  fog = new FogOfWar({ store });
  els.image.after(fog.canvas);
  fog.draw(store.atlas.rootMap);
  store.on(() => fog.draw(store.atlas.rootMap));

  if (!canRaise) els.modeBtn.hidden = true;
  else {
    // Prepare the relief quietly once the page has settled, on roomy screens.
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    const saveData = navigator.connection && navigator.connection.saveData;
    if (window.innerWidth > 900 && !saveData) {
      idle(() => loadWorld().then((w) => w.prepare()).catch(() => {}), { timeout: 4000 });
    }
  }

  // ?debug exposes the moving parts in the console (and to automated checks).
  if (new URLSearchParams(location.search).has('debug')) {
    window.atlasDebug = { store, viewport, markers, state, fog, get world3d() { return world3d; } };
  }

  const startId = decodeURIComponent(location.hash.slice(1));
  const start = startId && store.get(startId);
  await showMap(start ? store.mapOf(start) : store.atlas.rootMap);
  els.stage.classList.add('is-ready');
  if (start) select(start.id, { history: false });
  autoViewOn = true;
  rearm();
  els.stage.focus({ preventScroll: true });
}

boot();
