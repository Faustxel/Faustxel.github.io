/**
 * The relief model: chunked terrain with level of detail, the water surface,
 * and the sides of the "miniature" so the world reads as a sculpted object.
 *
 * Terrain geometry is a handful of flat grids shared by every chunk; heights
 * come from a texture in the vertex shader. Each chunk picks a grid density
 * from its distance to the camera every frame (LOD), and three.js culls
 * chunks outside the view (frustum culling via per-chunk bounds).
 */

import * as THREE from '../vendor/three.js';
import {
  terrainVertex, terrainFragment, waterVertex, waterFragment,
  wallVertex, wallFragment, shadowVertex, shadowFragment,
} from './shaders.js';

const CHUNKS_X = 8;
const LEVELS = [128, 64, 32, 16];      // grid segments per chunk, finest first
const LEVEL_DIST = [300, 700, 1500];   // switch distances (world units)

export class Relief {
  constructor({ data, paintImage, borders, highlight }) {
    this.data = data;
    const { mapW, mapH } = data;
    this.group = new THREE.Group();

    /* ---------- textures ---------- */
    const half = new Uint16Array(data.height.length);
    for (let i = 0; i < half.length; i++) half[i] = THREE.DataUtils.toHalfFloat(data.height[i]);
    const heightTex = dataTexture(half, data.W, data.H, THREE.RedFormat, THREE.HalfFloatType);
    const albedoTex = dataTexture(data.albedo, data.W, data.H, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    const normalTex = dataTexture(data.normal, data.W, data.H, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    const biomeTex = dataTexture(data.biome, data.W, data.H, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    const paintTex = new THREE.Texture(paintImage);
    paintTex.flipY = false;
    paintTex.colorSpace = THREE.NoColorSpace;
    paintTex.anisotropy = 8;
    paintTex.generateMipmaps = true;
    paintTex.minFilter = THREE.LinearMipmapLinearFilter;
    paintTex.needsUpdate = true;
    this.textures = [heightTex, albedoTex, normalTex, biomeTex, paintTex];

    const sun = new THREE.Vector3(-0.62, 0.5, -0.6).normalize();
    this.sun = sun;
    const mapSize = new THREE.Vector2(mapW, mapH);

    /* ---------- shared uniforms ---------- */
    this.uniforms = {
      uHeight: { value: heightTex },
      uPaint: { value: paintTex },
      uAlbedo: { value: albedoTex },
      uNormal: { value: normalTex },
      uBiome: { value: biomeTex },
      uBorders: { value: borders },
      uHighlight: { value: highlight },
      uMapSize: { value: mapSize },
      uRise: { value: 0 },
      uStyle: { value: 0 },
      uOverlay: { value: 0 },
      uTime: { value: 0 },
      uSun: { value: sun },
      uSea: { value: rawColor(0x51686f) },
      uFogColor: { value: rawColor(0x56707a) },
      uFogNear: { value: 2000 },
      uFogFar: { value: 6000 },
      uSnowLine: { value: Math.max(55, data.maxH * 0.55) },
      uBase: { value: 26 },
      uHoverA: { value: 0 }, uPrevA: { value: 0 }, uSelA: { value: 0 },
      uHoverCol: { value: rawColor(0x8c2f1e) },
      uPrevCol: { value: rawColor(0x8c2f1e) },
      uSelCol: { value: rawColor(0x8c2f1e) },
    };
    const u = this.uniforms;

    /* ---------- terrain chunks ---------- */
    const chunkW = mapW / CHUNKS_X;
    const chunksZ = Math.max(1, Math.round(mapH / chunkW));
    const chunkH = mapH / chunksZ;
    this.levels = LEVELS.map((n) => chunkGeometry(chunkW, chunkH, n, data.maxH));
    this.terrainMaterial = new THREE.ShaderMaterial({
      uniforms: pick(u, ['uHeight', 'uPaint', 'uAlbedo', 'uNormal', 'uBiome', 'uBorders', 'uHighlight', 'uMapSize',
        'uRise', 'uStyle', 'uOverlay', 'uSun', 'uSea', 'uFogColor', 'uFogNear', 'uFogFar', 'uSnowLine',
        'uHoverA', 'uPrevA', 'uSelA', 'uHoverCol', 'uPrevCol', 'uSelCol']),
      vertexShader: terrainVertex,
      fragmentShader: terrainFragment,
      extensions: { derivatives: true },
    });
    this.chunks = [];
    for (let cz = 0; cz < chunksZ; cz++) {
      for (let cx = 0; cx < CHUNKS_X; cx++) {
        const mesh = new THREE.Mesh(this.levels[LEVELS.length - 1], this.terrainMaterial);
        mesh.position.set(cx * chunkW, 0, cz * chunkH);
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        mesh.userData.centre = new THREE.Vector3((cx + 0.5) * chunkW, 0, (cz + 0.5) * chunkH);
        mesh.userData.half = [chunkW / 2, chunkH / 2];
        mesh.userData.level = LEVELS.length - 1;
        this.chunks.push(mesh);
        this.group.add(mesh);
      }
    }

    /* ---------- water ---------- */
    const waterGeo = new THREE.PlaneGeometry(mapW, mapH, 1, 1);
    waterGeo.rotateX(-Math.PI / 2);
    waterGeo.translate(mapW / 2, 0, mapH / 2);
    this.water = new THREE.Mesh(waterGeo, new THREE.ShaderMaterial({
      uniforms: pick(u, ['uHeight', 'uPaint', 'uMapSize', 'uRise', 'uStyle', 'uTime', 'uSun', 'uFogColor', 'uFogNear', 'uFogFar',
        'uBorders', 'uHighlight', 'uOverlay', 'uHoverA', 'uPrevA', 'uSelA', 'uHoverCol', 'uPrevCol', 'uSelCol']),
      vertexShader: waterVertex,
      fragmentShader: waterFragment,
      transparent: true,
      depthWrite: false,
      extensions: { derivatives: true },
    }));
    this.water.renderOrder = 2;
    this.group.add(this.water);

    /* ---------- the sides of the model ---------- */
    const wallMat = new THREE.ShaderMaterial({
      uniforms: pick(u, ['uHeight', 'uMapSize', 'uRise', 'uBase', 'uSun']),
      vertexShader: wallVertex,
      fragmentShader: wallFragment,
      side: THREE.DoubleSide,
    });
    const walls = [
      [mapW, [mapW / 2, 0], 0],             // north side, facing -z
      [mapW, [mapW / 2, mapH], Math.PI],     // south side
      [mapH, [0, mapH / 2], Math.PI / 2],    // west side
      [mapH, [mapW, mapH / 2], -Math.PI / 2],// east side
    ];
    for (const [len, [x, z], rot] of walls) {
      const g = wallGeometry(len, 256);
      const m = new THREE.Mesh(g, wallMat);
      m.position.set(x, 0, z);
      m.rotation.y = rot;
      m.frustumCulled = false;
      this.group.add(m);
    }

    /* ---------- a soft shadow beneath the model ---------- */
    const shadowGeo = new THREE.PlaneGeometry(mapW * 1.5, mapH * 1.6);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadow = new THREE.Mesh(shadowGeo, new THREE.ShaderMaterial({
      uniforms: pick(u, ['uStyle']),
      vertexShader: shadowVertex,
      fragmentShader: shadowFragment,
      transparent: true,
      depthWrite: false,
    }));
    this.shadow.position.set(mapW / 2, -120, mapH / 2);
    this.shadow.renderOrder = -1;
    this.group.add(this.shadow);
  }

  /** Pick a grid density for every chunk from its distance to the camera. */
  updateLOD(camera, quality = 1) {
    const p = camera.position;
    for (const c of this.chunks) {
      const { centre, half } = c.userData;
      const dx = Math.max(0, Math.abs(p.x - centre.x) - half[0]);
      const dz = Math.max(0, Math.abs(p.z - centre.z) - half[1]);
      const dy = Math.max(0, p.y - this.data.maxH * this.uniforms.uRise.value);
      const d = Math.hypot(dx, dy, dz) / quality;
      let level = LEVEL_DIST.findIndex((limit) => d < limit);
      if (level < 0) level = LEVELS.length - 1;
      if (level !== c.userData.level) {
        c.geometry = this.levels[level];
        c.userData.level = level;
      }
    }
    this.shadow.position.y = -this.uniforms.uBase.value - 2;
  }

  dispose() {
    this.group.traverse((o) => { if (o.material) o.material.dispose(); });
    for (const g of this.levels) g.dispose();
    for (const t of this.textures) t.dispose();
  }
}

/* ---------- geometry ---------- */

/**
 * A flat grid with a skirt around its rim. The skirt drops below the surface
 * so neighbouring chunks of different density never show cracks.
 */
function chunkGeometry(w, h, n, maxH) {
  const verts = [];
  const skirt = [];
  const index = [];
  const id = (i, j) => j * (n + 1) + i;
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      verts.push((i / n) * w, 0, (j / n) * h);
      skirt.push(0);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = id(i, j), b = id(i + 1, j), c = id(i, j + 1), d = id(i + 1, j + 1);
      index.push(a, c, b, b, c, d);
    }
  }
  // Rim, walked around the edge; each rim vertex gets a dropped twin.
  const rim = [];
  for (let i = 0; i <= n; i++) rim.push(id(i, 0));
  for (let j = 1; j <= n; j++) rim.push(id(n, j));
  for (let i = n - 1; i >= 0; i--) rim.push(id(i, n));
  for (let j = n - 1; j >= 1; j--) rim.push(id(0, j));
  const base = verts.length / 3;
  for (const v of rim) {
    verts.push(verts[v * 3], 0, verts[v * 3 + 2]);
    skirt.push(1);
  }
  for (let k = 0; k < rim.length; k++) {
    const a = rim[k], b = rim[(k + 1) % rim.length];
    const a2 = base + k, b2 = base + ((k + 1) % rim.length);
    index.push(a, b, a2, b, b2, a2, a, a2, b, b, a2, b2); // both windings
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('aSkirt', new THREE.Float32BufferAttribute(skirt, 1));
  g.setIndex(index);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(0, -80, 0), new THREE.Vector3(w, maxH + 10, h));
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
  return g;
}

/** One side of the model: a strip whose top follows the terrain edge. */
function wallGeometry(len, n) {
  const verts = [], top = [], normals = [], index = [];
  for (let i = 0; i <= n; i++) {
    const x = -len / 2 + (i / n) * len;
    verts.push(x, 0, 0, x, -1, 0);
    top.push(1, 0);
    normals.push(0, 0, -1, 0, 0, -1);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    index.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('aTop', new THREE.Float32BufferAttribute(top, 1));
  g.setIndex(index);
  return g;
}

function dataTexture(arr, w, h, format, type, mip = false) {
  const t = new THREE.DataTexture(arr, w, h, format, type);
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = mip;
  t.needsUpdate = true;
  return t;
}

/**
 * The shaders work directly in the map's sRGB values (so the flat model
 * matches the 2D page pixel for pixel); colours are stored unconverted.
 */
export function rawColor(hex) {
  return new THREE.Color().setRGB(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) out[k] = obj[k];
  return out;
}
