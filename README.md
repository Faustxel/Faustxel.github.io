# Campaign Atlas

An interactive fantasy atlas for a D&D campaign. You can pan and zoom the map and click places to read about them. Places nest inside one another (kingdom → region → city → district → building). With one button the map rises into a 3D model of the same world, and lays itself flat again.

It is a plain static site: HTML, CSS and JavaScript modules. It has no build step, and GitHub Pages serves it exactly as it is in the repository. The only third-party code is a trimmed copy of [Three.js](https://threejs.org) in `js/vendor/` (MIT licence alongside it). It is loaded only when the 3D view is wanted.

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
js/eras.js            eras: step through the ages of the world
js/fog.js             fog of war over lands no named place reaches (2D and 3D)
js/archive.js         the lore archive: index of every place, full entries, go-there buttons
js/types.js           location types: glyphs, zoom ranges, panel layout per category
js/store.js           loads the data and answers hierarchy questions
js/editor.js          placement tools (only loaded with ?edit)
js/territories.js     political geography shared by both views (which outlines are territories, hover picking)
js/world3d/           the 3D view, loaded on demand:
  world3d.js            the view itself: render loop, the rise/flatten transition, sync with the 2D map
  terrain-worker.js     reads the map image and works out land, sea, mountains, forests and elevation
  terrain-data.js       runs the worker and wraps its result
  relief.js             terrain chunks with level of detail, water, the plinth
  forest.js             instanced trees, culled and thinned by distance
  landmarks.js          small low-poly models of cities and landmarks
  territory-overlay.js  borders and highlights painted onto the terrain
  camera-rig.js         orbit camera: pan, rotate, tilt, zoom, fly-to, picking
  shaders.js            GLSL for terrain, water and plinth
js/vendor/three.js    Three.js (minified, only the parts used)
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
  "sections": [
    { "title": "Any heading you like", "text": "…" },
    { "title": "Where this is", "text": "…", "basis": "reading" },
    { "title": "What is said", "text": "…", "basis": "rumour" }
  ],
  "unknown": ["Questions play has not answered yet."],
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
| `area` | Optional outline: `[[x, y], [x, y], …]`. Drawn as a dashed border and hatched when selected. Selecting the place zooms to fit the outline. On a realm type it makes the place a *territory* (see below). |
| `color` | Optional accent colour, used for the outline and the panel (e.g. a kingdom's heraldry). Territories are highlighted in this colour in both views. |
| `territory` | `true` treats an outlined place of any type as a territory; `false` stops an outlined realm from being one. |
| `zoom` | `[min, max]` zoom range in which the marker is shown. Overrides the type's default. `1` means the whole map fits the screen; `null` as max means no upper limit (e.g. a capital: `[0, null]`). |
| `labelPriority` | Extra weight when names crowd each other (e.g. `2` for a capital). Higher wins. |
| `sections[].basis` | Marks a section as something other than established canon. `"reading"`: the cartographer's inference from the map and the lore, not stated in play. `"rumour"`: hearsay or unconfirmed claims. Both are shown in italics under a small note. Leave it out for canon. |
| `unknown` | A list of open questions, shown at the end of the panel as *Still unknown*. Use it to keep a gap a gap rather than filling it with guesses. |
| `labelPos` | `right` (default), `left`, `above` or `below`: where a marker's name sits. |
| `labelSize`, `labelAngle` | Size multiplier and rotation in degrees for realm lettering. |
| `marker` | Set it to `"label"` to draw any place as lettering only, without a symbol (e.g. a large forest). |
| `glyph` | Use another type's symbol. |
| `typeLabel` | Overrides the word shown above the name (e.g. `"Free City"`). |
| `submap`, `map` | See *Maps within maps*. |
| `model` | The 3D model drawn for the place. See *Models of places*. |
| `ruined` | `true` draws the 3D model broken: gaps in the walls, toppled towers, burnt-out houses. |
| `facing`, `modelScale` | Turn the 3D model by this many degrees, or scale it (`1` is normal size). |

A place with no `at` is still listed in its parent's panel and found by search, but has no marker until it is placed (see *Placement mode*).

**Text formatting** works in any text field: `**bold**`, `*italic*`, `- ` at the start of lines for a list, and `[[id]]` or `[[id|shown text]]` to link to another place. A text field may also be an array of paragraphs.

### Types

Types are defined in `js/types.js`. Each one sets its symbol, the zoom levels where it appears, and which panel layout it uses:

| Category | Types | Panel |
| --- | --- | --- |
| realm | `empire`, `kingdom`, `republic`, `region`, `province`, `territory` | Lettered across the map with no pin. Panel has a large heraldic title, with *Lands & holdings* near the top. |
| settlement | `city`, `town`, `village`, `district` | Civic layout: *At present*, people, places within. |
| site | `castle`, `dungeon`, `ruins` | Dark ink-wash header. Quests and threads come first. |
| wild | `forest`, `mountain`, `landmark`, `poi` | Naturalist's-notebook style. |
| establishment | `building`, `tavern`, `temple`, `shop` | Small and intimate, with a signboard type label. |

### How names appear as you zoom

Names come and go with the zoom, as on a road atlas or a web map:

- **Whole world:** kingdoms and nations, capitals and a few major landmarks.
- **Closer:** regions, cities, landmarks, then towns, castles and ruins.
- **Close in:** the kingdom lettering fades out; villages and districts appear.
- **Street level:** buildings and establishments; region lettering fades last.

Each type's range is its `zoom` in `js/types.js` (a place's own `zoom` overrides it). Names fade in and out over a short band at each end of their range rather than popping. Where names would overlap, the more important place keeps its name (the selected place first, then the one under the pointer, then by type and `labelPriority`) and the others step aside. A small **+n** on the one that stayed lists them; click it to choose one. Realm lettering never hides a place's name: where they cross, the lettering fades back. Selecting a place always shows it and its children, whatever the zoom. The 2D map and the 3D view use the same rules.

To add a new type, add one line to `TYPES` in `js/types.js` and, if you like, a symbol to `GLYPHS`.

### Splitting the data

`data/atlas.json` → `locationSources` lists every location file to load. When one file grows large you can split it, e.g. `data/locations/jovia.json`. A place can name a parent in any other file.

## Territories and borders

Any realm-type place (empire, kingdom, republic, region, province, territory) with an `area` outline is a **territory**. Borders are drawn from that outline and from nothing else, so the 2D map and the 3D model always agree. To draw a border, trace the area in placement mode (below).

- Borders are faint until you need them. Top-level realms get a solid line; provinces and other subdivisions get a dashed one.
- **Hovering** a territory traces its edge in its `color` and tints the inside a little. A label shows its name, its type (or `typeLabel`) and its `faction`. Moving from one territory to the next cross-fades, so the highlight never flickers.
- **Clicking** a territory opens its panel and keeps it outlined while it is selected.
- **Drilling down:** with nothing selected, hovering offers the broadest territory (the kingdom before its provinces). Once one is selected, hovering inside it offers the next level down.
- Hover and selection are one shared state: switching views keeps them.

## The 3D view

Zoom in on the world map and the land rises by itself into a 3D model of the world. Zoom back out and it lays itself flat again. You can also switch either way at any zoom with **Raise the land** / **Lay it flat** (above the zoom buttons). The button's choice sticks: lay the land flat while zoomed in and it stays flat as you zoom further, until you next zoom out and back in. Flying to a place never changes the view; only your own zooming does. The zoom levels where this happens are `AUTO_VIEW` in `js/main.js` (the land rises at 2.2× the whole-map zoom and flattens below about 1.45×). Placement mode (`?edit`) turns this off. If you keep scrolling while the view is changing, that zoom is applied once the change is done.

As the land rises the camera tilts and mountains, hills and valleys grow out of the painted map; flattening runs the same change in reverse. Both directions are animated with no cut, and the view lands on exactly the spot you were looking at. All places, outlines and the panel work the same as in 2D.

The landscape comes from the map image itself, not from separate data: the generator reads coast, sea, rivers, lakes, the painted mountain ranges, forests and dry country from the pixels. So the model shows the map's own geography and nothing that isn't on it. If you replace the world map image, the 3D world follows. It is built in a background thread the first time it is needed (or quietly in advance on large screens) and takes a second or two.

| 3D controls | |
| --- | --- |
| Drag | Pan |
| Right-drag, or Shift/Ctrl/Alt + drag | Rotate and tilt |
| Two fingers | Pinch to zoom, twist to rotate, drag up/down to tilt |
| Scroll | Zoom towards the cursor |
| Double-click | Fly in (Shift + double-click: out) |
| ↺ ↻ buttons, `Q` / `E` | Turn the world |
| Needle button, `N` | North up |
| `R` / `F` | Tilt up / down |
| `0`, ⛶ button or the atlas title | Whole world |

### Models of places

Placed cities, towns, villages, castles, ruins, dungeons, temples and landmarks stand on the 3D land as small models. They grow in after the land has risen and fold away before it flattens. A place's marker floats just above its model. Each model settles onto the slope it stands on. Its houses and walls keep off the water and clear the trees around them. A place keeps the same look every time: its random details come from its `id`.

The model follows the place's `type`; set `model` to choose another:

| `model` | What it shows | Default for |
| --- | --- | --- |
| `village`, `town`, `city` | Houses; a town adds a church tower, a city a wall ring and a keep | `village`, `town`, `city` |
| `capital` | A large walled city with a castle on a mound | |
| `metropolis` | An open city of low flat-roofed buildings, two colosseums and a tall spire | |
| `port` | Houses on the shore; a road and pier run to the nearest water, with boats | |
| `castle` | Curtain walls, corner towers and a keep | `castle` |
| `compound` | A walled compound of flat-roofed halls | |
| `academy` | A domed auditorium ringed by six departments, dormitories behind | |
| `colosseum` | A two-tier oval arena | |
| `shrine` | A columned temple with a sword on a pedestal | `temple` |
| `ruins` | Broken walls and fallen columns around a way down | `ruins`, `dungeon` |
| `pit` | A black hole in the ground with a broken rim, cracks and dead trunks | |
| `library` | A columned hall under a dome | |
| `tower` | A slender monument | `landmark` |
| `none` | No model: just the marker (e.g. a castle that is already part of its city's model) | |

The 3D view needs WebGL 2. Where it is missing the button doesn't appear and the 2D atlas works as before. The view lowers its own resolution on slow devices. Sub-maps (a city's own map, say) are 2D only: opening one lays the world flat first.

## Eras

Under the search in the top left, **‹ era ›** steps through the ages of the world (or press `[` and `]`). Click the era's name for a timeline of every era and the story of the chosen one. The map shows only what the lore places in that era: in the Age of Lumirion, only Lumirion stands, and in King August's Morpethos, Cavora and Dravara are marked as lost to rebellion. Older eras tint the map with age, 3D models of places that don't yet stand fold away, and an **In this era** note in the panel says what a place was then. In an era with only a few known places, the map frames them all. Opening a place that doesn't stand in the era being shown returns the map to the present.

Eras are data, in `data/eras.json`, oldest first; the last is the present:

```json
{
  "id": "august",
  "name": "King August's Morpethos",
  "when": "Before King Valen",
  "tone": "past",
  "summary": "What the world was like.",
  "places": ["morpethus", "cavora"],
  "status": { "cavora": "rebellion" },
  "notes": { "cavora": "Seized by rebellion." }
}
```

`places` is the list of places that stand in the era, or `"all"`. `tone` is `ancient`, `past`, `recent` or `present`, and sets how aged the map looks. `status` marks a place's condition (`rebellion` draws it in red). `notes` appear in the panel under *In this era*. Leave a place out of an era rather than guess: the older maps are meant to be sparse.

## Fog of war

Mist lies over every part of the world map that no named place reaches. A territory with an outline is clear across its whole area. Every other placed location clears a soft circle around itself, sized by its type: a realm with no outline clears a wide one, a city less, a village or a tavern only a little. The fog is drawn from the data, so placing a new location in `?edit` clears the land around it, and older eras, where fewer places are known, are mistier. In 3D the same mist is draped just above the ground and drifts slowly, with the peaks rising out of it. Press `G` to lift it or settle it again.

To give one place a wider or narrower reach, add `"fogReach"` to it, in map pixels (`"fogReach": 200`). Sub-maps have no fog.

## The lore archive

The **Archive** button at the top right (or `L`) opens every recorded place in one book. On the left is an index of all places, nested as they are on the map and filterable by name, alias, type or summary. On the right is the full entry for the chosen place, written by the same renderer as the side panel. Links inside an entry open that entry in the archive.

Every place that stands on a map has a target button, in the index and as **Go there** above its entry. It closes the archive, selects the place and flies the camera to it, in the 2D map or the 3D view, whichever is showing. Places with no `at` are marked *unmapped*. The archive opens at the selected place, if there is one; `Esc` closes it.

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
- **Select an unplaced place → Place on map**, then click where it stands. `Esc` cancels.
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
| `L` or **Archive** (top right) | Open the lore archive |
| `[` `]` or **‹ ›** (top left) | Step to an earlier or later era |
| `G` | Lift or settle the fog of war |
| `Esc` | Close the panel (or the **+n** list) |
| **+n** on a marker | List the places close by whose names gave way, and pick one |
| Atlas title | Back to the whole world map |

Add `?debug` to the address to expose the atlas's internals as `atlasDebug` in the browser console.
