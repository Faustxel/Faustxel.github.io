/**
 * Atlas bootstrap: wires the store, viewport, markers, folio, trail and search
 * together. Campaign content is never referenced here – it all comes from
 * data/atlas.json and the location files it lists.
 */

import { AtlasStore } from './store.js';
import { Viewport } from './viewport.js';
import { MarkerLayer, escapeHTML } from './markers.js';
import { Folio } from './folio.js';
import { typeOf, glyphSVG } from './types.js';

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
};

const store = new AtlasStore();
const state = { mapId: null, selected: null };
let markers;
let folio;
let editor = null;

const viewport = new Viewport(els.stage, els.world, {
  onChange: () => markers && markers.update(),
});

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
}

/* ---------- selection ---------- */

async function select(id, { fly = true, history = true } = {}) {
  const loc = store.get(id);
  if (!loc) { toast(`No place called “${id}” is recorded.`); return; }
  state.selected = loc.id;

  // A place whose own map is open stays there; anything else goes to its map.
  const insideOwnMap = loc.submap && loc.submap === state.mapId;
  const mapId = store.mapOf(loc);
  if (!insideOwnMap && mapId !== state.mapId) await showMap(mapId);
  if (insideOwnMap) fly = false;

  markers.select(loc.id);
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
    z = Math.max(viewport.zoom, lo + 0.2, 1.2);
  } else {
    z = Math.max(viewport.zoom, lo * 1.25, 1.8);
  }
  z = Math.min(z, Number.isFinite(hi) ? hi * 0.95 : z);
  viewport.flyTo(at[0], at[1], z * fit);
}

function updateInsets() {
  if (!folio.isOpen) { viewport.setInsets({ right: 0, bottom: 0 }); return; }
  // offset* ignores the slide-in transform, so this is right mid-animation too.
  const f = els.folio;
  if (window.innerWidth <= 720) viewport.setInsets({ right: 0, bottom: window.innerHeight - f.offsetTop });
  else viewport.setInsets({ right: window.innerWidth - f.offsetLeft, bottom: 0 });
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
  if (a === 'zoom-in') viewport.zoomBy(1.6);
  else if (a === 'zoom-out') viewport.zoomBy(1 / 1.6);
  else if (a === 'reset') viewport.reset();
});

document.addEventListener('keydown', (e) => {
  const typing = e.target.closest('input, textarea, select, [contenteditable]');
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  const step = 120;
  switch (e.key) {
    case '/': e.preventDefault(); els.seekInput.focus(); break;
    case 'Escape': if (folio.isOpen) deselect(); break;
    case '+': case '=': viewport.zoomBy(1.6); break;
    case '-': case '_': viewport.zoomBy(1 / 1.6); break;
    case '0': viewport.reset(); break;
    case 'ArrowLeft': e.preventDefault(); viewport.panBy(step, 0); break;
    case 'ArrowRight': e.preventDefault(); viewport.panBy(-step, 0); break;
    case 'ArrowUp': e.preventDefault(); viewport.panBy(0, step); break;
    case 'ArrowDown': e.preventDefault(); viewport.panBy(0, -step); break;
    default: return;
  }
  dismissHint();
});

// A plain click on open map closes the folio (but not the first half of a double-click).
let clickTimer = 0;
els.stage.addEventListener('click', (e) => {
  if (e.target.closest('.mk') || editor?.active) return;
  clearTimeout(clickTimer);
  if (e.detail > 1) return;
  clickTimer = setTimeout(() => { if (folio.isOpen) deselect(); }, 260);
});
els.stage.addEventListener('dblclick', () => clearTimeout(clickTimer));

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

  const startId = decodeURIComponent(location.hash.slice(1));
  const start = startId && store.get(startId);
  await showMap(start ? store.mapOf(start) : store.atlas.rootMap);
  els.stage.classList.add('is-ready');
  if (start) select(start.id, { history: false });
  els.stage.focus({ preventScroll: true });
}

boot();
