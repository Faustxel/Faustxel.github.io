/**
 * The location store: loads atlas config + location files, indexes them,
 * and answers questions about the hierarchy. No DOM in here.
 *
 * Locations are stored flat, each pointing at its parent by id. That keeps
 * every file easy to edit by hand (or by a tool later) – adding a place is
 * appending one object, never re-nesting a tree.
 */

import { TYPES, typeOf } from './types.js';

export class AtlasStore {
  constructor() {
    this.atlas = null;
    this.byId = new Map();
    this.children = new Map(); // parentId|null -> [loc]
    this.listeners = new Set();
    this.era = null;
  }

  async load(configUrl = 'data/atlas.json') {
    this.atlas = await fetchJSON(configUrl);
    const sources = this.atlas.locationSources || [];
    const files = await Promise.all(sources.map(async (src) => {
      try {
        return { src, data: await fetchJSON(src) };
      } catch (err) {
        console.error(`[atlas] Could not load ${src}:`, err);
        return { src, data: { locations: [] } };
      }
    }));

    const all = [];
    for (const { src, data } of files) {
      const list = Array.isArray(data) ? data : data.locations || [];
      for (const raw of list) all.push({ ...raw, _source: src });
    }
    this.setLocations(all);
  }

  setLocations(list) {
    this.byId.clear();
    for (const loc of list) {
      if (!loc || !loc.id) {
        console.warn('[atlas] Skipping a location without an "id":', loc);
        continue;
      }
      if (this.byId.has(loc.id)) {
        console.warn(`[atlas] Duplicate id "${loc.id}" – the later entry wins.`);
      }
      if (loc.type && !TYPES[loc.type]) {
        console.warn(`[atlas] "${loc.id}" has unknown type "${loc.type}" – shown as a point of interest.`);
      }
      this.byId.set(loc.id, loc);
    }
    this.reindex();
  }

  reindex() {
    this.children.clear();
    for (const loc of this.byId.values()) {
      let parent = loc.parent ?? null;
      if (parent !== null && !this.byId.has(parent)) {
        console.warn(`[atlas] "${loc.id}" names missing parent "${parent}" – treated as top level.`);
        parent = null;
      }
      if (!this.children.has(parent)) this.children.set(parent, []);
      this.children.get(parent).push(loc);
    }
    for (const list of this.children.values()) list.sort(byRankThenName);
    this.emit();
  }

  /* ---------- queries ---------- */

  get(id) { return this.byId.get(id) || null; }
  all() { return [...this.byId.values()]; }

  parentOf(loc) {
    const p = loc && loc.parent != null ? this.byId.get(loc.parent) : null;
    return p || null;
  }

  childrenOf(loc) {
    return this.children.get(loc ? loc.id : null) || [];
  }

  /** Root first, ending with the location itself. Guards against cycles. */
  ancestry(loc) {
    const chain = [];
    const seen = new Set();
    let cur = loc;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = this.parentOf(cur);
    }
    return chain;
  }

  descendants(loc) {
    const out = [];
    const walk = (l) => {
      for (const c of this.childrenOf(l)) { out.push(c); walk(c); }
    };
    walk(loc);
    return out;
  }

  map(id) {
    return this.atlas.maps[id] || null;
  }

  /**
   * Which map a location is drawn on: its own "map" field, else the sub-map
   * of the nearest ancestor that has one, else the root map.
   */
  mapOf(loc) {
    if (loc.map) return loc.map;
    const seen = new Set([loc.id]);
    let p = this.parentOf(loc);
    while (p && !seen.has(p.id)) {
      seen.add(p.id);
      if (p.submap) return p.submap;
      if (p.map) return p.map;
      p = this.parentOf(p);
    }
    return this.atlas.rootMap;
  }

  /** Locations with a position on a given map, as they stand in the chosen era. */
  onMap(mapId) {
    return this.all().filter((l) => Array.isArray(l.at) && this.mapOf(l) === mapId && this.inEra(l));
  }

  /* ---------- eras ---------- */

  /**
   * The era the map is showing (see data/eras.json and js/eras.js). An era
   * lists the places that stand in it, or "all"; with no era, everything does.
   */
  setEra(era) { this.era = era || null; }

  inEra(loc) {
    const places = this.era?.places;
    return !places || places === 'all' || places.includes(loc.id);
  }

  /** What the era says of a place, if anything. */
  eraNote(loc) { return this.era?.notes?.[loc.id] || ''; }

  /** A place's condition in the era, such as "rebellion". */
  eraStatus(loc) { return this.era?.status?.[loc.id] || ''; }

  /** The location whose sub-map this is, if any. */
  ownerOfMap(mapId) {
    return this.all().find((l) => l.submap === mapId) || null;
  }

  search(query, limit = 12) {
    const q = normalise(query);
    if (!q) return [];
    const scored = [];
    for (const loc of this.byId.values()) {
      const name = normalise(loc.name || loc.id);
      let score = -1;
      if (name.startsWith(q)) score = 3;
      else if (name.split(/\s+/).some((w) => w.startsWith(q))) score = 2;
      else if (name.includes(q)) score = 1;
      else if ((loc.aliases || []).some((a) => normalise(a).includes(q))) score = 1;
      else if ((loc.tags || []).some((t) => normalise(t).includes(q))) score = 0.5;
      if (score >= 0) scored.push({ loc, score });
    }
    scored.sort((a, b) => b.score - a.score || byRankThenName(a.loc, b.loc));
    return scored.slice(0, limit).map((s) => s.loc);
  }

  /** Smallest polygon area containing a point on a map – used to guess parents. */
  areaAt(mapId, x, y) {
    let best = null;
    let bestSize = Infinity;
    for (const loc of this.onMap(mapId)) {
      if (!Array.isArray(loc.area) || loc.area.length < 3) continue;
      if (!pointInPolygon(x, y, loc.area)) continue;
      const size = polygonArea(loc.area);
      if (size < bestSize) { best = loc; bestSize = size; }
    }
    return best;
  }

  /* ---------- mutation (used by the editor) ---------- */

  upsert(loc) {
    this.byId.set(loc.id, loc);
    this.reindex();
  }

  uniqueId(name) {
    const base = slug(name) || 'place';
    let id = base;
    let n = 2;
    while (this.byId.has(id)) id = `${base}-${n++}`;
    return id;
  }

  /** Locations grouped back into their source files, stripped of internals. */
  exportSources() {
    const files = new Map();
    for (const src of this.atlas.locationSources || []) files.set(src, []);
    for (const loc of this.byId.values()) {
      const src = loc._source || (this.atlas.locationSources || [])[0] || 'data/locations.json';
      if (!files.has(src)) files.set(src, []);
      files.get(src).push(clean(loc));
    }
    return files;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(); }
}

/* ---------- helpers ---------- */

/**
 * JSON for hand editing: two-space indent, but short arrays of plain values
 * (coordinates, tags) kept on one line.
 */
export function formatJSON(value) {
  return JSON.stringify(value, null, 2).replace(/\[[^\[\]{}]*?\]/g, (m) => {
    const flat = m.replace(/\s*\n\s*/g, ' ').replace(/\[ /, '[').replace(/ \]/, ']');
    return flat.length <= 72 ? flat : m;
  }) + '\n';
}

async function fetchJSON(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

function byRankThenName(a, b) {
  return (typeOf(b).rank || 0) - (typeOf(a).rank || 0)
    || String(a.name || a.id).localeCompare(String(b.name || b.id));
}

function normalise(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

export function slug(s) {
  return normalise(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function clean(loc) {
  const out = {};
  for (const [k, v] of Object.entries(loc)) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  return out;
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygonArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  }
  return Math.abs(a / 2);
}

export function polygonCentroid(poly) {
  let x = 0, y = 0;
  for (const [px, py] of poly) { x += px; y += py; }
  return [x / poly.length, y / poly.length];
}
