# Campaign Atlas

An interactive fantasy atlas for a D&D campaign. You can pan and zoom the map and click places to read about them. Places nest inside one another (kingdom → region → city → district → building).

It is a plain static site: HTML, CSS and JavaScript modules. It has no build step and no dependencies, so GitHub Pages serves it exactly as it is in the repository.

## Running it locally

Browsers won't load the data files from a page opened straight from disk (`file://`), so serve the folder:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. On GitHub Pages it works with no extra steps.

## How it is put together

```
index.html            page shell
css/atlas.css         all styling
js/main.js            wiring: selection, trail, search, keyboard, deep links
js/viewport.js        pan / zoom engine (drag, inertia, wheel, pinch, bounds, fly-to)
js/markers.js         map markers, lettering and area outlines
js/folio.js           the information panel
js/types.js           location types: glyphs, zoom ranges, panel layout per category
js/store.js           loads the data and answers hierarchy questions
js/editor.js          placement tools (only loaded with ?edit)
data/atlas.json       atlas title, maps, and which location files to load
data/locations.json   the places themselves
assets/maps/          map images
```

All campaign content lives in `data/`. None of the code mentions a particular place, so you add and change places by editing JSON only.

## Adding and editing places

Each place is one object in the `locations` array of `data/locations.json`. The list is flat: a place points to its parent by `id` and is never nested inside it, so adding a place means adding one object.

```json
{
  "id": "herakos",
  "name": "Herakos",
  "type": "city",
  "parent": "jovia",
  "at": [910, 806],

  "summary": "One line shown under the name.",
  "description": "Main text. Blank lines start new paragraphs.",
  "history": "…",
  "faction": "Who rules or controls it",
  "facts": { "Population": "12,000", "Ruler": "[[some-npc-place-or-text]]" },
  "current": "What is happening right now (shown in red ink near the top).",
  "npcs": [
    { "name": "…", "role": "…", "status": "alive", "notes": "…" }
  ],
  "establishments": [
    { "name": "…", "kind": "Tavern", "notes": "…", "id": "optional-id-of-a-place" }
  ],
  "hooks": [
    { "kind": "quest", "title": "…", "text": "…", "status": "active" },
    { "kind": "rumor", "title": "…" },
    { "kind": "conflict", "title": "…" },
    { "kind": "event", "title": "…", "status": "resolved" }
  ],
  "notes": "Anything else.",
  "sections": [ { "title": "Any heading you like", "text": "…" } ],
  "tags": ["Starting point"],
  "aliases": ["Other names it is known by"],
  "image": "assets/art/herakos.webp"
}
```

Every field except `id` is optional, and sections with nothing in them are not shown. Any field the atlas doesn't recognise is ignored. That means you (or a tool later) can store extra data without breaking anything.

| Field | Meaning |
| --- | --- |
| `id` | Unique key. Lower case with dashes. Also used in links: `index.html#herakos` opens that place. |
| `type` | One of the types below. An unknown type is shown as a point of interest. |
| `parent` | `id` of the place this one belongs to. Leave it out for top-level places. |
| `at` | `[x, y]` in pixels of the map image. A place without `at` doesn't appear on the map, but you can still open it from its parent or from search. |
| `area` | Optional outline: `[[x, y], [x, y], …]`. Drawn as a dashed border and hatched when selected. Selecting the place zooms to fit the outline. |
| `color` | Optional accent colour, used for the outline and the panel (e.g. a kingdom's heraldry). |
| `zoom` | `[min, max]` zoom range in which the marker is shown. Overrides the type's default. `1` means the whole map fits the screen. |
| `labelPos` | `right` (default), `left`, `above` or `below`: where a marker's name sits. |
| `labelSize`, `labelAngle` | Size multiplier and rotation in degrees for realm lettering. |
| `marker` | Set it to `"label"` to draw any place as lettering only, without a symbol (e.g. a large forest). |
| `glyph` | Use another type's symbol. |
| `typeLabel` | Overrides the word shown above the name (e.g. `"Free City"`). |
| `submap`, `map` | See *Maps within maps*. |

**Text formatting** works in any text field: `**bold**`, `*italic*`, `- ` at the start of lines for a list, and `[[id]]` or `[[id|shown text]]` to link to another place. A text field may also be an array of paragraphs.

### Types

Types are defined in `js/types.js`. Each one sets its symbol, the zoom levels where it appears, and which panel layout it uses:

| Category | Types | Panel |
| --- | --- | --- |
| realm | `kingdom`, `region` | Lettered across the map with no pin. Panel has a large heraldic title, with *Lands & holdings* near the top. |
| settlement | `city`, `town`, `village`, `district` | Civic layout: *At present*, people, places within. |
| site | `castle`, `dungeon`, `ruins` | Dark ink-wash header. Quests and threads come first. |
| wild | `forest`, `mountain`, `landmark`, `poi` | Naturalist's-notebook style. |
| establishment | `building`, `tavern`, `temple`, `shop` | Small and intimate, with a signboard type label. |

Small places only appear once you zoom in far enough: towns, villages, buildings and so on. Selecting a place always shows its children, whatever the zoom.

To add a new type, add one line to `TYPES` in `js/types.js` and, if you like, a symbol to `GLYPHS`.

### Splitting the data

`data/atlas.json` → `locationSources` lists every location file to load. When one file grows large you can split it, e.g. `data/locations/jovia.json`. A place can name a parent in any other file.

## Maps within maps

To give a city (or dungeon, or kingdom) its own detailed map:

1. Put the image in `assets/maps/` and register it in `data/atlas.json`:
   ```json
   "maps": {
     "world":   { "name": "The Known World", "image": "assets/maps/world.webp", "width": 2000, "height": 1500 },
     "herakos": { "name": "Herakos", "image": "assets/maps/herakos.webp", "width": 3000, "height": 2000 }
   }
   ```
2. Add `"submap": "herakos"` to that place.

That place's panel then offers *Unfold the map of Herakos*. Its children are drawn on that map by default, with their `at` measured in the city map's pixels. To put one child back on the outer map, give it `"map": "world"`. `maxZoom` on a map sets how far it can be magnified (the default is 4× its pixel size).

## Placement mode

Open the atlas with `?edit` (e.g. `http://localhost:8000/?edit`) to place things by eye rather than working out coordinates:

- **Move the mouse** to see map coordinates.
- **Click empty map** to copy the coordinates there, or to create a new place at that spot. The *Within* field guesses the parent from any outlined area you clicked inside.
- **Drag a marker** to move it.
- **Select a place → Trace area** to outline it: click points around it, `Backspace` removes the last point, `Enter` finishes.
- **Download changes** saves the updated `locations.json`. Replace the file in the repository with it to keep the changes.

Nothing is saved anywhere until you download. The page warns you if you try to leave with unsaved changes. Text fields (descriptions, NPCs and so on) are written in the JSON itself.

## Using the atlas

| | |
| --- | --- |
| Drag | Pan |
| Scroll / pinch | Zoom around the cursor |
| Double-click | Zoom in (Shift + double-click zooms out) |
| `+` `−` `0` | Zoom in / zoom out / whole map |
| Arrow keys | Pan |
| `/` | Search |
| `Esc` | Close the panel |
| Atlas title | Back to the whole world map |
