/**
 * Placement tools – loaded only when the page is opened with ?edit.
 *
 * Nothing here writes to the server: changes are held in the page and can be
 * downloaded as updated location files to commit to the repository.
 *
 *   click open map      → coordinates (copy) / create a new place there
 *   drag a marker       → move it
 *   "Trace area"        → click points to outline the selected place
 */

import { TYPES } from './types.js';
import { escapeHTML } from './markers.js';
import { formatJSON } from './store.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export class Editor {
  constructor(ctx) {
    Object.assign(this, ctx);
    this.active = true;
    this.dirty = new Set();
    this.trace = null;     // { id, points }
    this.pop = null;       // { el, at }
    this.dragging = null;

    document.body.classList.add('is-editing');
    this.buildBar();
    this.buildTraceLayer();

    const original = this.viewport.onChange;
    this.viewport.onChange = (v) => { original(v); this.placePop(); };

    this.stage.addEventListener('pointermove', (e) => this.readout(e));
    this.stage.addEventListener('click', (e) => this.onStageClick(e));
    this.stage.addEventListener('pointerdown', (e) => this.onMarkerDown(e), true);
    document.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('beforeunload', (e) => {
      if (this.dirty.size) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  /* ---------- chrome ---------- */

  buildBar() {
    const bar = document.createElement('div');
    bar.className = 'quill';
    bar.dataset.noPan = '';
    bar.innerHTML = `
      <span class="quill__mode">Placement mode</span>
      <span class="quill__coords" id="quill-coords">—</span>
      <span class="quill__changes" id="quill-changes"></span>
      <button type="button" data-q="download" disabled>Download changes</button>`;
    document.getElementById('atlas').appendChild(bar);
    this.bar = bar;
    this.coordsEl = bar.querySelector('#quill-coords');
    this.changesEl = bar.querySelector('#quill-changes');
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-q]');
      if (b?.dataset.q === 'download') this.download();
    });
    this.updateBar();
  }

  buildTraceLayer() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'world__trace');
    svg.setAttribute('aria-hidden', 'true');
    document.getElementById('world').appendChild(svg);
    this.traceSvg = svg;
  }

  updateBar() {
    const n = this.dirty.size;
    this.changesEl.textContent = n ? `${n} unsaved ${n === 1 ? 'change' : 'changes'}` : 'No changes';
    this.bar.querySelector('[data-q="download"]').disabled = !n;
  }

  readout(e) {
    const [x, y] = this.viewport.screenToWorld(e.clientX, e.clientY);
    this.coordsEl.textContent = `x ${Math.round(x)} · y ${Math.round(y)}`;
  }

  /* ---------- folio tools ---------- */

  folioTools(loc) {
    const at = Array.isArray(loc.at) ? `[${loc.at.map(Math.round).join(', ')}]` : 'not placed';
    const tracing = this.trace?.id === loc.id;
    const placing = this.placing === loc.id;
    const placed = Array.isArray(loc.at);
    const area = Array.isArray(loc.area) ? `${loc.area.length} points` : 'none';
    return `
      <section class="folio__sec folio__tools" data-no-pan>
        <h2 class="folio__heading"><span>Placement</span></h2>
        <dl class="folio__facts">
          <div><dt>id</dt><dd><code>${escapeHTML(loc.id)}</code></dd></div>
          <div><dt>at</dt><dd><code>${at}</code></dd></div>
          <div><dt>area</dt><dd>${area}</dd></div>
          <div><dt>file</dt><dd><code>${escapeHTML(loc._source || '')}</code></dd></div>
        </dl>
        <p class="folio__toolhint">${tracing
          ? 'Click the map to add points. <kbd>Backspace</kbd> removes the last, <kbd>Enter</kbd> finishes.'
          : placing ? 'Click the map where it stands. <kbd>Esc</kbd> cancels.'
          : placed ? 'Drag the marker to move it.' : 'Not on the map yet.'}</p>
        <div class="folio__toolrow">
          ${tracing
            ? '<button type="button" data-tool="finish">Finish outline</button><button type="button" data-tool="cancel">Cancel</button>'
            : placing ? '<button type="button" data-tool="cancel-place">Cancel</button>'
            : `${placed ? '' : '<button type="button" data-tool="place">Place on map</button>'}
               <button type="button" data-tool="trace">${loc.area ? 'Redraw' : 'Trace'} area</button>
               ${loc.area ? '<button type="button" data-tool="clear-area">Remove area</button>' : ''}
               <button type="button" data-tool="copy">Copy JSON</button>`}
        </div>
      </section>`;
  }

  onSelect(loc) {
    if (this.trace && (!loc || loc.id !== this.trace.id)) this.endTrace(false);
    if (this.placing && (!loc || loc.id !== this.placing)) this.endPlace();
    this.closePop();
    // Tool buttons are re-rendered with the folio; listen at document level once.
    if (!this.toolsBound) {
      this.toolsBound = true;
      document.getElementById('folio').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tool]');
        if (!b) return;
        const id = this.getState().selected;
        const l = this.store.get(id);
        if (!l) return;
        const t = b.dataset.tool;
        if (t === 'place') this.startPlace(l);
        else if (t === 'cancel-place') this.endPlace();
        else if (t === 'trace') this.startTrace(l);
        else if (t === 'finish') this.endTrace(true);
        else if (t === 'cancel') this.endTrace(false);
        else if (t === 'clear-area') { delete l.area; this.touch(l); }
        else if (t === 'copy') this.copy(formatJSON(clean(l)).trim(), 'Location JSON copied');
      });
    }
  }

  /* ---------- clicking the map ---------- */

  onStageClick(e) {
    if (document.body.classList.contains('is-3d')) return; // placement works on the flat map
    if (e.target.closest('.mk, [data-no-pan], .folio, .masthead, .helm')) return;
    const [x, y] = this.viewport.screenToWorld(e.clientX, e.clientY).map(Math.round);
    if (this.placing) {
      const loc = this.store.get(this.placing);
      this.endPlace();
      if (loc) { loc.at = [x, y]; this.touch(loc); this.select(loc.id, { fly: false }); }
      return;
    }
    if (this.trace) {
      this.trace.points.push([x, y]);
      this.drawTrace();
      return;
    }
    this.openPop([x, y]);
  }

  openPop(at) {
    this.closePop();
    const mapId = this.getState().mapId;
    const guess = this.store.areaAt(mapId, at[0], at[1]) || this.store.get(this.getState().selected);
    const options = this.parentOptions(guess?.id);
    const types = Object.entries(TYPES).map(([k, t]) => `<option value="${k}">${escapeHTML(t.label)}</option>`).join('');

    const el = document.createElement('form');
    el.className = 'pin-pop';
    el.dataset.noPan = '';
    el.innerHTML = `
      <p class="pin-pop__coords"><code>[${at.join(', ')}]</code><button type="button" data-p="copy">Copy</button></p>
      <label>Name<input name="name" required autocomplete="off" placeholder="Name of the place"></label>
      <label>Type<select name="type">${types}</select></label>
      <label>Within<select name="parent"><option value="">— top level —</option>${options}</select></label>
      <div class="pin-pop__row"><button type="submit">Place here</button><button type="button" data-p="close">Cancel</button></div>`;
    el.querySelector('[name="type"]').value = 'poi';
    document.getElementById('atlas').appendChild(el);
    this.pop = { el, at };
    this.placePop();

    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-p]');
      if (!b) return;
      if (b.dataset.p === 'copy') this.copy(`[${at.join(', ')}]`, 'Coordinates copied');
      if (b.dataset.p === 'close') this.closePop();
    });
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(el);
      this.create({ name: String(f.get('name')).trim(), type: f.get('type'), parent: f.get('parent') || null, at });
    });
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closePop(); });
    setTimeout(() => el.querySelector('[name="name"]').focus(), 0);
  }

  placePop() {
    if (!this.pop) return;
    const [sx, sy] = this.viewport.worldToScreen(...this.pop.at);
    this.pop.el.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px)`;
  }

  closePop() {
    if (this.pop) { this.pop.el.remove(); this.pop = null; }
  }

  parentOptions(selectedId) {
    const rows = [];
    const walk = (parent, depth) => {
      for (const c of this.store.childrenOf(parent)) {
        rows.push(`<option value="${escapeHTML(c.id)}"${c.id === selectedId ? ' selected' : ''}>${'  '.repeat(depth)}${depth ? '└ ' : ''}${escapeHTML(c.name || c.id)}</option>`);
        walk(c, depth + 1);
      }
    };
    walk(null, 0);
    return rows.join('');
  }

  create({ name, type, parent, at }) {
    if (!name) return;
    const parentLoc = parent && this.store.get(parent);
    const loc = { id: this.store.uniqueId(name), name, type };
    if (parent) loc.parent = parent;
    loc.at = at;
    // If it sits on a different map from where its parent places it, record the map.
    if (this.store.mapOf(loc) !== this.getState().mapId) loc.map = this.getState().mapId;
    loc._source = parentLoc?._source || this.store.atlas.locationSources[0];
    this.closePop();
    this.store.upsert(loc);
    this.dirty.add(loc._source);
    this.updateBar();
    this.refresh();
    this.select(loc.id, { fly: false });
    this.toast(`“${name}” placed. Download changes to keep it.`);
  }

  /* ---------- dragging markers ---------- */

  onMarkerDown(e) {
    if (document.body.classList.contains('is-3d')) return;
    const el = e.target.closest('.mk');
    if (!el || e.button !== 0 || this.trace) return;
    const loc = this.store.get(el.dataset.id);
    if (!loc) return;
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return;
      moved = true;
      el.classList.add('is-dragged');
      loc.at = this.viewport.screenToWorld(ev.clientX, ev.clientY).map(Math.round);
      this.markers.update();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      el.classList.remove('is-dragged');
      if (moved) {
        const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
        el.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => el.removeEventListener('click', swallow, { capture: true }), 0);
        this.touch(loc);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /* ---------- placing a place that has no position yet ---------- */

  startPlace(loc) {
    this.closePop();
    if (this.trace) this.endTrace(false);
    this.placing = loc.id;
    this.stage.classList.add('is-tracing');
    // Escape cancels placing only, not the open folio as well.
    this.onPlaceKey ||= (e) => {
      if (e.key !== 'Escape' || !this.placing) return;
      e.stopImmediatePropagation();
      this.endPlace();
    };
    window.addEventListener('keydown', this.onPlaceKey, true);
    this.refresh();
  }

  endPlace() {
    if (!this.placing) return;
    this.placing = null;
    this.stage.classList.remove('is-tracing');
    window.removeEventListener('keydown', this.onPlaceKey, true);
    this.refresh();
  }

  /* ---------- tracing areas ---------- */

  startTrace(loc) {
    this.closePop();
    this.trace = { id: loc.id, points: [] };
    this.stage.classList.add('is-tracing');
    this.drawTrace();
    this.select(loc.id, { fly: false });
  }

  endTrace(keep) {
    const t = this.trace;
    this.trace = null;
    this.stage.classList.remove('is-tracing');
    this.traceSvg.textContent = '';
    if (!t) return;
    const loc = this.store.get(t.id);
    if (keep && loc && t.points.length >= 3) {
      loc.area = t.points;
      this.touch(loc);
    } else if (keep) {
      this.toast('An outline needs at least three points.');
    }
    if (loc) this.select(loc.id, { fly: false });
  }

  drawTrace() {
    const map = this.store.map(this.getState().mapId);
    this.traceSvg.setAttribute('viewBox', `0 0 ${map.width} ${map.height}`);
    const pts = this.trace.points;
    this.traceSvg.innerHTML = `
      <polygon points="${pts.map((p) => p.join(',')).join(' ')}" />
      ${pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" />`).join('')}`;
  }

  onKey(e) {
    if (!this.trace || e.target.closest('input, select, textarea')) return;
    if (e.key === 'Enter') { e.preventDefault(); this.endTrace(true); }
    else if (e.key === 'Backspace') { e.preventDefault(); this.trace.points.pop(); this.drawTrace(); }
    else if (e.key === 'Escape') { e.stopPropagation(); this.endTrace(false); }
  }

  /* ---------- saving ---------- */

  touch(loc) {
    this.dirty.add(loc._source || this.store.atlas.locationSources[0]);
    this.updateBar();
    this.refresh();
    this.store.emit();   // the 3D view rebuilds its models and borders
  }

  download() {
    const files = this.store.exportSources();
    for (const src of this.dirty) {
      const list = files.get(src) || [];
      const json = formatJSON({ locations: list });
      const blob = new Blob([json], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = src.split('/').pop();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    this.toast(`Downloaded ${[...this.dirty].join(', ')} – replace the file(s) in the repository to keep the changes.`, 5000);
    this.dirty.clear();
    this.updateBar();
  }

  async copy(text, msg) {
    try {
      await navigator.clipboard.writeText(text);
      this.toast(msg);
    } catch {
      window.prompt('Copy this:', text);
    }
  }
}

function clean(loc) {
  const out = {};
  for (const [k, v] of Object.entries(loc)) if (!k.startsWith('_')) out[k] = v;
  return out;
}
