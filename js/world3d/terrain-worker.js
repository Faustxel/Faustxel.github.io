/**
 * Terrain generator (Web Worker).
 *
 * Reads the illustrated map's pixels and turns them into a relief model of the
 * same geography. The painted map is the only source: nothing is placed by
 * hand, so redrawing the map image redraws the 3D world.
 *
 *   water / land      blue-ish pixels are water; saturated pixels are land;
 *                     pale, unsaturated ink (the compass rose, label halos)
 *                     takes the side of whatever surrounds it
 *   mountains         the painted mountain symbols, blurred together into
 *                     ranges and given ridged relief
 *   desert            the tan, less green ground
 *   rivers & lakes    are water; land is lowered towards them, carving valleys
 *   forests           the greener lowlands and river banks, plus any place of
 *                     type "forest" that has an outline in the location data
 *
 * Output (all transferable):
 *   height  Float32  world units (map pixels), sea level = 0
 *   albedo  RGBA8    the map's own ground colour with the symbols painted out
 *   normal  RGBA8    rgb = surface normal, a = baked sun shadow × occlusion
 *   biome   RGBA8    r = desert, g = mountain, b = forest, a = land
 *   trees   Float32  [x, y, z, scale, rotation, kind, shade] per tree
 */

self.onmessage = (e) => {
  const t0 = performance.now();
  const out = generate(e.data);
  out.ms = Math.round(performance.now() - t0);
  self.postMessage(out, [out.height.buffer, out.albedo.buffer, out.normal.buffer, out.biome.buffer, out.trees.buffer]);
};

function generate({ pixels, W, H, mapW, mapH, forests = [], seed = 1 }) {
  const N = W * H;
  const cs = mapW / W; // map pixels per cell
  const noise = makeNoise(seed);

  /* ---------- 1. water and land ---------- */
  const water0 = new Float32Array(N);
  const land0 = new Float32Array(N);
  const red = new Float32Array(N);
  const lum = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = pixels[i * 4], g = pixels[i * 4 + 1], b = pixels[i * 4 + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    red[i] = r - g;
    lum[i] = (r + g + b) / 3;
    if (b - r > 5) water0[i] = 1;
    else if (sat > 20) land0[i] = 1;
  }
  const wB = blur(water0, W, H, 6, 2);
  const lB = blur(land0, W, H, 6, 2);
  let land = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const ambiguous = !water0[i] && !land0[i];
    land[i] = land0[i] || (ambiguous && lB[i] >= wB[i]) ? 1 : 0;
  }
  // Drop specks and fill pinholes.
  const lS = blur(land, W, H, 1, 2);
  for (let i = 0; i < N; i++) land[i] = lS[i] > 0.45 ? 1 : 0;

  /* ---------- 2. mountain symbols ---------- */
  const icon = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (land[i] && (red[i] > 38 || lum[i] > 190 || lum[i] < 70)) icon[i] = 1;
  }

  /* ---------- 3. ground colour without the symbols ---------- */
  const cr = new Float32Array(N), cg = new Float32Array(N), cb = new Float32Array(N), cw = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const w = land[i] && !icon[i] ? 1 : 0;
    cw[i] = w;
    cr[i] = pixels[i * 4] * w; cg[i] = pixels[i * 4 + 1] * w; cb[i] = pixels[i * 4 + 2] * w;
  }
  const br = blur(cr, W, H, 5, 3), bg = blur(cg, W, H, 5, 3), bb = blur(cb, W, H, 5, 3), bw = blur(cw, W, H, 5, 3);
  const albedo = new Uint8ClampedArray(N * 4);
  const greenness = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let r, g, b;
    if (cw[i]) {
      r = pixels[i * 4]; g = pixels[i * 4 + 1]; b = pixels[i * 4 + 2];
    } else if (bw[i] > 1e-3) {
      r = br[i] / bw[i]; g = bg[i] / bw[i]; b = bb[i] / bw[i];
    } else {
      r = 150; g = 140; b = 80;
    }
    albedo[i * 4] = r; albedo[i * 4 + 1] = g; albedo[i * 4 + 2] = b; albedo[i * 4 + 3] = 255;
    greenness[i] = bw[i] > 1e-3 ? (bg[i] - bb[i]) / bw[i] : 0;
  }

  /* ---------- 4. distances to the shore ---------- */
  const isWater = new Uint8Array(N), isLand = new Uint8Array(N);
  for (let i = 0; i < N; i++) { if (land[i]) isLand[i] = 1; else isWater[i] = 1; }
  const dWater = edt(isWater, W, H); // for land: cells to nearest water
  const dLand = edt(isLand, W, H);   // for water: cells to nearest land

  /* ---------- 5. mountain ranges ---------- */
  // A wide blur joins a chain of painted peaks into one continuous range.
  const peaks = blur(icon, W, H, 3, 3);
  const range = blur(icon, W, H, 14, 3);
  const rMax = percentile(range, land, 0.995) || 1;
  const pMax = percentile(peaks, land, 0.99) || 1;

  /* ---------- 6. desert ---------- */
  const dz = new Float32Array(N);
  for (let i = 0; i < N; i++) dz[i] = land[i] ? smooth(56, 42, greenness[i]) : 0;
  const desert = blur(dz, W, H, 6, 2);

  /* ---------- 7–9. elevation ---------- */
  const height = new Float32Array(N);
  const mountain = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const px = x * cs, py = y * cs; // map-pixel coordinates for noise
      if (land[i]) {
        const d = dWater[i];
        const coast = smooth(0, 14, d);
        const inland = smooth(6, 140, d);
        const rolling = noise.fbm(px / 180, py / 180, 4);
        const hills = noise.fbm(px / 44, py / 44, 4);
        const des = desert[i];

        let h = 1.2 + 7 * coast + 16 * inland;
        h += (6 + 8 * inland) * (0.5 + 0.5 * rolling) * coast;
        h += 3.5 * hills * coast * (1 - des * 0.6);
        // Dry ground stands as a low plateau with wind-cut dunes.
        const plateau = smooth(0.35, 0.7, des);
        h += 9 * plateau * coast;
        h += des * 1.3 * Math.abs(Math.sin(px * 0.18 + hills * 5)) * coast;

        // Sparse chains saturate early so they read as ranges, not cones.
        const R = clamp(range[i] / (rMax * 0.45), 0, 1);
        const M = smooth(0.05, 0.6, R);
        const P = clamp(peaks[i] / pMax, 0, 1);
        mountain[i] = M;
        if (M > 0 || P > 0) {
          const ridge = noise.ridged(px / 70, py / 70, 5);
          const ridge2 = noise.ridged(px / 26 + 9.1, py / 26 + 3.7, 3);
          let m = Math.pow(M, 1.2) * (26 + 62 * ridge) + Math.pow(P, 1.4) * (22 + 26 * ridge2);
          m *= smooth(0, 5, d);
          h += m;
        }
        height[i] = h;
      } else {
        const d = dLand[i];
        let h = -(0.8 + 3.5 * smooth(0, 5, d) + 34 * smooth(5, 80, d));
        h += noise.fbm(px / 80, py / 80, 3) * 2 * smooth(5, 40, d);
        height[i] = h;
      }
    }
  }
  const hs = blur(height, W, H, 1, 1);
  height.set(hs);

  /* ---------- 10. forests ---------- */
  const fRaw = new Float32Array(N);
  const gSoft = blur(greenness, W, H, 10, 2);
  // Rivers and small lakes have little water around them; the open sea a lot.
  const waterFrac = blur(isWater, W, H, 14, 2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!land[i]) continue;
      const px = x * cs, py = y * cs;
      const patch = noise.fbm(px / 130, py / 130, 3) * 0.5 + 0.5;
      const edge = noise.fbm(px / 30 + 5.3, py / 30 + 1.1, 2) * 0.06;
      const gN = clamp((gSoft[i] - 50) / 30, 0, 1);
      let f = smooth(0.5, 0.6, 0.6 * patch + 0.4 * gN + edge);
      const riparian = smooth(14, 4, dWater[i]) * smooth(0.4, 0.25, waterFrac[i]) * 0.75;
      f = Math.max(f, riparian);
      f *= 1 - smooth(0.2, 0.5, desert[i]);
      f *= 1 - smooth(0.15, 0.45, mountain[i]);
      f *= smooth(1.5, 4, dWater[i]);
      fRaw[i] = f;
    }
  }
  // Forests named in the location data are always wooded.
  for (const poly of forests) {
    if (!Array.isArray(poly) || poly.length < 3) continue;
    const xs = poly.map((p) => p[0] / cs), ys = poly.map((p) => p[1] / cs);
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * W + x;
        if (land[i] && inPoly((x + 0.5) * cs, (y + 0.5) * cs, poly)) fRaw[i] = Math.max(fRaw[i], 1);
      }
    }
  }
  const forest = blur(fRaw, W, H, 2, 2);

  /* ---------- 11. normals ---------- */
  const normal = new Uint8ClampedArray(N * 4);
  const ny = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const hx = (height[y * W + Math.min(W - 1, x + 1)] - height[y * W + Math.max(0, x - 1)]) / (2 * cs);
      const hz = (height[Math.min(H - 1, y + 1) * W + x] - height[Math.max(0, y - 1) * W + x]) / (2 * cs);
      const len = Math.hypot(hx, 1, hz);
      normal[i * 4] = (-hx / len * 0.5 + 0.5) * 255;
      normal[i * 4 + 1] = (1 / len * 0.5 + 0.5) * 255;
      normal[i * 4 + 2] = (-hz / len * 0.5 + 0.5) * 255;
      ny[i] = 1 / len;
    }
  }

  /* ---------- 12. baked sun shadow and occlusion ---------- */
  // Sun from the north-west, as hill-shading on old maps.
  const sun = norm3(-0.62, 0.5, -0.6);
  const horiz = Math.hypot(sun[0], sun[2]);
  const dx = sun[0] / horiz, dzs = sun[2] / horiz, tanE = sun[1] / horiz;
  let maxH = 0;
  for (let i = 0; i < N; i++) if (height[i] > maxH) maxH = height[i];
  const hBlur = blur(height, W, H, 6, 2);
  const light = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const h0 = height[i];
      let s = 1;
      if (h0 > -3) {
        let t = 1.5, step = 1;
        while (t < 260) {
          const sx = Math.round(x + dx * t), sy = Math.round(y + dzs * t);
          if (sx < 0 || sy < 0 || sx >= W || sy >= H) break;
          const need = h0 + t * cs * tanE;
          if (need > maxH) break;
          const margin = 1 + t * cs * 0.025;
          s = Math.min(s, smooth(-margin, margin, need - height[sy * W + sx]));
          if (s <= 0) break;
          t += step;
          if (t > 24) step *= 1.06;
        }
      }
      const ao = clamp(1 + (h0 - hBlur[i]) * 0.035, 0.6, 1);
      light[i] = clamp((0.3 + 0.7 * s) * ao, 0, 1);
      normal[i * 4 + 3] = light[i] * 255;
    }
  }

  /* ---------- biome texture ---------- */
  const biome = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    biome[i * 4] = desert[i] * 255;
    biome[i * 4 + 1] = mountain[i] * 255;
    biome[i * 4 + 2] = forest[i] * 255;
    biome[i * 4 + 3] = land[i] * 255;
  }

  /* ---------- 13. trees ---------- */
  const rand = mulberry(seed * 7919 + 17);
  const CX = 4, CZ = 3;
  const cells = Array.from({ length: CX * CZ }, () => []);
  const step = 1.5;
  for (let gy = 0; gy < H - 1; gy += step) {
    for (let gx = 0; gx < W - 1; gx += step) {
      const fx = gx + rand() * step, fy = gy + rand() * step;
      const i = Math.floor(fy) * W + Math.floor(fx);
      const f = forest[i];
      if (f < 0.05 || rand() > f * 0.85) continue;
      const h = sample(height, W, H, fx, fy);
      if (h < 1.2 || ny[i] < 0.8) continue;
      const conifer = rand() < 0.3 + 0.5 * smooth(15, 45, h) ? 1 : 0;
      const wx = fx * cs, wz = fy * cs;
      const cell = Math.min(CZ - 1, Math.floor((wz / mapH) * CZ)) * CX + Math.min(CX - 1, Math.floor((wx / mapW) * CX));
      cells[cell].push([wx, h, wz, (0.75 + 0.55 * rand()) * (0.85 + 0.3 * f), rand() * Math.PI * 2, conifer, light[i]]);
    }
  }
  const counts = [];
  const flat = [];
  for (const list of cells) {
    // Shuffle so that drawing the first n trees of a cell thins it evenly.
    for (let k = list.length - 1; k > 0; k--) {
      const j = Math.floor(rand() * (k + 1));
      [list[k], list[j]] = [list[j], list[k]];
    }
    counts.push(list.length);
    for (const t of list) flat.push(...t);
  }

  return {
    W, H, maxH,
    height,
    albedo: new Uint8Array(albedo.buffer),
    normal: new Uint8Array(normal.buffer),
    biome: new Uint8Array(biome.buffer),
    trees: new Float32Array(flat),
    treeCells: { cols: CX, rows: CZ, counts },
  };
}

/* ======================================================================== */

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function smooth(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
function norm3(x, y, z) { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; }

function sample(a, W, H, x, y) {
  const x0 = clamp(Math.floor(x), 0, W - 1), y0 = clamp(Math.floor(y), 0, H - 1);
  const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a0 = a[y0 * W + x0] * (1 - fx) + a[y0 * W + x1] * fx;
  const a1 = a[y1 * W + x0] * (1 - fx) + a[y1 * W + x1] * fx;
  return a0 * (1 - fy) + a1 * fy;
}

function percentile(arr, mask, p) {
  const vals = [];
  for (let i = 0; i < arr.length; i += 7) if (mask[i] && arr[i] > 0) vals.push(arr[i]);
  if (!vals.length) return 0;
  vals.sort((a, b) => a - b);
  return vals[Math.min(vals.length - 1, Math.floor(vals.length * p))];
}

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Separable box blur, repeated for a near-Gaussian. */
function blur(src, W, H, r, passes = 1) {
  let a = Float32Array.from(src);
  let b = new Float32Array(src.length);
  if (r < 1) return a;
  const n = 2 * r + 1;
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += a[row + clamp(k, 0, W - 1)];
      for (let x = 0; x < W; x++) {
        b[row + x] = acc / n;
        acc += a[row + Math.min(W - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += b[clamp(k, 0, H - 1) * W + x];
      for (let y = 0; y < H; y++) {
        a[y * W + x] = acc / n;
        acc += b[Math.min(H - 1, y + r + 1) * W + x] - b[Math.max(0, y - r) * W + x];
      }
    }
  }
  return a;
}

/** Exact Euclidean distance transform (Felzenszwalb & Huttenlocher). */
function edt(feature, W, H) {
  const INF = 1e20;
  const f = new Float64Array(Math.max(W, H));
  const d = new Float64Array(Math.max(W, H));
  const v = new Int32Array(Math.max(W, H));
  const z = new Float64Array(Math.max(W, H) + 1);
  const grid = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = feature[i] ? 0 : INF;

  const pass = (n) => {
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s;
      do {
        const p = v[k];
        s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p);
        if (s <= z[k]) k--; else break;
      } while (k >= 0);
      k++;
      v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const p = v[k];
      d[q] = (q - p) * (q - p) + f[p];
    }
  };
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = grid[y * W + x];
    pass(H);
    for (let y = 0; y < H; y++) grid[y * W + x] = d[y];
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = grid[y * W + x];
    pass(W);
    for (let x = 0; x < W; x++) grid[y * W + x] = d[x];
  }
  const out = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = Math.sqrt(Math.min(grid[i], 1e12));
  return out;
}

function mulberry(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded 2D simplex noise with fractal helpers. */
function makeNoise(seed) {
  const rand = mulberry(seed);
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256).map((_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const grad = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;

  function simplex(xin, yin) {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s), j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t), y0 = yin - (j - t);
    const i1 = x0 > y0 ? 1 : 0, j1 = x0 > y0 ? 0 : 1;
    const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
    const ii = i & 255, jj = j & 255;
    let n = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) { const g = grad[perm[ii + perm[jj]] & 7]; t0 *= t0; n += t0 * t0 * (g[0] * x0 + g[1] * y0); }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) { const g = grad[perm[ii + i1 + perm[jj + j1]] & 7]; t1 *= t1; n += t1 * t1 * (g[0] * x1 + g[1] * y1); }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) { const g = grad[perm[ii + 1 + perm[jj + 1]] & 7]; t2 *= t2; n += t2 * t2 * (g[0] * x2 + g[1] * y2); }
    return 70 * n; // ~[-1, 1]
  }
  return {
    simplex,
    fbm(x, y, oct) {
      let a = 0, amp = 0.5, f = 1, norm = 0;
      for (let o = 0; o < oct; o++) { a += amp * simplex(x * f, y * f); norm += amp; amp *= 0.5; f *= 2.03; }
      return a / norm;
    },
    /** Ridged multifractal in [0, 1]: sharp crests, soft valleys. */
    ridged(x, y, oct) {
      let a = 0, amp = 0.5, f = 1, norm = 0, prev = 1;
      for (let o = 0; o < oct; o++) {
        let n = 1 - Math.abs(simplex(x * f, y * f));
        n *= n;
        a += n * amp * prev;
        norm += amp;
        prev = n;
        amp *= 0.5; f *= 2.1;
      }
      return a / norm;
    },
  };
}
