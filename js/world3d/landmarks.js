/**
 * Small hand-built models for cities and landmarks in the 3D view.
 *
 * Every placed location (one with an "at" on this map) whose type or "model"
 * field names a kind below gets a little low-poly model at its position. The
 * models are made from boxes, prisms, cones and domes, flat-shaded and
 * vertex-coloured, and each is merged into a single mesh.
 *
 *   model   – optional kind, overriding the default for the type
 *             (city, capital, town, village, port, castle, compound, academy,
 *              colosseum, shrine, ruins, pit, library, tower)
 *   ruined  – true draws the place broken: gaps in the walls, toppled towers,
 *             rubble
 *   facing  – optional rotation in degrees (the port's pier points along +x
 *             before rotation)
 *   modelScale – optional size multiplier
 *
 * Sizes are in map pixels, the same units as the terrain.
 */

import * as THREE from '../vendor/three.js';

/** Default model for each location type; types not listed get none. */
const BY_TYPE = {
  city: 'city', town: 'town', village: 'village', castle: 'castle',
  ruins: 'ruins', dungeon: 'ruins', temple: 'shrine', landmark: 'tower',
};

const C = {
  stone: 0xcfc3a8, stoneDark: 0x9c917c, sand: 0xd9bf8f, plaster: 0xe9dfc8,
  marble: 0xeeeae0, roof: 0xa4503a, roof2: 0x8c3f2f, slate: 0x56606c,
  wood: 0x75522f, gold: 0xd8b445, steel: 0xc8ccd2, sail: 0xf1ead8,
  ground: 0x9b8a68, rubble: 0x8d836f, green: 0x6d7f3c, char: 0x4a4038,
};

/* ---------- a tiny geometry builder ---------- */

class Builder {
  constructor(seed = 1) {
    this.pos = []; this.col = [];
    this.seed = seed;
    this.rot = 0; this.ox = 0; this.oz = 0;
    this.depth = 0;
    // Set by the caller: ground (or water) height under a model-local point,
    // relative to the model's base, and whether that point is under water.
    this.ground = () => 0;
    this.wet = () => false;
  }

  /**
   * Build fn as one piece that sits on the ground under (x, z): on a slope
   * each house or tower settles to its own footing instead of floating or
   * being buried. Nested pieces move with their outermost one.
   */
  part(x, z, fn) {
    if (this.depth > 0) { fn(); return; }
    const [wx, , wz] = this.tx(x, 0, z);
    const dy = this.ground(wx, wz);
    const start = this.pos.length;
    this.depth++;
    fn();
    this.depth--;
    for (let i = start + 1; i < this.pos.length; i += 3) this.pos[i] += dy;
  }

  /** Is the point at (x, z) in the current frame on dry land? */
  dry(x, z) {
    const [wx, , wz] = this.tx(x, 0, z);
    return !this.wet(wx, wz);
  }

  /** Deterministic random numbers, so a place always looks the same. */
  rand() {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  /** Run fn with the given local frame (offset and turn) applied. */
  frame(x, z, rot, fn) {
    const saved = [this.ox, this.oz, this.rot];
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    this.ox += x * c + z * s; this.oz += -x * s + z * c;
    this.rot += rot;
    fn();
    [this.ox, this.oz, this.rot] = saved;
  }

  tx(x, y, z) {
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    return [this.ox + x * c + z * s, y, this.oz - x * s + z * c];
  }

  tri(a, b, c, color, shade = 1) {
    const col = new THREE.Color(color).multiplyScalar(shade);
    for (const p of [a, b, c]) {
      this.pos.push(...this.tx(...p));
      this.col.push(col.r, col.g, col.b);
    }
  }

  quad(a, b, c, d, color, shade) { this.tri(a, b, c, color, shade); this.tri(a, c, d, color, shade); }

  /** Box centred on (x, z), standing from y0 to y1, turned by rot. */
  box(x, z, w, d, y0, y1, color, rot = 0, topColor = color) {
    this.frame(x, z, rot, () => {
      const hw = w / 2, hd = d / 2;
      const p = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
      this.quad([p[0][0], y1, p[0][1]], [p[3][0], y1, p[3][1]], [p[2][0], y1, p[2][1]], [p[1][0], y1, p[1][1]], topColor);
      this.walls(p, y0, y1, color);
    });
  }

  /** Upright prism (cylinder) with n sides. */
  prism(x, z, r, y0, y1, color, n = 8, topColor = color, rz = r) {
    const p = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      p.push([x + Math.cos(a) * r, z + Math.sin(a) * rz]);
    }
    for (let i = 1; i < n - 1; i++) {
      this.tri([p[0][0], y1, p[0][1]], [p[i + 1][0], y1, p[i + 1][1]], [p[i][0], y1, p[i][1]], topColor);
    }
    this.walls(p, y0, y1, color);
  }

  /** Side walls of an upright polygon (wound counter-clockwise seen from above). */
  walls(p, y0, y1, color) {
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      this.quad([a[0], y0, a[1]], [a[0], y1, a[1]], [b[0], y1, b[1]], [b[0], y0, b[1]], color, 0.92);
    }
  }

  /** Cone or pyramid roof. */
  cone(x, z, r, y0, h, color, n = 8, rot = 0) {
    for (let i = 0; i < n; i++) {
      const a = rot + (i / n) * Math.PI * 2, b = rot + ((i + 1) / n) * Math.PI * 2;
      this.tri([x, y0 + h, z], [x + Math.cos(b) * r, y0, z + Math.sin(b) * r], [x + Math.cos(a) * r, y0, z + Math.sin(a) * r], color);
    }
  }

  /** Low-poly dome. */
  dome(x, z, r, y0, color, n = 10, rings = 3) {
    for (let j = 0; j < rings; j++) {
      const t0 = (j / rings) * Math.PI / 2, t1 = ((j + 1) / rings) * Math.PI / 2;
      const r0 = Math.cos(t0) * r, r1 = Math.cos(t1) * r;
      const y0a = y0 + Math.sin(t0) * r, y1a = y0 + Math.sin(t1) * r;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2;
        const A0 = [x + Math.cos(a) * r0, y0a, z + Math.sin(a) * r0];
        const B0 = [x + Math.cos(b) * r0, y0a, z + Math.sin(b) * r0];
        const A1 = [x + Math.cos(a) * r1, y1a, z + Math.sin(a) * r1];
        const B1 = [x + Math.cos(b) * r1, y1a, z + Math.sin(b) * r1];
        if (j === rings - 1) this.tri(A0, A1, B0, color);
        else this.quad(A0, A1, B1, B0, color);
      }
    }
  }

  /** A house: walls plus a gabled roof along its width. */
  house(x, z, w, d, h, rot, wall = C.plaster, roof = C.roof) {
    this.box(x, z, w, d, -3, h, wall, rot);
    this.frame(x, z, rot, () => {
      const hw = w / 2 + 0.25, hd = d / 2 + 0.25, top = h + d * 0.45;
      this.quad([-hw, h, -hd], [-hw, top, 0], [hw, top, 0], [hw, h, -hd], roof);
      this.quad([hw, h, hd], [hw, top, 0], [-hw, top, 0], [-hw, h, hd], roof, 0.85);
      this.tri([-hw, h, hd], [-hw, top, 0], [-hw, h, -hd], wall, 0.9);
      this.tri([hw, h, -hd], [hw, top, 0], [hw, h, hd], wall, 0.9);
    });
  }

  /** Round tower with a conical roof (or a broken top). */
  tower(x, z, r, h, wall = C.stone, roof = C.slate, broken = false) {
    if (broken) {
      this.prism(x, z, r, -3, h * 0.55, wall, 7, C.stoneDark);
      this.box(x + r * 1.3, z + r * 0.4, r * 0.8, r * 0.6, 0, r * 0.5, C.rubble, 0.6);
      return;
    }
    this.prism(x, z, r, -3, h, wall, 7);
    this.cone(x, z, r * 1.25, h, r * 2, roof, 7);
  }

  /** Ring of wall segments with towers; gaps where ruined. */
  wallRing(rx, rz, h, n, color, ruined, towerEvery = 2, roof = C.slate) {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2;
      const ax = Math.cos(a) * rx, az = Math.sin(a) * rz, bx = Math.cos(b) * rx, bz = Math.sin(b) * rz;
      const broken = ruined && this.rand() < 0.4;
      const len = Math.hypot(bx - ax, bz - az);
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      const rot = -Math.atan2(bz - az, bx - ax);
      if (!this.dry(mx, mz)) continue;
      if (broken) {
        this.box(mx, mz, len * 0.35, 1.2, -3, h * 0.4, C.stoneDark, rot);
        this.box(mx + 1.2, mz + 1.4, 1.4, 1.1, 0, 0.8, C.rubble, rot + 0.7);
      } else {
        this.box(mx, mz, len + 0.6, 1.2, -3, h, color, rot, C.stoneDark);
      }
      if (i % towerEvery === 0) this.tower(ax, az, 1.5, h + 2.2, color, roof, ruined && this.rand() < 0.5);
    }
  }

  /** Scatter houses on a disc, avoiding a clear centre. */
  houses(count, rMin, rMax, size, wall, roof, ruined = false) {
    for (let i = 0; i < count; i++) {
      const a = this.rand() * Math.PI * 2;
      const r = rMin + Math.sqrt(this.rand()) * (rMax - rMin);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!this.dry(x, z)) continue;
      const w = size * (0.8 + this.rand() * 0.7), d = size * (0.6 + this.rand() * 0.4);
      const h = size * (0.6 + this.rand() * 0.8);
      if (ruined && this.rand() < 0.45) {
        this.box(x, z, w, d, -3, h * 0.35, C.char, a);
        this.box(x + 0.6, z - 0.4, w * 0.4, d * 0.5, 0, h * 0.15 + 0.3, C.rubble, a + 1);
      } else {
        this.house(x, z, w, d, h, a + Math.PI / 2 + (this.rand() - 0.5) * 0.4, wall, roof);
      }
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

// Every primitive settles onto the ground as one piece.
for (const name of ['box', 'prism', 'cone', 'dome', 'house', 'tower']) {
  const fn = Builder.prototype[name];
  Builder.prototype[name] = function (x, z, ...rest) {
    this.part(x, z, () => fn.call(this, x, z, ...rest));
  };
}

/** Footprint radius of each model, used to clear trees and find water. */
const RADIUS = {
  pit: 21, village: 8, town: 12, city: 17, capital: 25, metropolis: 22, port: 16, castle: 10,
  compound: 12, academy: 24, colosseum: 15, shrine: 8, ruins: 12, library: 12, tower: 5,
};

/* ---------- the models ---------- */

const MODELS = {
  village(b, o) {
    b.houses(4, 1.5, 6, 2.6, C.plaster, C.roof2, o.ruined);
  },

  town(b, o) {
    b.houses(8, 3, 10, 3, C.plaster, C.roof, o.ruined);
    b.box(0, 0, 3, 3, -3, 6, C.stone);           // church tower
    b.cone(0, 0, 2.3, 6, 3.5, C.slate, 4, Math.PI / 4);
  },

  city(b, o) {
    b.houses(16, 4, 13, 3.2, C.plaster, C.roof, o.ruined);
    b.wallRing(15, 15, 3.2, 12, C.stone, o.ruined, 2);
    b.tower(0, 0, 2.4, 9, C.stone, C.roof2, o.ruined);
  },

  capital(b, o) {
    b.houses(26, 10, 20, 3.4, C.sand, C.roof, o.ruined);
    b.wallRing(23, 23, 3.8, 16, C.sand, o.ruined, 2);
    // Inner castle on a raised mound.
    b.prism(0, 0, 9, -3, 2, C.ground, 10, C.stoneDark);
    b.wallRing(7.5, 7.5, 3.5, 8, C.stone, o.ruined, 1, C.slate);
    const keepH = o.ruined ? 10 : 14;
    b.box(0, 0, 7, 6, 2, keepH, C.stone, 0, C.stoneDark);
    if (o.ruined) {
      b.box(2, -1, 3, 2.6, keepH, keepH + 2.5, C.stone, 0.2);
      b.box(-4.5, 3.5, 3, 2, 2, 3.2, C.rubble, 0.6);
      b.box(4.5, 4, 2.4, 1.8, 2, 2.8, C.rubble, 1.4);
    } else {
      b.tower(-3.5, -3, 1.6, keepH + 4, C.stone, C.slate);
      b.tower(3.5, 3, 1.6, keepH + 4, C.stone, C.slate);
      b.box(0, 0, 3.6, 3.2, keepH, keepH + 4, C.stone);
      b.cone(0, 0, 2.8, keepH + 4, 3.5, C.slate, 4, Math.PI / 4);
    }
  },

  port(b, o) {
    // Houses on the landward side (-x); a road and pier run out along +x to
    // the water (o.shore: distance to it), with boats moored at the end.
    b.frame(-6, 0, 0, () => b.houses(12, 2, 9, 3, C.plaster, C.roof, o.ruined));
    b.tower(-6, 0, 2, 8, C.stone, C.roof2, o.ruined);
    if (o.shore == null) return;
    const end = o.shore + 7;
    for (let x = 3; x < end; x += 4) {
      const dry = b.dry(x, 0);
      b.box(x + 2, 0, 4.2, 2.2, dry ? -3 : -2.5, dry ? 0.2 : 0.6, dry ? C.ground : C.wood);
    }
    b.box(end, 3, 2, 6, -2.5, 0.6, C.wood);
    for (const [x, z, r] of [[end - 4, -3.2, 0.1], [end + 2, 7.5, Math.PI / 2 + 0.2]]) {
      b.frame(x, z, r, () => {
        b.box(0, 0, 6, 2, -0.6, 0.6, C.wood, 0, C.wood);
        b.box(0, 0, 0.35, 0.35, 0.6, 6, C.wood);
        b.box(0.2, 0, 0.15, 3, 1.8, 5.4, C.sail);
      });
    }
  },

  castle(b, o) {
    const s = 7;
    for (const [x, z, w, d] of [[0, -s, 2 * s, 1.4], [0, s, 2 * s, 1.4], [-s, 0, 1.4, 2 * s], [s, 0, 1.4, 2 * s]]) {
      b.box(x, z, w, d, -3, 4, C.stone, 0, C.stoneDark);
    }
    for (const [x, z] of [[-s, -s], [s, -s], [s, s], [-s, s]]) b.tower(x, z, 1.8, 7, C.stone, C.slate, o.ruined && b.rand() < 0.5);
    b.box(0, 0, 6, 6, -3, 10, C.stone, 0, C.stoneDark);
    b.cone(0, 0, 4.4, 10, 4, C.slate, 4, Math.PI / 4);
  },

  compound(b, o) {
    const w = 18, d = 13;
    for (const [x, z, ww, dd] of [[0, -d / 2, w, 1.1], [0, d / 2, w, 1.1], [-w / 2, 0, 1.1, d], [w / 2, 0, 1.1, d]]) {
      b.box(x, z, ww, dd, -3, 3, C.plaster, 0, C.stoneDark);
    }
    b.box(-3, 0, 7, 6, -3, 5, C.marble, 0, C.slate);
    b.box(4.5, -2.5, 4, 3.5, -3, 3.5, C.plaster, 0, C.slate);
    b.box(4.5, 2.8, 4, 3, -3, 4, C.plaster, 0, C.slate);
    b.box(-w / 2 - 0.2, 0, 1.6, 3, 0, 4.2, C.wood);   // gate
  },

  academy(b) {
    // Central auditorium with six departments ringed around it; dorms behind.
    b.prism(0, 0, 7, -3, 5, C.marble, 14, C.stone);
    b.dome(0, 0, 6.2, 5, C.slate, 14, 3);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const x = Math.cos(a) * 12, z = Math.sin(a) * 12;
      b.part(x, z, () => {
        b.box(x, z, 5, 7, -3, 6, C.sand, -a, C.stone);
        b.frame(x, z, -a, () => {
          b.quad([-2.7, 6, -3.7], [0, 8.2, -3.7], [0, 8.2, 3.7], [-2.7, 6, 3.7], C.roof);
          b.quad([2.7, 6, 3.7], [0, 8.2, 3.7], [0, 8.2, -3.7], [2.7, 6, -3.7], C.roof, 0.85);
        });
      });
      b.box(Math.cos(a) * 8.5, Math.sin(a) * 8.5, 2.5, 1.4, -3, 2.8, C.stone, -a);
    }
    for (const z of [-5, 0, 5]) b.house(-22, z, 9, 3.6, 4, 0, C.plaster, C.roof2);
  },

  colosseum(b, o, k = 1) {
    const rx = 13 * k, rz = 10 * k, n = 20;
    for (let tier = 0; tier < 2; tier++) {
      for (let i = 0; i < n; i++) {
        if (o.ruined && tier === 1 && b.rand() < 0.35) continue;
        const a = (i / n) * Math.PI * 2, c = ((i + 1) / n) * Math.PI * 2;
        const ax = Math.cos(a) * rx, az = Math.sin(a) * rz, bx = Math.cos(c) * rx, bz = Math.sin(c) * rz;
        const len = Math.hypot(bx - ax, bz - az);
        const rot = -Math.atan2(bz - az, bx - ax);
        const y0 = tier ? 4 * k : -3, y1 = tier ? 7.5 * k : 4 * k;
        b.box((ax + bx) / 2, (az + bz) / 2, len * (tier ? 0.75 : 1.02), (2.4 - tier * 0.6) * k, y0, y1, C.sand, rot, C.stone);
      }
    }
    b.prism(0, 0, rx - 1.5 * k, -3, 2.2 * k, C.stone, 16, C.stoneDark, rz - 1.5 * k); // seating
    b.prism(0, 0, rx - 3.2 * k, -3, 2.3 * k, C.sand, 16, 0xd8bb88, rz - 3.2 * k);     // arena floor
  },

  /** An open, low, sunlit city: flat roofs, colosseums and a tall spire (Herakos). */
  metropolis(b, o) {
    for (let i = 0; i < 34; i++) {
      const a = b.rand() * Math.PI * 2, r = 6 + Math.sqrt(b.rand()) * 15;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!b.dry(x, z) || Math.hypot(x - 14, z + 9) < 8 || Math.hypot(x + 12, z - 11) < 8) continue;
      const w = 2.5 + b.rand() * 3, d = 2.5 + b.rand() * 2, h = 1.6 + b.rand() * 2;
      b.box(x, z, w, d, -3, h, b.rand() < 0.7 ? C.marble : C.sand, a, b.rand() < 0.4 ? C.roof : C.stone);
    }
    for (const [x, z] of [[14, -9], [-12, 11]]) {
      if (b.dry(x, z)) b.part(x, z, () => b.frame(x, z, 0.4, () => MODELS.colosseum(b, o, 0.45)));
    }
    b.prism(0, 0, 4, -3, 2, C.marble, 10, C.stone);
    b.prism(0, 0, 1.6, 2, 15, 0x9fc3cf, 6);
    b.cone(0, 0, 1.6, 15, 4, C.gold, 6);
    b.prism(3.2, 1.5, 0.8, 2, 9, 0x9fc3cf, 6);
    b.cone(3.2, 1.5, 0.8, 9, 2, C.gold, 6);
  },

  shrine(b) {
    b.box(0, 0, 11, 9, -3, 0.8, C.stone);
    b.box(0, 0, 8.5, 6.5, 0.8, 1.6, C.marble);
    for (const x of [-3.4, -1.15, 1.15, 3.4]) for (const z of [-2.5, 2.5]) b.prism(x, z, 0.45, 1.6, 6, C.marble, 6);
    b.box(0, 0, 8.5, 6.5, 6, 6.8, C.marble);
    b.cone(0, 0, 5.6, 6.8, 2.6, C.roof2, 4, Math.PI / 4);
    // The sword on its pedestal.
    b.box(0, 0, 1.4, 1.4, 1.6, 2.8, C.stoneDark);
    b.box(0, 0, 0.25, 0.6, 2.8, 6.2, C.steel);
    b.box(0, 0, 0.3, 2.2, 4.6, 4.9, C.gold);
    b.box(0, 0, 0.3, 0.3, 4.9, 5.7, C.wood);
  },

  ruins(b) {
    for (let i = 0; i < 9; i++) {
      const a = b.rand() * Math.PI * 2, r = 2 + b.rand() * 9;
      const h = 1 + b.rand() * 5;
      b.box(Math.cos(a) * r, Math.sin(a) * r, 1 + b.rand() * 5, 1.2, -3, h, i % 3 ? C.stoneDark : C.stone, a);
    }
    for (let i = 0; i < 5; i++) {
      const a = b.rand() * Math.PI * 2, r = b.rand() * 7;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (i % 2) b.prism(x, z, 0.6, -3, 2 + b.rand() * 4, C.marble, 6);
      else b.box(x, z, 4, 1.1, 0, 1.1, C.marble, a);            // fallen column
    }
    // A dark way down.
    b.box(0, 0, 4, 4, -3, 0.4, C.stoneDark, 0.3, 0x2b2620);
  },

  /** A shaft into the dark: a broken rim, cracks and charred stumps around it. */
  pit(b) {
    b.prism(0, 0, 8.5, -6, 0.35, 0x14110e, 14, 0x0b0908);           // the void
    for (let i = 0; i < 6; i++) {                                      // so a slope cannot swallow it
      const a = (i / 6) * Math.PI * 2;
      b.prism(Math.cos(a) * 4.6, Math.sin(a) * 4.6, 4.4, -6, 0.35, 0x14110e, 10, 0x0b0908);
    }
    for (let i = 0; i < 18; i++) {                                     // broken rim
      const a = (i / 18) * Math.PI * 2 + b.rand() * 0.2, r = 9 + b.rand() * 1.4;
      b.box(Math.cos(a) * r, Math.sin(a) * r, 2 + b.rand() * 2.2, 1.6, -3, 0.4 + b.rand() * 1.1, C.rubble, -a, C.char);
    }
    for (let i = 0; i < 9; i++) {                                      // cracks running out
      const a = b.rand() * Math.PI * 2, len = 5 + b.rand() * 9, r = 10 + len / 2;
      b.box(Math.cos(a) * r, Math.sin(a) * r, len, 0.45, -1, 0.06, 0x1d1915, -a);
    }
    for (let i = 0; i < 14; i++) {                                     // dead, unburnt trunks
      const a = b.rand() * Math.PI * 2, r = 13 + b.rand() * 7;
      b.box(Math.cos(a) * r, Math.sin(a) * r, 0.5, 0.5, -2, 1.5 + b.rand() * 4.5, 0x3a3128, a);
    }
  },

  library(b) {
    b.box(0, 0, 20, 13, -3, 1, C.stone);
    b.box(0, -1, 16, 9, 1, 7, C.marble, 0, C.stone);
    for (let i = 0; i < 8; i++) b.prism(-7 + i * 2, 4.7, 0.5, 1, 7, C.marble, 6);
    b.box(0, 3.8, 17, 3, 7, 7.8, C.marble);
    b.prism(0, -1, 4.4, 7, 9, C.marble, 12);
    b.dome(0, -1, 4.4, 9, 0x6f8f8a, 12, 3);
  },

  tower(b) {
    b.box(0, 0, 4, 4, -3, 1, C.stone);
    b.box(0, 0, 1.8, 1.8, 1, 10, C.marble);
    b.cone(0, 0, 1.3, 10, 2.2, C.gold, 4, Math.PI / 4);
  },
};

/** Model heights, used to lift a place's pin above its model. */
const TOPS = {
  metropolis: 19, pit: 4, village: 5, town: 10, city: 12, capital: 20, port: 10, castle: 14,
  compound: 6, academy: 12, colosseum: 8, shrine: 9.5, ruins: 6, library: 13, tower: 12.5,
};

export function modelKind(loc) {
  const kind = loc.model || BY_TYPE[loc.type];
  return MODELS[kind] ? kind : null;
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 2147483646 + 1;
}

export class Landmarks {
  constructor({ store, mapId, data, forest }) {
    this.store = store;
    this.forest = forest;
    this.mapId = mapId;
    this.data = data;
    this.group = new THREE.Group();
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.items = new Map();   // id → { mesh, key, top, x, z }
    this.lifts = new Map();   // "x,z" → model height
    this.rise = 0; this.grow = 0;
    this.sync();
  }

  /** Rebuild the models whose location changed; drop removed ones. */
  sync() {
    const seen = new Set();
    for (const loc of this.store.onMap(this.mapId)) {
      if (!Array.isArray(loc.at)) continue;
      const kind = modelKind(loc);
      if (!kind) continue;
      seen.add(loc.id);
      const scale = Number(loc.modelScale) || 1;
      const key = [kind, loc.at[0], loc.at[1], !!loc.ruined, loc.facing || 0, scale].join('|');
      const old = this.items.get(loc.id);
      if (old && old.key === key) continue;
      if (old) { this.group.remove(old.mesh); old.mesh.geometry.dispose(); }
      const [ax, az] = loc.at;
      const H = (x, z) => this.data.heightAt(x, z);
      const facing = loc.facing != null ? (loc.facing * Math.PI) / 180
        : kind === 'port' ? this.towardsWater(ax, az, RADIUS.port) : 0;
      const base = Math.max(0, H(ax, az));
      const cf = Math.cos(facing), sf = Math.sin(facing);
      const b = new Builder(hash(loc.id));
      const world = (lx, lz) => [ax + (lx * cf + lz * sf) * scale, az + (-lx * sf + lz * cf) * scale];
      b.wet = (lx, lz) => H(...world(lx, lz)) < 0.4;
      b.ground = (lx, lz) => {
        const h = H(...world(lx, lz));
        // Over water a piece floats on the surface; on land it follows the
        // ground, within reason.
        return h < 0.4 ? -base / scale : clamp((h - base) / scale, -5, 10);
      };
      const shore = kind === 'port' ? this.shoreAlong(ax, az, facing, 60) : null;
      MODELS[kind](b, { ruined: !!loc.ruined, shore: shore == null ? null : shore / scale });
      const mesh = new THREE.Mesh(b.geometry(), this.material);
      mesh.rotation.y = facing;
      mesh.userData.scale = scale;
      mesh.userData.id = loc.id;
      const [x, z] = loc.at;
      this.items.set(loc.id, { mesh, key, top: TOPS[kind] * scale * (loc.ruined ? 0.7 : 1), x, z, r: RADIUS[kind] * scale });
      this.group.add(mesh);
    }
    for (const [id, item] of this.items) {
      if (seen.has(id)) continue;
      this.group.remove(item.mesh); item.mesh.geometry.dispose();
      this.items.delete(id);
    }
    this.forest?.clear([...this.items.values()].map(({ x, z, r }) => ({ x, z, r: r + 2 })));
    this.lifts.clear();
    for (const item of this.items.values()) this.lifts.set(`${item.x},${item.z}`, item.top);
    this.place();
  }

  /** The direction (as a turn about y) from (x, z) towards the lowest ground: a port faces its water. */
  towardsWater(x, z, r) {
    let best = 0, low = Infinity;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      let h = 0;
      for (const k of [0.6, 1, 1.4]) h += this.data.heightAt(x + Math.cos(a) * r * k, z + Math.sin(a) * r * k);
      if (h < low) { low = h; best = a; }
    }
    // Local +x turned by θ points along (cos θ, -sin θ).
    return -best;
  }

  /** Distance from (x, z) to water heading along the turn θ, or null within max. */
  shoreAlong(x, z, θ, max) {
    const dx = Math.cos(θ), dz = -Math.sin(θ);
    for (let d = 2; d <= max; d += 1) if (this.data.heightAt(x + dx * d, z + dz * d) < 0.4) return d;
    return null;
  }

  /** How far above the ground a pin at (x, z) should float, right now. */
  liftAt(x, z) {
    const t = this.lifts.get(`${x},${z}`);
    return t ? t * this.grow : 0;
  }

  /** Follow the land as it rises, and grow the models in. */
  update(rise, grow) {
    if (rise === this.rise && grow === this.grow) return;
    this.rise = rise; this.grow = grow;
    this.place();
  }

  place() {
    const g = this.grow;
    this.group.visible = g > 0.001;
    for (const { mesh, x, z } of this.items.values()) {
      const h = Math.max(0, this.data.heightAt(x, z));
      const s = mesh.userData.scale * g;
      mesh.position.set(x, h * this.rise, z);
      mesh.scale.set(s, s, s);
    }
  }
}

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
