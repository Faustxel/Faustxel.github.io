/**
 * Pan / zoom engine.
 *
 * Screen position of a map pixel (wx, wy) is:  sx = x + wx * s,  sy = y + wy * s
 * The world element is moved with a single CSS transform; overlays read the
 * state through onChange() each frame.
 *
 * Handles: mouse & pen drag with inertia, wheel zoom anchored at the cursor,
 * trackpad pinch (ctrl+wheel), touch pinch, double-click zoom, rubber-band
 * edges, and animated fly-to.
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const DRAG_THRESHOLD = 4;   // px before a press becomes a drag
const EDGE_MARGIN = 0.12;   // share of the screen the map may be pulled past its edge
const RUBBER = 0.35;        // resistance when dragging beyond the edge

export class Viewport {
  constructor(stage, world, { onChange } = {}) {
    this.stage = stage;
    this.world = world;
    this.onChange = onChange || (() => {});
    this.onZoomInput = null; // called whenever the reader zooms by hand

    this.mapW = 1;
    this.mapH = 1;
    this.x = 0; this.y = 0; this.s = 1;
    this.minScale = 0.1;
    this.maxScale = 4;
    this.fitScale = 1;
    this.insets = { top: 0, right: 0, bottom: 0, left: 0 };
    this.vw = 1; this.vh = 1;

    this.pointers = new Map();
    this.drag = null;
    this.pinch = null;
    this.zoomAnim = null;
    this.fly = null;
    this.inertia = null;
    this.springing = false;
    this.suppressClick = false;
    this.raf = 0;
    this.lastFrame = 0;
    this.idleTimer = 0;
    this.enabled = true;

    this.measure();
    this.bind();
  }

  /* ---------- setup ---------- */

  setMap(width, height, { maxZoom = 4 } = {}) {
    this.mapW = width;
    this.mapH = height;
    this.world.style.width = `${width}px`;
    this.world.style.height = `${height}px`;
    this.mapMaxZoom = maxZoom;
    this.measure();
    this.reset(false);
  }

  measure() {
    const r = this.stage.getBoundingClientRect();
    this.vw = r.width || window.innerWidth;
    this.vh = r.height || window.innerHeight;
    this.left = r.left;
    this.top = r.top;
    this.fitScale = Math.min(this.vw / this.mapW, this.vh / this.mapH);
    this.minScale = this.fitScale * 0.85;
    this.maxScale = Math.max(this.fitScale * 3, this.mapMaxZoom || 4);
  }

  /** Space covered by UI (e.g. the folio) so fly-to centres in the free area. */
  setInsets(insets) {
    this.insets = { ...this.insets, ...insets };
    // Ease back inside the (possibly larger) bounds when the UI changes.
    if (!this.fly && !this.drag && !this.pinch) { this.springing = true; this.kick(); }
  }

  get zoom() { return this.s / this.fitScale; }

  /* ---------- coordinates ---------- */

  screenToWorld(clientX, clientY) {
    return [(clientX - this.left - this.x) / this.s, (clientY - this.top - this.y) / this.s];
  }

  worldToScreen(wx, wy) {
    return [this.x + wx * this.s, this.y + wy * this.s];
  }

  /** Centre of the unobstructed part of the screen. */
  viewCentre() {
    const { top, right, bottom, left } = this.insets;
    return [left + (this.vw - left - right) / 2, top + (this.vh - top - bottom) / 2];
  }

  /* ---------- bounds ---------- */

  bounds(s) {
    // The map may be pulled so any point can sit in the area not covered by UI.
    const { top, right, bottom, left } = this.insets;
    const axis = (view, size, lo, hi) => {
      const free = view - lo - hi;
      const margin = free * EDGE_MARGIN;
      if (size + 2 * margin <= free) {
        const c = lo + (free - size) / 2;
        return [c, c];
      }
      return [view - hi - size - margin, lo + margin];
    };
    return {
      x: axis(this.vw, this.mapW * s, left, right),
      y: axis(this.vh, this.mapH * s, top, bottom),
    };
  }

  clampState(x, y, s) {
    const b = this.bounds(s);
    return [clamp(x, b.x[0], b.x[1]), clamp(y, b.y[0], b.y[1])];
  }

  rubber(x, y) {
    const b = this.bounds(this.s);
    const band = (v, [lo, hi]) => (v < lo ? lo + (v - lo) * RUBBER : v > hi ? hi + (v - hi) * RUBBER : v);
    return [band(x, b.x), band(y, b.y)];
  }

  /* ---------- public moves ---------- */

  reset(animate = true) {
    const s = this.fitScale * 0.98;
    const x = (this.vw - this.mapW * s) / 2;
    const y = (this.vh - this.mapH * s) / 2;
    if (animate) this.flyToState(x, y, s, 650);
    else { this.stop(); this.set(x, y, s); }
  }

  zoomBy(factor, clientX, clientY, animate = true) {
    const cx = clientX ?? this.left + this.viewCentre()[0];
    const cy = clientY ?? this.top + this.viewCentre()[1];
    const base = this.zoomAnim ? this.zoomAnim.target : this.s;
    this.zoomTo(base * factor, cx, cy, animate);
  }

  zoomTo(scale, clientX, clientY, animate = true) {
    this.onZoomInput?.();
    this.fly = null;
    this.inertia = null;
    const target = clamp(scale, this.minScale, this.maxScale);
    const sx = clientX - this.left;
    const sy = clientY - this.top;
    const [wx, wy] = this.screenToWorld(clientX, clientY);
    if (!animate) {
      const [x, y] = this.clampState(sx - wx * target, sy - wy * target, target);
      this.set(x, y, target);
      return;
    }
    this.zoomAnim = { target, sx, sy, wx, wy };
    this.kick();
  }

  /**
   * Glide to centre a world point. scale is absolute; pass null to keep the
   * current zoom (but never zoom out below the current level unasked).
   */
  flyTo(wx, wy, scale = null, duration) {
    const s1 = clamp(scale ?? this.s, this.minScale, this.maxScale);
    const [cx, cy] = this.viewCentre();
    const [x1, y1] = this.clampState(cx - wx * s1, cy - wy * s1, s1);
    this.flyToState(x1, y1, s1, duration);
  }

  flyToState(x1, y1, s1, duration) {
    this.stop();
    const [cx, cy] = [this.vw / 2, this.vh / 2];
    // Interpolate the world point under screen centre, and the log of scale.
    const c0 = [(cx - this.x) / this.s, (cy - this.y) / this.s];
    const c1 = [(cx - x1) / s1, (cy - y1) / s1];
    const dist = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]);
    const viewWorld = Math.min(this.vw / this.s, this.vw / s1);
    // Long journeys lift away from the page a little before settling.
    const hop = Math.min(Math.log2(1 + dist / Math.max(viewWorld, 1)) * 0.45, 1.1);
    const d = duration ?? clamp(420 + dist * this.s * 0.35, 450, 1100);
    this.fly = { t0: performance.now(), d, c0, c1, l0: Math.log(this.s), l1: Math.log(s1), hop, cx, cy };
    this.kick();
  }

  stop() {
    this.fly = null;
    this.zoomAnim = null;
    this.inertia = null;
    this.springing = false;
  }

  set(x, y, s) {
    this.x = x; this.y = y; this.s = s;
    this.apply();
  }

  apply() {
    this.world.style.transform = `translate3d(${this.x}px, ${this.y}px, 0) scale(${this.s})`;
    this.stage.classList.add('is-moving');
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stage.classList.remove('is-moving'), 180);
    this.onChange(this);
  }

  /* ---------- animation loop ---------- */

  kick() {
    if (!this.raf) {
      this.lastFrame = performance.now();
      this.raf = requestAnimationFrame((t) => this.tick(t));
    }
  }

  tick(now) {
    this.raf = 0;
    const dt = Math.min(64, now - this.lastFrame) || 16;
    this.lastFrame = now;
    let busy = false;
    let { x, y, s } = this;

    if (this.fly) {
      const f = this.fly;
      const t = clamp((now - f.t0) / f.d, 0, 1);
      const e = easeInOut(t);
      s = Math.exp(lerp(f.l0, f.l1, e) - f.hop * Math.sin(Math.PI * e));
      const wx = lerp(f.c0[0], f.c1[0], e);
      const wy = lerp(f.c0[1], f.c1[1], e);
      x = f.cx - wx * s;
      y = f.cy - wy * s;
      if (t >= 1) this.fly = null; else busy = true;
    } else {
      if (this.zoomAnim) {
        const z = this.zoomAnim;
        const k = 1 - Math.pow(1 - 0.24, dt / 16);
        s = lerp(s, z.target, k);
        if (Math.abs(s - z.target) / z.target < 0.002) { s = z.target; this.zoomAnim = null; } else busy = true;
        [x, y] = this.clampState(z.sx - z.wx * s, z.sy - z.wy * s, s);
      }
      if (this.inertia) {
        const v = this.inertia;
        x += v.vx * dt;
        y += v.vy * dt;
        const decay = Math.pow(0.93, dt / 16);
        v.vx *= decay; v.vy *= decay;
        const [cxl, cyl] = this.clampState(x, y, s);
        if (cxl !== x) v.vx = 0;
        if (cyl !== y) v.vy = 0;
        x = cxl; y = cyl;
        if (Math.hypot(v.vx, v.vy) < 0.01) this.inertia = null; else busy = true;
      }
      if (this.springing) {
        const [tx, ty] = this.clampState(x, y, s);
        const k = 1 - Math.pow(1 - 0.2, dt / 16);
        x = lerp(x, tx, k);
        y = lerp(y, ty, k);
        if (Math.abs(tx - x) < 0.3 && Math.abs(ty - y) < 0.3) { x = tx; y = ty; this.springing = false; } else busy = true;
      }
    }

    this.set(x, y, s);
    if (busy) this.kick();
  }

  /* ---------- input ---------- */

  bind() {
    const st = this.stage;
    st.addEventListener('pointerdown', (e) => this.onDown(e));
    st.addEventListener('pointermove', (e) => this.onMove(e));
    st.addEventListener('pointerup', (e) => this.onUp(e));
    st.addEventListener('pointercancel', (e) => this.onUp(e));
    st.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    st.addEventListener('dblclick', (e) => {
      if (!this.enabled || e.target.closest('[data-no-zoom]')) return;
      this.zoomBy(e.shiftKey ? 0.5 : 2, e.clientX, e.clientY);
    });
    // Swallow the click that ends a drag so markers aren't opened by accident.
    st.addEventListener('click', (e) => {
      if (this.suppressClick) { e.stopPropagation(); e.preventDefault(); this.suppressClick = false; }
    }, true);
    st.addEventListener('dragstart', (e) => e.preventDefault());
    window.addEventListener('resize', () => this.onResize());
  }

  /** Forget any gesture in progress (another view is taking over input). */
  release() {
    this.pointers.clear();
    this.pinch = null;
    this.drag = null;
    this.stage.classList.remove('is-dragging');
  }

  onResize() {
    const prevFit = this.fitScale;
    const [cx, cy] = [this.vw / 2, this.vh / 2];
    const centre = [(cx - this.x) / this.s, (cy - this.y) / this.s];
    const rel = this.s / prevFit;
    this.measure();
    const s = clamp(rel * this.fitScale, this.minScale, this.maxScale);
    const [x, y] = this.clampState(this.vw / 2 - centre[0] * s, this.vh / 2 - centre[1] * s, s);
    this.set(x, y, s);
  }

  onDown(e) {
    if (!this.enabled) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.target.closest('[data-no-pan]')) return;
    this.measure();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.stop();

    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      this.pinch = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        s: this.s,
        world: this.screenToWorld(mid[0], mid[1]),
      };
      this.drag = null;
      this.suppressClick = true;
      return;
    }
    this.drag = {
      id: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      rawX: this.x, rawY: this.y,
      lastX: e.clientX, lastY: e.clientY,
      moved: false,
      samples: [{ t: performance.now(), x: e.clientX, y: e.clientY }],
    };
  }

  onMove(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = [(a.x + b.x) / 2 - this.left, (a.y + b.y) / 2 - this.top];
      const s = clamp(this.pinch.s * (dist / this.pinch.dist), this.minScale * 0.9, this.maxScale * 1.1);
      this.onZoomInput?.();
      const x = mid[0] - this.pinch.world[0] * s;
      const y = mid[1] - this.pinch.world[1] * s;
      this.x = x; this.y = y; this.s = s;
      const [rx, ry] = this.rubber(x, y);
      this.set(rx, ry, s);
      return;
    }

    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD) return;
      d.moved = true;
      this.stage.classList.add('is-dragging');
      try { this.stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    d.lastX = e.clientX; d.lastY = e.clientY;
    d.rawX += dx; d.rawY += dy;
    const now = performance.now();
    d.samples.push({ t: now, x: e.clientX, y: e.clientY });
    while (d.samples.length > 2 && now - d.samples[0].t > 90) d.samples.shift();
    const [x, y] = this.rubber(d.rawX, d.rawY);
    this.set(x, y, this.s);
  }

  onUp(e) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    this.stage.classList.remove('is-dragging');

    if (this.pinch) {
      if (this.pointers.size < 2) {
        this.pinch = null;
        this.drag = null;
        // Settle scale into range, then the edges.
        const s = clamp(this.s, this.minScale, this.maxScale);
        if (s !== this.s) {
          const [cx, cy] = [this.left + this.vw / 2, this.top + this.vh / 2];
          this.zoomTo(s, cx, cy);
        } else {
          this.springing = true;
          this.kick();
        }
      }
      return;
    }

    const d = this.drag;
    this.drag = null;
    if (!d || d.id !== e.pointerId) return;
    if (d.moved) {
      this.suppressClick = true;
      setTimeout(() => { this.suppressClick = false; }, 0);
      const first = d.samples[0];
      const last = d.samples[d.samples.length - 1];
      const dt = last.t - first.t;
      if (dt > 0 && performance.now() - last.t < 60) {
        const vx = (last.x - first.x) / dt;
        const vy = (last.y - first.y) / dt;
        if (Math.hypot(vx, vy) > 0.15) this.inertia = { vx, vy };
      }
      this.springing = true;
      this.kick();
    }
  }

  onWheel(e) {
    if (!this.enabled) return;
    if (e.target.closest('[data-scroll]')) return;
    e.preventDefault();
    this.measure();
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 16;
    else if (e.deltaMode === 2) dy *= this.vh;
    // ctrl+wheel is what trackpad pinch gestures report: follow them closely.
    const factor = e.ctrlKey ? Math.exp(-dy * 0.01) : Math.exp(-clamp(dy, -120, 120) * 0.0022);
    this.zoomBy(factor, e.clientX, e.clientY);
  }

  /** Pan by screen pixels (keyboard). */
  panBy(dx, dy) {
    this.stop();
    const [x, y] = this.clampState(this.x + dx, this.y + dy, this.s);
    this.flyToState(x, y, this.s, 220);
  }
}
