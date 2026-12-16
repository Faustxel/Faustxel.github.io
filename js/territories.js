/**
 * Political geography shared by the 2D map and the 3D world.
 *
 * A territory is any location with an "area" outline whose type belongs to
 * the realm category (kingdom, region, province …), or any outlined place
 * marked "territory": true. Borders therefore live in one place – the
 * location data – and both views draw them from it.
 */

import { typeOf } from './types.js';
import { pointInPolygon } from './store.js';

export function isTerritory(loc) {
  if (!Array.isArray(loc.area) || loc.area.length < 3) return false;
  return loc.territory === true || (loc.territory !== false && typeOf(loc).category === 'realm');
}

export function territoriesOn(store, mapId) {
  return store.onMap(mapId).filter(isTerritory);
}

/**
 * Which territory the pointer means at (x, y).
 *
 * With nothing selected the broadest territory answers (a kingdom before its
 * provinces). Once a territory is selected, hovering inside it offers the next
 * level down, so a realm can be explored one tier at a time.
 */
export function pickTerritory(store, mapId, x, y, selectedId) {
  const hits = territoriesOn(store, mapId).filter((t) => pointInPolygon(x, y, t.area));
  if (!hits.length) return null;
  const depth = (l) => store.ancestry(l).length;
  hits.sort((a, b) => depth(a) - depth(b));

  const sel = selectedId && store.get(selectedId);
  const opened = new Set(sel ? store.ancestry(sel).map((l) => l.id) : []);
  return hits.find((t) => !opened.has(t.id)) || hits[hits.length - 1];
}

/** Text for the hover label. */
export function territoryInfo(loc) {
  const type = typeOf(loc);
  return {
    name: loc.name || loc.id,
    kind: loc.typeLabel || type.label,
    faction: loc.faction || '',
  };
}
