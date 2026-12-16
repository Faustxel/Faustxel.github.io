/**
 * Location type registry.
 *
 * This file decides how each *kind* of place looks and behaves. It holds no
 * campaign content: names, lore and positions live in data/*.json.
 *
 *   category  – groups types that share a folio layout and colour (see CATEGORIES)
 *   marker    – "glyph" (ink symbol + label) or "label" (cartographic lettering only)
 *   glyph     – key into GLYPHS
 *   zoom      – [min, max] relative zoom at which the marker is shown.
 *               1 = the whole map fits the screen. Individual locations may
 *               override this with their own "zoom" field.
 *   rank      – higher ranks draw on top and sort first in lists
 *
 * To add a type, add an entry here (and optionally a glyph). Unknown types in
 * the data fall back to "poi".
 */

export const CATEGORIES = {
  realm: {
    label: 'Realm',
    factionLabel: 'Sovereignty',
    childrenLabel: 'Lands & holdings',
    order: ['current', 'description', 'sections', 'children', 'history', 'npcs', 'hooks', 'establishments', 'unknown', 'notes'],
  },
  settlement: {
    label: 'Settlement',
    factionLabel: 'Allegiance',
    childrenLabel: 'Within the walls',
    order: ['description', 'current', 'sections', 'npcs', 'establishments', 'children', 'hooks', 'history', 'unknown', 'notes'],
  },
  site: {
    label: 'Site',
    factionLabel: 'Held by',
    childrenLabel: 'Chambers & depths',
    order: ['description', 'sections', 'current', 'hooks', 'npcs', 'children', 'establishments', 'history', 'unknown', 'notes'],
  },
  wild: {
    label: 'Wilds',
    factionLabel: 'Claimed by',
    childrenLabel: 'Places within',
    order: ['description', 'sections', 'current', 'hooks', 'npcs', 'children', 'establishments', 'history', 'unknown', 'notes'],
  },
  establishment: {
    label: 'Establishment',
    factionLabel: 'Owned by',
    childrenLabel: 'Rooms & quarters',
    order: ['description', 'sections', 'npcs', 'current', 'hooks', 'children', 'establishments', 'history', 'unknown', 'notes'],
  },
};

export const TYPES = {
  // Realms – lettered across the land rather than pinned
  kingdom:  { label: 'Kingdom',  category: 'realm',      marker: 'label', zoom: [0, 2.6],  rank: 9, labelSize: 1.6 },
  empire:   { label: 'Empire',   category: 'realm',      marker: 'label', zoom: [0, 2.4],  rank: 10, labelSize: 1.8 },
  republic: { label: 'Republic', category: 'realm',      marker: 'label', zoom: [0, 2.6],  rank: 9, labelSize: 1.5 },
  region:   { label: 'Region',   category: 'realm',      marker: 'label', zoom: [1.35, 4.8], rank: 8, labelSize: 1.1 },
  province: { label: 'Province', category: 'realm',      marker: 'label', zoom: [1.4, 4.8], rank: 8, labelSize: 1 },
  territory:{ label: 'Territory', category: 'realm',     marker: 'label', zoom: [1.35, 4.8], rank: 8, labelSize: 1 },

  // Settlements
  city:     { label: 'City',     category: 'settlement', glyph: 'city',     zoom: [1.25, Infinity],   rank: 7 },
  town:     { label: 'Town',     category: 'settlement', glyph: 'town',     zoom: [1.8, Infinity], rank: 6 },
  village:  { label: 'Village',  category: 'settlement', glyph: 'village',  zoom: [2.5, Infinity], rank: 5 },
  district: { label: 'District', category: 'settlement', glyph: 'district', zoom: [3.2, Infinity],   rank: 4 },

  // Sites of interest
  castle:   { label: 'Castle',   category: 'site', glyph: 'castle',  zoom: [1.9, Infinity], rank: 6 },
  dungeon:  { label: 'Dungeon',  category: 'site', glyph: 'dungeon', zoom: [1.8, Infinity], rank: 5 },
  ruins:    { label: 'Ruins',    category: 'site', glyph: 'ruins',   zoom: [1.8, Infinity], rank: 5 },

  // The wild places
  forest:   { label: 'Forest',   category: 'wild', glyph: 'forest',   zoom: [1.3, Infinity],   rank: 4 },
  mountain: { label: 'Mountain', category: 'wild', glyph: 'mountain', zoom: [1.3, Infinity],   rank: 4 },
  landmark: { label: 'Landmark', category: 'wild', glyph: 'landmark', zoom: [1.5, Infinity], rank: 4 },
  poi:      { label: 'Point of interest', category: 'wild', glyph: 'poi', zoom: [2.2, Infinity], rank: 3 },

  // Buildings and businesses
  building: { label: 'Building', category: 'establishment', glyph: 'building', zoom: [3.5, Infinity], rank: 2 },
  tavern:   { label: 'Tavern',   category: 'establishment', glyph: 'tavern',   zoom: [3.5, Infinity], rank: 2 },
  temple:   { label: 'Temple',   category: 'establishment', glyph: 'temple',   zoom: [3.5, Infinity], rank: 2 },
  shop:     { label: 'Shop',     category: 'establishment', glyph: 'shop',     zoom: [3.5, Infinity], rank: 2 },
};

export const FALLBACK_TYPE = 'poi';

export function typeOf(loc) {
  return TYPES[loc.type] || TYPES[FALLBACK_TYPE];
}

export function categoryOf(loc) {
  return CATEGORIES[typeOf(loc).category];
}

/** Hook kinds and the headings they are gathered under in the folio. */
export const HOOK_KINDS = {
  quest:    'Quests',
  conflict: 'Conflicts',
  rumor:    'Rumours',
  event:    'Events',
};

/**
 * Ink glyphs, drawn on a 24×24 grid. Each is a string of SVG children; the
 * marker renderer supplies stroke/fill so they share one hand.
 * "f" paths are filled with ink, others are stroked.
 */
export const GLYPHS = {
  city: `
    <path d="M4 20V10l2-1.5L8 10v-3l2-2 2 2 2-2 2 2v3l2-1.5 2 1.5v10z"/>
    <path d="M10.5 20v-3.2a1.5 1.5 0 0 1 3 0V20"/>
    <path d="M12 5V2.5l2.2.8-2.2.8"/>`,
  town: `
    <path d="M3.5 20v-6.5L8 9.5l4.5 4V20z"/>
    <path d="M12.5 20v-8l4-3.5 4 3.5v8z"/>
    <path d="M3 20h18"/>`,
  village: `
    <path d="M6 20v-7l6-5 6 5v7z"/>
    <path d="M10.5 20v-3.5h3V20"/>`,
  district: `
    <path d="M4.5 4.5h15v15h-15z"/>
    <path d="M4.5 12h15M12 4.5v15" stroke-dasharray="1.6 1.6"/>`,
  castle: `
    <path d="M5 20V8h2.5v2H10V8h4v2h2.5V8H19v12z"/>
    <path d="M10 20v-4a2 2 0 0 1 4 0v4"/>
    <path d="M12 8V3.5l2.5 1-2.5 1"/>`,
  dungeon: `
    <path d="M4 20V11a8 8 0 0 1 16 0v9z"/>
    <path class="f" d="M8 20v-8a4 4 0 0 1 8 0v8z"/>`,
  ruins: `
    <path d="M5 20V8.5M9 20v-8M15 20v-5.5M19 20V9"/>
    <path d="M3.5 8.5h7l-1.2-2"/>
    <path d="M13.5 9h7"/>
    <path d="M3 20h18"/>`,
  forest: `
    <path d="M12 2.5 6 11h3l-4 6h14l-4-6h3z"/>
    <path d="M12 17v4.5"/>`,
  mountain: `
    <path d="M2.5 20 9.5 7l3.5 6 2.5-4 6 11z"/>
    <path d="M7.5 10.8 9.5 12l2-1.4"/>`,
  landmark: `
    <path d="M9.5 20 10.5 6 12 3.5 13.5 6l1 14z"/>
    <path d="M6.5 20.5h11"/>`,
  poi: `
    <path d="M12 3.5 20.5 12 12 20.5 3.5 12z"/>
    <circle class="f" cx="12" cy="12" r="2.2"/>`,
  building: `
    <path d="M5 20V10.5L12 5l7 5.5V20z"/>
    <path d="M10 20v-5h4v5"/>`,
  tavern: `
    <path d="M6 7h9v12.5H6z"/>
    <path d="M15 9.5h2.2a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H15"/>
    <path d="M6 7c0-2.2 2-2.8 3-2 .6-1.3 3.4-1.3 4 .3 1.6-.5 2.6.7 2 1.7"/>`,
  temple: `
    <path d="M3.5 9 12 4l8.5 5z"/>
    <path d="M6 9.5V18M10 9.5V18M14 9.5V18M18 9.5V18"/>
    <path d="M3.5 20.5h17M4.5 18h15"/>`,
  shop: `
    <path d="M4 10 5.5 5h13L20 10z"/>
    <path d="M5 10v10h14V10"/>
    <path d="M9 20v-5.5h6V20"/>`,
};

export function glyphSVG(name, extraClass = '') {
  const body = GLYPHS[name] || GLYPHS.poi;
  return `<svg class="glyph ${extraClass}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
}
