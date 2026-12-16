/**
 * Orbit camera for the relief model.
 *
 * The camera circles a target point on the ground:
 *   x, z   target position (map pixels)
 *   dist   distance from the target
 *   yaw    heading (0 = north up, exactly like the 2D map)
 *   pitch  angle above the ground (π/2 = looking straight down)
 *
 * Input moves a goal pose; the camera eases towards it, which keeps motion
 * smooth without sliding or overshooting. Dragging pins the grabbed spot of
 * ground under the cursor; the wheel zooms towards the cursor.
 */

import * as THREE from '../vendor/three.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export const FOV = 35;
export const PITCH_MIN = 0.2;
export const PITCH_MAX = 1.5;

export class CameraRig {
  constructor({ camera, dom, heightAt, rise, mapW, mapH }) {
    this.camera = camera;
    this.dom = dom;
    this.heightAt = heightAt;
    this.rise = rise;           // () => current rise 0..1
    this.mapW = mapW;
    this.mapH = mapH;
    camera.rotation.order = 'YXZ';

    this.cur = { x: mapW / 2, z: mapH / 2, dist: 1000, yaw: 0, pitch: 1 };
    this.goal = { ...this.cur };
    this.ty = 0;
    this.minDist = 14;
    this.maxDist = 4000;
    this.offset = { x: 0, y: 0 };
    this.offsetGoal = { x: 0, y: 0 };
    this.vw = 1; this.vh = 1;
    this.flight = null;
    this.locked = false;        // during the 2D⇄3D transition
    this.enabled = false;
    this.pointers = new Map();
    this.drag = null;
    this.gesture = null;
    this.suppressClick = false;
    this.onInput = null;
    this.onZoomInput = null;    // called whenever the reader zooms by hand

    this.tmp = new THREE.Vector3();
    this.bind();
  }

  /* ---------- size & limits ---------- */

  resize(vw, vh) {
    this.vw = vw; this.vh = vh;
    this.camera.aspect = vw / vh;
    this.maxDist = this.distForScale(Math.min(vw / this.mapW, vh / this.mapH) * 0.55);
    this.applyOffset();
  }

  /** Distance at which one map pixel spans `s` screen pixels at the target. */
  distForScale(s) {
    return this.vh / 2 / (Math.tan((FOV * Math.PI) / 360) * s);
  }

  scaleForDist(d) {
    return this.vh / 2 / (Math.tan((FOV * Math.PI) / 360) * d);
  }

  /* ---------- pose ---------- */

  setPose(p, { goal = true } = {}) {
    Object.assign(this.cur, p);
    if (goal) Object.assign(this.goal, this.cur);
  }

  /** Space covered by UI; the target is kept centred in what remains. */
  setInsets({ top = 0, right = 0, bottom = 0, left = 0 }, immediate = false) {
    this.offsetGoal = { x: (right - left) / 2, y: (bottom - top) / 2 };
    if (immediate) { this.offset = { ...this.offsetGoal }; this.applyOffset(); }
  }

  applyOffset() {
    if (Math.abs(this.offset.x) < 0.01 && Math.abs(this.offset.y) < 0.01) this.camera.clearViewOffset();
    else this.camera.setViewOffset(this.vw, this.vh, this.offset.x, this.offset.y, this.vw, this.vh);
    this.camera.updateProjectionMatrix();
  }

  groundAt(x, z) {
    if (x < 0 || z < 0 || x > this.mapW || z > this.mapH) return -1e4;
    return Math.max(0, this.heightAt(x, z) * this.rise());
  }

  /** Place the camera from the current pose. */
  apply(snapGround = false) {
    const { x, z, dist, yaw, pitch } = this.cur;
    const ground = this.groundAt(clamp(x, 0, this.mapW), clamp(z, 0, this.mapH));
    this.ty = snapGround ? ground : lerp(this.ty, ground, 0.2);
    const cam = this.camera;
    const cp = Math.cos(pitch);
    cam.position.set(x + Math.sin(yaw) * cp * dist, this.ty + Math.sin(pitch) * dist, z + Math.cos(yaw) * cp * dist);
    cam.rotation.set(-pitch, yaw, 0);
    // Never sink into a hillside: lift the eye and look back at the target.
    const floor = this.groundAt(cam.position.x, cam.position.z) + Math.max(3, dist * 0.04);
    if (cam.position.y < floor) {
      cam.position.y = floor;
      cam.lookAt(x, this.ty, z);
    }
    const near = clamp(dist * 0.02, 0.4, 40);
    const far = dist * 6 + 6000;
    if (Math.abs(cam.near - near) / near > 0.05 || Math.abs(cam.far - far) / far > 0.05) {
      cam.near = near; cam.far = far;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }

  /** Advance one frame; returns true while anything is still moving. */
  update(dt) {
    let moving = false;
    if (this.flight) {
      const f = this.flight;
      const t = clamp((performance.now() - f.t0) / f.ms, 0, 1);
      const e = f.ease(t);
      this.cur.x = lerp(f.from.x, f.to.x, e);
      this.cur.z = lerp(f.from.z, f.to.z, e);
      this.cur.yaw = f.from.yaw + f.dyaw * e;
      this.cur.pitch = lerp(f.from.pitch, f.to.pitch, e);
      this.cur.dist = Math.exp(lerp(Math.log(f.from.dist), Math.log(f.to.dist), e) + f.hop * Math.sin(Math.PI * e));
      Object.assign(this.goal, this.cur);
      if (t >= 1) { this.flight = null; f.resolve?.(); } else moving = true;
    } else {
      const k = 1 - Math.exp(-dt / 85);
      for (const key of ['x', 'z', 'dist', 'yaw', 'pitch']) {
        const d = this.goal[key] - this.cur[key];
        if (Math.abs(d) > (key === 'dist' ? this.cur.dist * 1e-4 : 1e-4)) {
          this.cur[key] += d * k;
          moving = true;
        } else this.cur[key] = this.goal[key];
      }
    }
    const ko = 1 - Math.exp(-dt / 120);
    if (Math.abs(this.offsetGoal.x - this.offset.x) > 0.05 || Math.abs(this.offsetGoal.y - this.offset.y) > 0.05) {
      this.offset.x += (this.offsetGoal.x - this.offset.x) * ko;
      this.offset.y += (this.offsetGoal.y - this.offset.y) * ko;
      this.applyOffset();
      moving = true;
    }
    this.apply(this.locked);
    return moving;
  }

  /** Glide to a pose. Long journeys lift up a little on the way. */
  flyTo(to, ms) {
    const from = { ...this.cur };
    const target = { ...from, ...to };
    target.pitch = clamp(target.pitch, PITCH_MIN, Math.PI / 2);
    target.dist = clamp(target.dist, this.minDist, this.maxDist);
    const dyaw = wrapAngle(target.yaw - from.yaw);
    const travel = Math.hypot(target.x - from.x, target.z - from.z);
    const hop = Math.min(Math.log2(1 + travel / Math.max(Math.min(from.dist, target.dist), 1)) * 0.35, 0.9);
    const duration = ms ?? clamp(500 + travel * 0.6 + Math.abs(Math.log(target.dist / from.dist)) * 250, 600, 1600);
    return new Promise((resolve) => {
      this.flight?.resolve?.();
      this.flight = { t0: performance.now(), ms: duration, from, to: target, dyaw, hop, ease: easeInOut, resolve };
    });
  }

  stop() {
    if (this.flight) { this.flight.resolve?.(); this.flight = null; }
    Object.assign(this.goal, this.cur);
  }

  /* ---------- rays ---------- */

  ray(clientX, clientY) {
    const r = this.dom.getBoundingClientRect();
    const nx = ((clientX - r.left) / r.width) * 2 - 1;
    const ny = -((clientY - r.top) / r.height) * 2 + 1;
    const origin = this.camera.position.clone();
    const dir = new THREE.Vector3(nx, ny, 0.5).unproject(this.camera).sub(origin).normalize();
    return { origin, dir };
  }

  /** Where a horizontal plane at height y meets the pointer ray. */
  planeHit(clientX, clientY, y) {
    const { origin, dir } = this.ray(clientX, clientY);
    if (dir.y > -0.02) return null;
    const t = (y - origin.y) / dir.y;
    if (t < 0) return null;
    return origin.addScaledVector(dir, t);
  }

  /** First point of land or water under the pointer (ray-marched heightfield). */
  pick(clientX, clientY) {
    const { origin, dir } = this.ray(clientX, clientY);
    if (dir.y >= 0) return null;
    let t = 0, prev = 0;
    const p = new THREE.Vector3();
    const maxT = this.cur.dist * 8 + 4000;
    for (let i = 0; i < 600 && t < maxT; i++) {
      p.copy(origin).addScaledVector(dir, t);
      if (p.y < -200) return null;
      const g = this.groundAt(p.x, p.z);
      if (p.y <= g) {
        let a = prev, b = t;
        for (let k = 0; k < 8; k++) {
          const m = (a + b) / 2;
          p.copy(origin).addScaledVector(dir, m);
          if (p.y <= this.groundAt(p.x, p.z)) b = m; else a = m;
        }
        p.copy(origin).addScaledVector(dir, b);
        return p.x >= 0 && p.z >= 0 && p.x <= this.mapW && p.z <= this.mapH ? p : null;
      }
      prev = t;
      t += Math.max(0.6, (p.y - Math.max(g, 0)) * 0.5);
    }
    return null;
  }

  /* ---------- convenience moves ---------- */

  zoomBy(f, clientX, clientY) {
    this.onZoomInput?.();
    this.stop();
    const nd = clamp(this.goal.dist * f, this.minDist, this.maxDist);
    const real = nd / this.goal.dist;
    const r = this.dom.getBoundingClientRect();
    const hit = this.pick(clientX ?? r.left + r.width / 2 - this.offset.x, clientY ?? r.top + r.height / 2 - this.offset.y);
    if (hit) {
      this.goal.x += (hit.x - this.goal.x) * (1 - real);
      this.goal.z += (hit.z - this.goal.z) * (1 - real);
    }
    this.goal.dist = nd;
    this.clampGoal();
  }

  /** Pan by screen pixels in the direction the camera faces. */
  panBy(dx, dy) {
    this.stop();
    const wpp = (2 * this.cur.dist * Math.tan((FOV * Math.PI) / 360)) / this.vh;
    const { yaw } = this.cur;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    this.goal.x += (-dx * rx + dy * fx) * wpp;
    this.goal.z += (-dx * rz + dy * fz) * wpp;
    this.clampGoal();
  }

  rotateBy(dyaw) { this.stop(); this.goal.yaw += dyaw; }
  tiltBy(dp) { this.stop(); this.goal.pitch = clamp(this.goal.pitch + dp, PITCH_MIN, PITCH_MAX); }

  clampGoal() {
    const m = 0.04;
    this.goal.x = clamp(this.goal.x, -this.mapW * m, this.mapW * (1 + m));
    this.goal.z = clamp(this.goal.z, -this.mapH * m, this.mapH * (1 + m));
    this.goal.dist = clamp(this.goal.dist, this.minDist, this.maxDist);
  }

  /* ---------- pointer input ---------- */

  bind() {
    const el = this.dom;
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e));
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    el.addEventListener('contextmenu', (e) => { if (this.enabled) e.preventDefault(); });
    el.addEventListener('dblclick', (e) => {
      if (!this.enabled || this.locked || e.target.closest('[data-no-zoom], .mk')) return;
      const hit = this.pick(e.clientX, e.clientY);
      if (!hit) return;
      this.onInput?.();
      this.onZoomInput?.();
      this.flyTo({ x: hit.x, z: hit.z, dist: this.cur.dist * (e.shiftKey ? 2 : 0.45) }, 700);
    });
    el.addEventListener('click', (e) => {
      if (this.enabled && this.suppressClick) { e.stopPropagation(); e.preventDefault(); this.suppressClick = false; }
    }, true);
  }

  onDown(e) {
    if (!this.enabled || this.locked) return;
    if (e.target.closest('[data-no-pan]')) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.stop();
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.drag = null;
      this.gesture = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        angle: Math.atan2(b.y - a.y, b.x - a.x),
        midY: (a.y + b.y) / 2,
      };
      this.suppressClick = true;
      return;
    }
    const rotate = e.button === 2 || e.button === 1 || e.shiftKey || e.ctrlKey || e.altKey;
    const anchor = rotate ? null : this.planeHit(e.clientX, e.clientY, this.ty);
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, rotate, anchor, moved: false };
  }

  onMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.gesture && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const midY = (a.y + b.y) / 2;
      const g = this.gesture;
      if (Math.abs(g.dist / dist - 1) > 0.002) this.onZoomInput?.();
      this.goal.dist = clamp(this.goal.dist * (g.dist / dist), this.minDist, this.maxDist);
      this.goal.yaw -= wrapAngle(angle - g.angle);
      this.goal.pitch = clamp(this.goal.pitch + (midY - g.midY) * 0.004, PITCH_MIN, PITCH_MAX);
      Object.assign(g, { dist, angle, midY });
      this.onInput?.();
      return;
    }

    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return;
      d.moved = true;
      this.dom.classList.add('is-dragging');
      try { this.dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      this.onInput?.();
    }
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX; d.y = e.clientY;
    if (d.rotate) {
      this.goal.yaw -= dx * 0.006;
      this.goal.pitch = clamp(this.goal.pitch + dy * 0.005, PITCH_MIN, PITCH_MAX);
      return;
    }
    if (!d.anchor) { this.panBy(dx, dy); return; }
    // Keep the grabbed ground point under the cursor.
    const hit = this.planeHit(e.clientX, e.clientY, d.anchor.y);
    if (!hit) return;
    this.cur.x += d.anchor.x - hit.x;
    this.cur.z += d.anchor.z - hit.z;
    this.goal.x = this.cur.x; this.goal.z = this.cur.z;
    this.clampGoal();
    this.cur.x = this.goal.x; this.cur.z = this.goal.z;
    this.apply();
  }

  onUp(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    this.dom.classList.remove('is-dragging');
    if (this.gesture) {
      if (this.pointers.size < 2) this.gesture = null;
      this.drag = null;
      return;
    }
    const d = this.drag;
    this.drag = null;
    if (d && d.moved) {
      this.suppressClick = true;
      setTimeout(() => { this.suppressClick = false; }, 0);
    }
  }

  onWheel(e) {
    if (!this.enabled) return;
    e.preventDefault();
    if (this.locked) return;
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= this.vh;
    const f = e.ctrlKey ? Math.exp(dy * 0.01) : Math.exp(clamp(dy, -120, 120) * 0.0022);
    this.onInput?.();
    this.zoomBy(f, e.clientX, e.clientY);
  }
}
