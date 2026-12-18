/**
 * The 3D atlas: a sculpted miniature of the root map, built from the map image.
 *
 * It lives inside the same stage as the 2D map and shares everything around
 * it – the marker layer, the information folio, search, the trail and the
 * location data. Only the picture underneath changes.
 *
 * Entering: the camera is placed so the flat, painted model lines up pixel
 * for pixel with the 2D view, the canvas takes over, and then the land rises,
 * the paint becomes sculpted ground and the camera tilts. Leaving runs the
 * same in reverse and hands back an exactly matching 2D view.
 */

import * as THREE from '../vendor/three.js';
import { buildTerrainData } from './terrain-data.js';
import { Relief } from './relief.js';
import { FogSheet } from './fog-sheet.js';
import { Forest } from './forest.js';
import { Landmarks } from './landmarks.js';
import { TerritoryOverlay } from './territory-overlay.js';
import { CameraRig, FOV, PITCH_MIN } from './camera-rig.js';
import { territoriesOn } from '../territories.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const seg = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const lerp = (a, b, t) => a + (b - a) * t;

const ENTER_MS = 3600;
const EXIT_MS = 2700;
const TILT = 0.92;   // resting pitch after entering (≈ 53°)
const TURN = -0.2;   // a slight turn, so the world reads as an object

export function supports3D() {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch { return false; }
}

export class World3D {
  constructor({ store, stage, markersLayer, mapId, image, viewport2d, markers, fog = null }) {
    this.store = store;
    this.fog = fog;
    this.stage = stage;
    this.markersLayer = markersLayer;
    this.mapId = mapId;
    this.map = store.map(mapId);
    this.image = image;
    this.viewport2d = viewport2d;
    this.markers = markers;
    this.active = false;
    this.busy = false;
    this.ready = null;
    this.raf = 0;
    this.quality = 1;
    this.frameTimes = [];
    this.hoverId = null;
    this.selectedId = null;
    this.occlusion = new Map();
    this.frame = 0;
  }

  /* ---------- preparation (lazy, once) ---------- */

  prepare() {
    if (!this.ready) this.ready = this.build();
    return this.ready;
  }

  async build() {
    const forests = this.store.onMap(this.mapId)
      .filter((l) => l.type === 'forest' && Array.isArray(l.area) && l.area.length >= 3)
      .map((l) => l.area);
    if (!this.image.complete) await this.image.decode();
    const data = await buildTerrainData({ image: this.image, map: this.map, forests });
    this.data = data;

    // Backdrop and canvas sit beneath the shared marker layer.
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'relief-backdrop';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'relief';
    this.stage.insertBefore(this.backdrop, this.stage.firstChild);
    this.stage.insertBefore(this.canvas, this.markersLayer);

    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.pixelRatio = Math.min(this.maxPixelRatio, 1.75);
    renderer.setPixelRatio(this.pixelRatio);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 1, 10000);

    this.overlay = new TerritoryOverlay({
      store: this.store, mapId: this.mapId, map: this.map,
      territories: territoriesOn(this.store, this.mapId),
    });
    this.relief = new Relief({ data, paintImage: this.image, borders: this.overlay.borders, highlight: this.overlay.highlight });
    this.overlay.bind(this.relief.uniforms);
    this.forest = new Forest(data);
    this.landmarks = new Landmarks({ store: this.store, mapId: this.mapId, data, forest: this.forest });
    this.scene.add(this.relief.group, this.forest.group, this.landmarks.group);
    if (this.fog) {
      // The fog of war: the 2D fog canvas, draped over the model.
      this.fogSheet = new FogSheet({ canvas: this.fog.canvas, uniforms: this.relief.uniforms, mapW: data.mapW, mapH: data.mapH });
      this.fogSheet.refresh(this.fog.enabled);
      this.scene.add(this.fogSheet.mesh);
      this.fog.on(() => { this.fogSheet.refresh(this.fog.enabled); if (this.active) this.kick(); });
    }

    const sun = this.relief.sun;
    const light = new THREE.DirectionalLight(0xfff0dc, 2.4);
    light.position.copy(sun).multiplyScalar(1000);
    this.scene.add(light, new THREE.HemisphereLight(0xd6e4ec, 0x4b3d2a, 1.3));
    this.scene.fog = new THREE.Fog(0x56707a, 2000, 6000);

    this.rig = new CameraRig({
      camera: this.camera,
      dom: this.stage,
      heightAt: data.heightAt,
      rise: () => this.relief.uniforms.uRise.value,
      mapW: this.map.width,
      mapH: this.map.height,
    });
    this.rig.onInput = () => this.onUserMove?.();
    this.rig.onZoomInput = () => this.onZoomInput?.();

    // Scrolling while the land rises or folds is not lost: it is gathered up
    // and applied as soon as the new view takes over.
    this.queuedZoom = null;
    this.stage.addEventListener('wheel', (e) => {
      if (!this.busy) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= this.vh;
      const f = e.ctrlKey ? Math.exp(-dy * 0.01) : Math.exp(-clamp(dy, -120, 120) * 0.0022);
      const q = this.queuedZoom || { f: 1 };
      this.queuedZoom = { f: clamp(q.f * f, 0.4, 2.5), x: e.clientX, y: e.clientY };
    }, { passive: false, capture: true });

    this.store.on(() => {
      this.overlay.setTerritories(territoriesOn(this.store, this.mapId));
      this.landmarks.sync();
      if (this.active) this.kick();
    });
    // Resizing clears the canvas, so it waits for the start of the next frame,
    // which redraws it at once – no blank frame in between.
    window.addEventListener('resize', () => { this.needsResize = true; this.kick(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.active) this.kick(); });
    this.resize();
    // Compile shaders and upload textures now, not on the first visible frame.
    this.relief.uniforms.uStyle.value = 0;
    renderer.compile(this.scene, this.camera);
    return this;
  }

  resize() {
    if (!this.renderer) return;
    const r = this.stage.getBoundingClientRect();
    this.vw = r.width; this.vh = r.height;
    this.renderer.setSize(r.width, r.height, false);
    this.rig.resize(r.width, r.height);
    if (this.active) this.kick();
  }

  /* ---------- marker adapter: lets the 2D marker layer follow the 3D view ---------- */

  get adapter() {
    if (this._adapter) return this._adapter;
    const v = new THREE.Vector3();
    const self = this;
    this._adapter = {
      get vw() { return self.vw; },
      get vh() { return self.vh; },
      get zoom() { return self.rig.scaleForDist(self.rig.cur.dist) / self.viewport2d.fitScale; },
      worldToScreen(wx, wy) {
        const rise = self.relief.uniforms.uRise.value;
        const y = (Math.max(0, self.data.heightAt(wx, wy)) + 0.6) * rise + self.landmarks.liftAt(wx, wy);
        v.set(wx, y, wy).project(self.camera);
        if (v.z > 1 || v.z < -1) return [-1e5, -1e5];
        return [(v.x + 1) / 2 * self.vw, (1 - v.y) / 2 * self.vh];
      },
      occluded(wx, wy) { return self.occlusion.get(`${wx},${wy}`) === true; },
    };
    return this._adapter;
  }

  /** Is a ground point hidden behind terrain from the camera? (refreshed every few frames) */
  refreshOcclusion() {
    const rise = this.relief.uniforms.uRise.value;
    const cam = this.camera.position;
    this.occlusion.clear();
    if (rise < 0.3) return;
    for (const loc of this.store.onMap(this.mapId)) {
      if (!Array.isArray(loc.at)) continue;
      const [x, z] = loc.at;
      const y = Math.max(0, this.data.heightAt(x, z)) * rise + 1.5 + this.landmarks.liftAt(x, z);
      let hidden = false;
      for (let i = 1; i < 28; i++) {
        const t = i / 28;
        const px = lerp(x, cam.x, t), pz = lerp(z, cam.z, t), py = lerp(y, cam.y, t);
        if (px < 0 || pz < 0 || px > this.map.width || pz > this.map.height) break;
        if (this.data.heightAt(px, pz) * rise > py) { hidden = true; break; }
      }
      this.occlusion.set(`${x},${z}`, hidden);
    }
  }

  /* ---------- render loop ---------- */

  kick() {
    if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame((t) => this.tick(t));
    }
  }

  tick(now) {
    this.raf = 0;
    if (!this.active || document.hidden) return;
    const dt = Math.min(64, now - this.last) || 16;
    this.last = now;
    if (this.pendingPixelRatio) {
      this.pixelRatio = this.pendingPixelRatio;
      this.pendingPixelRatio = 0;
      this.renderer.setPixelRatio(this.pixelRatio);
      this.needsResize = true;
    }
    if (this.needsResize) { this.needsResize = false; this.resize(); }
    const u = this.relief.uniforms;
    this.anim?.(now);
    this.rig.update(dt);
    this.overlay.update(dt);
    u.uTime.value = now / 1000;

    const d = this.rig.cur.dist;
    u.uFogNear.value = d * 1.4;
    u.uFogFar.value = d * 4.5 + 900;
    this.scene.fog.near = u.uFogNear.value;
    this.scene.fog.far = u.uFogFar.value * 1.4;

    this.relief.updateLOD(this.camera, this.quality);
    this.forest.update(this.camera, this.quality);
    this.landmarks.update(u.uRise.value, this.forest.grow.value);
    this.renderer.render(this.scene, this.camera);

    if (this.frame++ % 6 === 0) this.refreshOcclusion();
    this.markers.update();
    this.onFrame?.();
    this.adapt(dt);
    this.kick(); // water moves, so the model keeps breathing while open
  }

  /** Lower the resolution when frames come slowly; raise it again when they don't. */
  adapt(gap) {
    if (this.anim) return; // judge steady state, not the transition
    const f = this.frameTimes;
    f.push(gap);
    if (f.length < 45) return;
    f.sort((a, b) => a - b);
    const median = f[f.length >> 1];
    f.length = 0;
    if (median > 24 && this.pixelRatio > 0.75) {
      this.setPixelRatio(this.pixelRatio - 0.25);
      this.quality = Math.max(0.6, this.quality - 0.15);
    } else if (median < 17.5 && this.pixelRatio < Math.min(this.maxPixelRatio, 1.75)) {
      this.setPixelRatio(this.pixelRatio + 0.25);
      this.quality = Math.min(1, this.quality + 0.15);
    }
  }

  /** Takes effect at the start of the next frame (see tick). */
  setPixelRatio(pr) {
    this.pendingPixelRatio = pr;
  }

  animate(ms, step) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      this.anim = (now) => {
        const t = clamp((now - t0) / ms, 0, 1);
        step(t);
        if (t >= 1) { this.anim = null; resolve(); }
      };
      this.kick();
    });
  }

  /* ---------- the metamorphosis ---------- */

  freeCentre(insets) {
    return [
      insets.left + (this.vw - insets.left - insets.right) / 2,
      insets.top + (this.vh - insets.top - insets.bottom) / 2,
    ];
  }

  /**
   * Raise the land. `ms` sets the length of the transition; `settle` scales
   * the final camera distance (below 1 ends a little closer, as when the
   * change was set off by zooming in).
   */
  async enter({ ms = ENTER_MS, settle = 1.08 } = {}) {
    if (this.active || this.busy) return;
    this.busy = true;
    this.queuedZoom = null;
    await this.prepare();
    this.resize();
    const vp = this.viewport2d;
    vp.stop();
    vp.release();
    vp.enabled = false;
    const rig = this.rig;
    const u = this.relief.uniforms;

    // 1. A flat, painted model exactly where the 2D map is.
    const [fcx, fcy] = this.freeCentre(vp.insets);
    const s = vp.s;
    const start = { x: (fcx - vp.x) / s, z: (fcy - vp.y) / s, dist: rig.distForScale(s), yaw: 0, pitch: Math.PI / 2 };
    rig.maxDist = Math.max(rig.maxDist, start.dist * 1.2);
    rig.setInsets(vp.insets, true);
    rig.setPose(start);
    rig.locked = true;
    u.uRise.value = 0; u.uStyle.value = 0; u.uOverlay.value = 0;
    this.forest.grow.value = 0;
    this.backdrop.style.opacity = 0;

    this.active = true;
    rig.apply(true);
    this.renderer.render(this.scene, this.camera);
    document.body.classList.add('is-3d');
    this.markers.viewport = this.adapter;
    this.overlay.setSelected(this.selectedId);
    this.overlay.setHover(this.hoverId);
    this.kick();

    // 2. The land rises and the camera tips the map up into a model.
    const end = {
      x: start.x, z: start.z,
      dist: clamp(start.dist * settle, rig.minDist, rig.maxDist),
      yaw: TURN, pitch: TILT,
    };
    await this.animate(ms, (t) => {
      u.uStyle.value = ease(seg(t, 0.0, 0.5));
      u.uOverlay.value = u.uStyle.value;
      u.uRise.value = ease(seg(t, 0.1, 0.78));
      this.forest.grow.value = ease(seg(t, 0.74, 1));
      this.backdrop.style.opacity = seg(t, 0.15, 0.85);
      const c = ease(seg(t, 0.2, 1));
      rig.setPose({
        x: start.x, z: start.z,
        dist: Math.exp(lerp(Math.log(start.dist), Math.log(end.dist), c)),
        yaw: lerp(start.yaw, end.yaw, c),
        pitch: lerp(start.pitch, end.pitch, c),
      });
    });
    rig.locked = false;
    rig.enabled = true;
    this.busy = false;
    if (this.pendingFocus) { const f = this.pendingFocus; this.pendingFocus = null; this.focus(...f); }
    else if (this.queuedZoom) { const q = this.queuedZoom; rig.zoomBy(1 / q.f, q.x, q.y); }
    this.queuedZoom = null;
  }

  async exit({ ms = EXIT_MS } = {}) {
    if (!this.active || this.busy) return;
    this.busy = true;
    this.queuedZoom = null;
    const vp = this.viewport2d;
    const rig = this.rig;
    const u = this.relief.uniforms;
    rig.stop();
    rig.enabled = false;
    rig.locked = true;

    // The 2D view we will land on, already within its bounds.
    const insets = vp.insets;
    const [fcx, fcy] = this.freeCentre(insets);
    const s = clamp(rig.scaleForDist(rig.cur.dist), vp.minScale, vp.maxScale);
    const [x, y] = vp.clampState(fcx - rig.cur.x * s, fcy - rig.cur.z * s, s);
    const start = { ...rig.cur, yaw: Math.atan2(Math.sin(rig.cur.yaw), Math.cos(rig.cur.yaw)) };
    const end = { x: (fcx - x) / s, z: (fcy - y) / s, dist: rig.distForScale(s), yaw: 0, pitch: Math.PI / 2 };
    rig.setInsets(insets);

    await this.animate(ms, (t) => {
      const c = ease(seg(t, 0, 0.78));
      rig.setPose({
        x: lerp(start.x, end.x, c), z: lerp(start.z, end.z, c),
        dist: Math.exp(lerp(Math.log(start.dist), Math.log(end.dist), c)),
        yaw: lerp(start.yaw, end.yaw, c),
        pitch: lerp(start.pitch, end.pitch, c),
      });
      this.forest.grow.value = 1 - seg(t, 0, 0.18);
      u.uRise.value = 1 - ease(seg(t, 0.12, 0.82));
      u.uStyle.value = 1 - ease(seg(t, 0.45, 1));
      u.uOverlay.value = u.uStyle.value;
      this.backdrop.style.opacity = 1 - seg(t, 0.1, 0.8);
    });

    // Hand back an identical 2D view.
    rig.offset = { ...rig.offsetGoal };
    vp.set(x, y, s);
    vp.enabled = true;
    this.markers.viewport = vp;
    document.body.classList.remove('is-3d');
    this.active = false;
    this.busy = false;
    this.markers.update();
    if (this.queuedZoom) { const q = this.queuedZoom; vp.zoomBy(q.f, q.x, q.y); }
    this.queuedZoom = null;
  }

  /* ---------- navigation used by the shared UI ---------- */

  /** Fly to a location; `zoom` is the same relative zoom the 2D map uses. */
  focus(at, zoom) {
    if (this.busy) { this.pendingFocus = [at, zoom]; return; }
    const rig = this.rig;
    const dist = rig.distForScale(zoom * this.viewport2d.fitScale);
    rig.flyTo({ x: at[0], z: at[1], dist, pitch: clamp(rig.cur.pitch, 0.62, 1.25) });
  }

  overview() {
    const rig = this.rig;
    const fit = Math.min(this.vw / this.map.width, this.vh / this.map.height);
    rig.flyTo({ x: this.map.width / 2, z: this.map.height / 2, dist: rig.distForScale(fit * 0.98), yaw: TURN, pitch: TILT }, 1100);
  }

  northUp() { this.rig.flyTo({ yaw: 0 }, 600); }
  zoomBy(f) { this.rig.zoomBy(1 / f); }
  panBy(dx, dy) { this.rig.panBy(dx, dy); }
  rotateBy(a) { this.rig.rotateBy(a); }
  tiltBy(a) { this.rig.tiltBy(a); }
  setInsets(insets) { if (this.rig) this.rig.setInsets(insets); }
  get heading() { return this.rig ? this.rig.cur.yaw : 0; }

  /** Map coordinates under the pointer, or null. */
  pick(clientX, clientY) {
    if (!this.active || this.busy) return null;
    const p = this.rig.pick(clientX, clientY);
    return p ? [p.x, p.z] : null;
  }

  get dragging() { return !!(this.rig && (this.rig.drag?.moved || this.rig.gesture)); }

  setHover(id) { this.hoverId = id; this.overlay?.setHover(id); }
  setSelected(id) { this.selectedId = id; this.overlay?.setSelected(id); }
}

export { PITCH_MIN };
