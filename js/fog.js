/**
 * Fog of war: mist over every part of the map that no named place reaches.
 *
 * The fog is drawn once into a small canvas at map proportions, and that one
 * canvas serves both views:
 *   - in 2D it lies over the map image, stretched to the map's size;
 *   - in 3D it is draped as a mist sheet just above the ground (see
 *     world3d/fog-sheet.js), so at the hand-over between views the two are
 *     pixel-for-pixel the same.
 *
 * What clears the fog:
 *   - territories (kingdoms, regions …) are clear across their whole outline;
 *   - every other placed location clears a soft circle, sized by its type;
 *     a realm with no outline clears a wide one around its name.
 * The fog follows the store, so it thickens in older eras, where fewer places
 * are known, and clears as places are added or moved in placement mode.
 */

import { typeOf } from './types.js';
import { isTerritory } from './territories.js';

const RES = 640;                  // fog canvas width; height follows the map
const MIST = [233, 228, 214];     // pale parchment mist

/** How far a place clears the fog around it, in map pixels. */
const REACH = {
  realm: 170, city: 120, town: 85, village: 60, district: 45,
  castle: 75, dungeon: 80, ruins: 80, forest: 80, mountain: 80, landmark: 80, poi: 55,
  establishment: 40,
};

export class FogOfWar {
  constructor({ store }) {
    this.store = store;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'world__fog';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.listeners = new Set();
    this.enabled = true;
    this.mapId = null;
    this.noise = null;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  setEnabled(on) {
    this.enabled = on;
    this.canvas.classList.toggle('is-off', !on);
    for (const fn of this.listeners) fn();
  }

  /** Redraw the fog for a map from the places that stand on it now. */
  draw(mapId = this.mapId) {
    const map = this.store.map(mapId);
    if (!map) return;
    this.mapId = mapId;
    const W = RES;
    const H = Math.max(1, Math.round((RES * map.height) / map.width));
    const s = W / map.width;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      this.noise = cloudNoise(W, H);
    }

    // 1. A mask of what is known: white where a place reaches.
    const mask = document.createElement('canvas');
    mask.width = W;
    mask.height = H;
    const m = mask.getContext('2d');
    m.fillStyle = '#000';
    m.fillRect(0, 0, W, H);
    for (const loc of this.store.onMap(mapId)) {
      if (isTerritory(loc)) {
        m.fillStyle = '#fff';
        m.beginPath();
        loc.area.forEach(([x, y], i) => (i ? m.lineTo(x * s, y * s) : m.moveTo(x * s, y * s)));
        m.closePath();
        m.fill();
        continue;
      }
      const t = typeOf(loc);
      const r = (loc.fogReach ?? REACH[t.marker === 'label' ? 'realm' : t.category === 'establishment' ? 'establishment' : loc.type] ?? REACH.poi) * s;
      const [x, y] = [loc.at[0] * s, loc.at[1] * s];
      const g = m.createRadialGradient(x, y, r * 0.45, x, y, r);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      m.fillStyle = g;
      m.fillRect(x - r, y - r, r * 2, r * 2);
    }
    const known = blur(m.getImageData(0, 0, W, H), 10);

    // 2. The mist itself: cloudy, thinning where the map is known.
    const ctx = this.canvas.getContext('2d');
    const out = ctx.createImageData(W, H);
    const o = out.data;
    const n = this.noise;
    // Feathered at the edges like the map image, so the mist thins over the open sea.
    const edge = (t) => Math.min(1, t / 0.05, (1 - t) / 0.05);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) {
      const fade = edge(((i % W) + 0.5) / W) * edge((Math.floor(i / W) + 0.5) / H);
      const seen = known[i] / 255;
      const fog = smooth(1 - seen);
      const c = n[i];
      const a = fog * (0.58 + 0.4 * c);
      const shade = 0.93 + 0.1 * c;
      o[p] = Math.min(255, MIST[0] * shade);
      o[p + 1] = Math.min(255, MIST[1] * shade);
      o[p + 2] = Math.min(255, MIST[2] * shade);
      o[p + 3] = Math.round(Math.min(0.9, a) * fade * 255);
    }
    ctx.putImageData(out, 0, 0);
    for (const fn of this.listeners) fn();
  }
}

function smooth(t) {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
}

/** Separable box blur of the red channel, three passes (close to Gaussian). */
function blur(img, radius) {
  const { width: W, height: H, data } = img;
  let a = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) a[i] = data[i * 4];
  let b = new Float32Array(W * H);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < H; y++) {           // horizontal
      let acc = 0;
      const row = y * W;
      for (let x = -radius; x <= radius; x++) acc += a[row + Math.min(W - 1, Math.max(0, x))];
      for (let x = 0; x < W; x++) {
        b[row + x] = acc / (radius * 2 + 1);
        acc += a[row + Math.min(W - 1, x + radius + 1)] - a[row + Math.max(0, x - radius)];
      }
    }
    for (let x = 0; x < W; x++) {           // vertical
      let acc = 0;
      for (let y = -radius; y <= radius; y++) acc += b[Math.min(H - 1, Math.max(0, y)) * W + x];
      for (let y = 0; y < H; y++) {
        a[y * W + x] = acc / (radius * 2 + 1);
        acc += b[Math.min(H - 1, y + radius + 1) * W + x] - b[Math.max(0, y - radius) * W + x];
      }
    }
  }
  return a;
}

/** Soft cloud texture, 0..1, made once per canvas size. */
function cloudNoise(W, H) {
  const hash = (x, y) => {
    const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return h - Math.floor(h);
  };
  const vnoise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let f = 0, w = 0.5, px = x / 48, py = y / 48;
      for (let o = 0; o < 4; o++) { f += w * vnoise(px, py); px *= 2.03; py *= 2.03; w *= 0.5; }
      out[y * W + x] = Math.min(1, Math.max(0, (f - 0.2) / 0.6));
    }
  }
  return out;
}
