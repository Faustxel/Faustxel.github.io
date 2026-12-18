/**
 * Map overlay: ink markers, cartographic labels and region outlines.
 *
 * Markers live in an unscaled layer and are positioned from the viewport
 * state each frame, so glyphs and lettering stay crisp at every zoom.
 * Areas are drawn into an SVG inside the scaled world so they hug the map.
 *
 * Labels are progressive, much like a road atlas or web map:
 *   - each type has a zoom range (types.js); a label fades in and out over a
 *     band at either end of it instead of popping;
 *   - labels that would overlap give way by importance (selected, then
 *     hovered, then the place's rank); a place that gives way leaves a small
 *     "+n" on the one that stayed, which lists it for picking;
 *   - realm lettering never hides a place's name: where they overlap the
 *     lettering recedes.
 * The same pass runs for the 2D map and the 3D view (only the projection
 * differs), so both read the same way.
 */

import { typeOf, glyphSVG } from './types.js';
import { polygonCentroid } from './store.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export class MarkerLayer {
  constructor({ layer, areas, store, viewport, onSelect }) {
    this.layer = layer;
    this.areas = areas;
    this.store = store;
    this.viewport = viewport;
    this.onSelect = onSelect;
    this.items = new Map(); // id -> { loc, el, area }
    this.mapId = null;
    this.selectedId = null;
    this.ancestors = new Set();
    this.forced = new Set();
    this.hoverId = null;
    this.pick = null;   // the "+n" list that is open, if any

    this.layer.addEventListener('click', (e) => {
      const more = e.target.closest('.mk__more');
      if (more) {
        e.stopPropagation();
        this.openPick(more.closest('.mk').dataset.id);
        return;
      }
      const choice = e.target.closest('[data-pick]');
      if (choice) {
        e.stopPropagation();
        this.closePick();
        this.onSelect(choice.dataset.pick);
        return;
      }
      const el = e.target.closest('.mk');
      if (!el) return;
      e.stopPropagation();
      this.closePick();
      this.onSelect(el.dataset.id);
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.pick && !e.target.closest('.mk-pick, .mk__more')) this.closePick();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.pick) { e.stopImmediatePropagation(); this.closePick(); }
    }, true);
    this.layer.addEventListener('pointerover', (e) => {
      const el = e.target.closest('.mk');
      this.setHover(el ? el.dataset.id : null);
    });
    this.layer.addEventListener('pointerout', (e) => {
      if (!e.relatedTarget || !this.layer.contains(e.relatedTarget)) this.setHover(null);
    });
  }

  /** Rebuild every marker for a map. */
  render(mapId) {
    this.mapId = mapId;
    this.layer.textContent = '';
    this.areas.textContent = '';
    this.items.clear();

    const map = this.store.map(mapId);
    this.areas.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`);
    this.areas.insertAdjacentHTML('afterbegin', `
      <defs>
        <pattern id="hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
          <line x1="0" y1="0" x2="0" y2="9" />
        </pattern>
      </defs>`);

    const list = this.store.onMap(mapId)
      .sort((a, b) => (typeOf(a).rank || 0) - (typeOf(b).rank || 0));

    this.closePick();
    for (const loc of list) {
      const item = { loc, el: this.buildMarker(loc), area: null, size: null, near: [] };
      if (Array.isArray(loc.area) && loc.area.length >= 3) item.area = this.buildArea(loc);
      // Its condition in the era being shown, e.g. a region in rebellion.
      const status = this.store.eraStatus?.(loc);
      if (status) { item.el.classList.add(`is-${status}`); item.area?.classList.add(`is-${status}`); }
      this.layer.appendChild(item.el);
      this.items.set(loc.id, item);
    }
    this.refreshClasses();
    this.update();
  }

  buildMarker(loc) {
    const type = typeOf(loc);
    const style = loc.marker || type.marker || 'glyph';
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `mk mk--${style} mk--${type.category} mk--t-${loc.type || 'poi'}`;
    el.dataset.id = loc.id;
    // In placement mode markers are dragged by the editor, not used to pan.
    if (document.body.classList.contains('is-editing')) el.dataset.noPan = '';
    el.setAttribute('aria-label', `${loc.name || loc.id}, ${type.label}`);

    const name = escapeHTML(loc.name || loc.id);
    if (style === 'label') {
      const size = loc.labelSize ?? type.labelSize ?? 1;
      el.style.setProperty('--label-size', size);
      if (loc.labelAngle) el.style.setProperty('--label-angle', `${loc.labelAngle}deg`);
      el.innerHTML = `<span class="mk__label">${name}</span>`;
    } else {
      const pos = loc.labelPos || 'right';
      el.classList.add(`mk--label-${pos}`);
      el.innerHTML = `<span class="mk__seal">${glyphSVG(loc.glyph || type.glyph)}</span><span class="mk__label">${name}</span><span class="mk__more" hidden></span>`;
    }
    return el;
  }

  buildArea(loc) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', `area area--${typeOf(loc).category}`);
    g.dataset.id = loc.id;
    const pts = loc.area.map((p) => p.join(',')).join(' ');
    const fill = document.createElementNS(SVG_NS, 'polygon');
    fill.setAttribute('points', pts);
    fill.setAttribute('class', 'area__fill');
    const edge = document.createElementNS(SVG_NS, 'polygon');
    edge.setAttribute('points', pts);
    edge.setAttribute('class', 'area__edge');
    g.append(fill, edge);
    if (loc.color) { g.style.setProperty('--area-color', loc.color); g.style.setProperty('--hl', loc.color); }
    this.areas.appendChild(g);
    return g;
  }

  /** Called every frame by the viewport. */
  update() {
    const vp = this.viewport;
    const z = vp.zoom;
    const pad = 160;
    // Lettering grows gently with zoom, as if written on the page.
    const zf = Math.min(Math.max(Math.pow(z, 0.55), 0.75), 2.6);
    this.layer.style.setProperty('--zf', zf.toFixed(3));
    const zfKey = Math.round(zf * 20);

    const live = [];
    for (const item of this.items.values()) {
      const { loc, el } = item;
      const [sx, sy] = vp.worldToScreen(loc.at[0], loc.at[1]);
      item.sx = sx; item.sy = sy;
      const onScreen = sx > -pad && sy > -pad && sx < vp.vw + pad && sy < vp.vh + pad;
      // In the 3D view a place behind a ridge fades out until it comes round.
      const hidden = vp.occluded ? vp.occluded(loc.at[0], loc.at[1]) : false;
      if (hidden !== item.occluded) { el.classList.toggle('is-occluded', hidden); item.occluded = hidden; }

      const vis = this.visibility(item, z);
      if (item.area) item.area.classList.toggle('is-faint', vis < 0.5);
      item.vis = vis;
      if (!onScreen || vis <= 0.02 || hidden) {
        item.room = 0;
        if (!onScreen) {
          if (item.onScreen !== false) { el.style.visibility = 'hidden'; item.onScreen = false; }
          continue;
        }
      } else {
        live.push(item);
      }
      if (item.onScreen === false) { el.style.visibility = ''; }
      item.onScreen = true;
      el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
      if (item.size === null || (item.style === 'label' && item.zfKey !== zfKey)) this.measure(item, zfKey);
    }

    this.declutter(live);

    for (const item of this.items.values()) {
      if (item.onScreen === false) continue;
      const { el } = item;
      const shown = item.vis > 0.02 && item.room > 0;
      if (shown !== item.shown) { el.classList.toggle('is-hidden', !shown); item.shown = shown; }
      el.style.setProperty('--vis', item.vis.toFixed(3));
      el.classList.toggle('is-receded', item.room === 0.4);
      el.classList.toggle('is-faded', item.vis < 0.35);
      const more = el.querySelector('.mk__more');
      if (more) {
        const n = shown ? item.near.length : 0;
        if (n) { more.textContent = `+${n}`; more.title = item.near.map((i) => i.loc.name || i.loc.id).join(', '); }
        more.hidden = !n;
      }
    }
    if (this.pick) this.placePick();
  }

  /**
   * How visible a place's label is at zoom z, from 0 to 1. Labels fade in over
   * the band just below the start of their type's range and fade out just past
   * its end. The selected place and its children stay readable.
   */
  visibility(item, z) {
    const { loc } = item;
    const [lo, hiRaw] = loc.zoom || typeOf(loc).zoom || [0, Infinity];
    const hi = hiRaw ?? Infinity;
    const realm = (loc.marker || typeOf(loc).marker) === 'label';
    const lz = Math.log(z);
    let v = 1;
    if (lo > 0) v *= smooth(Math.log(lo) - 0.28, Math.log(lo), lz);
    if (Number.isFinite(hi)) v *= 1 - smooth(Math.log(hi), Math.log(hi) + 0.32, lz);
    // An older era shows only the few places known in it, so all of them are named.
    const era = this.store.era;
    if (era && era.places !== 'all') v = Math.max(v, 1);
    if (loc.id === this.selectedId) {
      // A selected realm still steps aside when you go right down to street level.
      v = realm && Number.isFinite(hi) ? Math.max(v, 1 - smooth(Math.log(hi) + 0.4, Math.log(hi) + 0.9, lz)) : 1;
    } else if (this.forced.has(loc.id) && !this.ancestors.has(loc.id)) {
      v = Math.max(v, 0.9);
    }
    return v;
  }

  /** Cache a marker's footprint on screen (label boxes change with --zf). */
  measure(item, zfKey) {
    const { el } = item;
    const label = el.querySelector('.mk__label');
    item.style = el.classList.contains('mk--label') ? 'label' : 'glyph';
    item.zfKey = zfKey;
    const w = label ? label.offsetWidth : 0;
    const h = label ? label.offsetHeight : 0;
    if (item.style === 'label') {
      // Wide lettering is mostly air between the letters; count it a little tighter.
      item.size = { x0: -w * 0.45, y0: -h * 0.35, x1: w * 0.45, y1: h * 0.35 };
      return;
    }
    const pos = item.loc.labelPos || 'right';
    const seal = 13;
    const box = { x0: -seal, y0: -seal, x1: seal, y1: seal };
    if (pos === 'right') { box.x1 = 15 + w; box.y0 = Math.min(box.y0, -h / 2); box.y1 = Math.max(box.y1, h / 2); }
    else if (pos === 'left') { box.x0 = -15 - w; box.y0 = Math.min(box.y0, -h / 2); box.y1 = Math.max(box.y1, h / 2); }
    else if (pos === 'below') { box.y1 = 15 + h; box.x0 = Math.min(box.x0, -w / 2); box.x1 = Math.max(box.x1, w / 2); }
    else { box.y0 = -15 - h; box.x0 = Math.min(box.x0, -w / 2); box.x1 = Math.max(box.x1, w / 2); }
    item.size = box;
  }

  /**
   * Decide which labels have room. Places are laid down in order of
   * importance; one that would overlap a place already down gives way and is
   * counted on that place's "+n". Realm lettering is laid down last and only
   * recedes where it crosses a place's name.
   */
  declutter(live) {
    const score = (item) => {
      const id = item.loc.id;
      let s = (typeOf(item.loc).rank || 0) + (item.loc.labelPriority || 0) + item.vis;
      if (id === this.selectedId) s += 1000;
      else if (id === this.hoverId) s += 500;
      else if (this.forced.has(id)) s += 100;
      if (item.room > 0) s += 0.75;   // what is already showing keeps its place
      return s;
    };
    const box = (item, grow) => ({
      x0: item.sx + item.size.x0 - grow, y0: item.sy + item.size.y0 - grow,
      x1: item.sx + item.size.x1 + grow, y1: item.sy + item.size.y1 + grow,
    });
    const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

    const places = live.filter((i) => i.style !== 'label').sort((a, b) => score(b) - score(a));
    const realms = live.filter((i) => i.style === 'label').sort((a, b) => score(b) - score(a));
    const placed = [];
    for (const item of places) {
      item.near = [];
      const b = box(item, item.room > 0 ? 1 : 4);
      const blocker = placed.find((p) => hit(p.b, b));
      if (blocker && item.loc.id !== this.selectedId) {
        item.room = 0;
        blocker.item.near.push(item);
      } else {
        item.room = 1;
        placed.push({ item, b });
      }
    }
    const lettered = [];
    for (const item of realms) {
      item.near = [];
      const b = box(item, 0);
      if (item.loc.id !== this.selectedId && lettered.some((p) => hit(p, b))) { item.room = 0; continue; }
      lettered.push(b);
      item.room = placed.some((p) => p.item.vis > 0.5 && hit(p.b, b)) && item.loc.id !== this.selectedId ? 0.4 : 1;
    }
  }

  /* ---------- choosing among places that are close together ---------- */

  openPick(id) {
    const item = this.items.get(id);
    if (!item || !item.near.length) return;
    this.closePick();
    const el = document.createElement('div');
    el.className = 'mk-pick';
    el.dataset.noPan = '';
    const list = [item, ...item.near];
    el.innerHTML = `<p class="mk-pick__title">Places here</p><ul>${list.map((i) => {
      const t = typeOf(i.loc);
      return `<li><button type="button" data-pick="${escapeHTML(i.loc.id)}">
        <span class="mk-pick__glyph">${glyphSVG(i.loc.glyph || t.glyph)}</span>
        <span class="mk-pick__name">${escapeHTML(i.loc.name || i.loc.id)}</span>
        <span class="mk-pick__type">${escapeHTML(i.loc.typeLabel || t.label)}</span></button></li>`;
    }).join('')}</ul>`;
    this.layer.appendChild(el);
    this.pick = { id, el };
    this.placePick();
    requestAnimationFrame(() => el.classList.add('is-open'));
  }

  placePick() {
    const item = this.items.get(this.pick.id);
    if (!item || !item.shown) { this.closePick(); return; }
    this.pick.el.style.transform = `translate3d(${(item.sx + 14).toFixed(1)}px, ${(item.sy + 14).toFixed(1)}px, 0)`;
  }

  closePick() {
    if (!this.pick) return;
    this.pick.el.remove();
    this.pick = null;
  }

  /** Selected place, its ancestors and its children are always shown. */
  select(id) {
    this.selectedId = id;
    this.forced.clear();
    this.ancestors = new Set();
    const loc = id && this.store.get(id);
    if (loc) {
      this.forced.add(loc.id);
      // Ancestors are named in the breadcrumb; on the map they keep to their own zoom range.
      for (const a of this.store.ancestry(loc)) { this.forced.add(a.id); this.ancestors.add(a.id); }
      for (const c of this.store.childrenOf(loc)) this.forced.add(c.id);
    }
    this.refreshClasses();
    this.update();
  }

  setHover(id) {
    if (this.hoverId === id) return;
    this.hoverId = id;
    this.refreshClasses();
  }

  refreshClasses() {
    const sel = this.selectedId;
    const selLoc = sel && this.store.get(sel);
    const kin = new Set(selLoc ? this.store.childrenOf(selLoc).map((c) => c.id) : []);
    for (const [id, item] of this.items) {
      item.el.classList.toggle('is-selected', id === sel);
      item.el.classList.toggle('is-kin', kin.has(id));
      item.el.classList.toggle('is-dim', !!sel && id !== sel && !kin.has(id));
      if (item.area) {
        item.area.classList.toggle('is-selected', id === sel);
        item.area.classList.toggle('is-hover', id === this.hoverId && id !== sel);
      }
    }
  }

  /** Where the viewport should look to show a location. */
  focusFor(loc) {
    if (Array.isArray(loc.area) && loc.area.length >= 3) {
      const xs = loc.area.map((p) => p[0]);
      const ys = loc.area.map((p) => p[1]);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      const centre = loc.at || polygonCentroid(loc.area);
      return { at: centre, extent: [w, h] };
    }
    return { at: loc.at, extent: null };
  }

  /* Editor support */
  elementFor(id) { return this.items.get(id)?.el || null; }
}

export function escapeHTML(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
