/**
 * Map overlay: ink markers, cartographic labels and region outlines.
 *
 * Markers live in an unscaled layer and are positioned from the viewport
 * state each frame, so glyphs and lettering stay crisp at every zoom.
 * Areas are drawn into an SVG inside the scaled world so they hug the map.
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
    this.forced = new Set();
    this.hoverId = null;

    this.layer.addEventListener('click', (e) => {
      const el = e.target.closest('.mk');
      if (!el) return;
      e.stopPropagation();
      this.onSelect(el.dataset.id);
    });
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

    for (const loc of list) {
      const item = { loc, el: this.buildMarker(loc), area: null };
      if (Array.isArray(loc.area) && loc.area.length >= 3) item.area = this.buildArea(loc);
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
      el.innerHTML = `<span class="mk__seal">${glyphSVG(loc.glyph || type.glyph)}</span><span class="mk__label">${name}</span>`;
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
    this.layer.style.setProperty('--zf', Math.min(Math.max(Math.pow(z, 0.55), 0.75), 2.6).toFixed(3));

    for (const item of this.items.values()) {
      const { loc, el } = item;
      const [sx, sy] = vp.worldToScreen(loc.at[0], loc.at[1]);
      const onScreen = sx > -pad && sy > -pad && sx < vp.vw + pad && sy < vp.vh + pad;
      const [lo, hi] = loc.zoom || typeOf(loc).zoom || [0, Infinity];
      const inRange = z >= lo && z <= (hi ?? Infinity);
      // In the 3D view a place behind a ridge fades out until it comes round.
      const hidden = vp.occluded ? vp.occluded(loc.at[0], loc.at[1]) : false;
      if (hidden !== item.occluded) { el.classList.toggle('is-occluded', hidden); item.occluded = hidden; }
      const shown = inRange || this.forced.has(loc.id);

      if (shown !== item.shown) {
        el.classList.toggle('is-hidden', !shown);
        item.shown = shown;
      }
      if (item.area) item.area.classList.toggle('is-faint', !inRange && !this.forced.has(loc.id));
      if (!onScreen) {
        if (item.onScreen !== false) { el.style.visibility = 'hidden'; item.onScreen = false; }
        continue;
      }
      if (item.onScreen === false) { el.style.visibility = ''; }
      item.onScreen = true;
      el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
    }
  }

  /** Selected place, its ancestors and its children are always shown. */
  select(id) {
    this.selectedId = id;
    this.forced.clear();
    const loc = id && this.store.get(id);
    if (loc) {
      this.forced.add(loc.id);
      for (const a of this.store.ancestry(loc)) this.forced.add(a.id);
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
