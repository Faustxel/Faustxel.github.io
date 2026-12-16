/**
 * Territory borders on the relief.
 *
 * Borders come from the same "area" outlines the 2D map draws (see
 * js/territories.js). They are painted into two textures that the terrain
 * shader samples, so lines lie on the ground and climb over every ridge:
 *
 *   borders    every territory's edge, faint ink (thicker for top-level realms)
 *   highlight  r = hovered, g = previously hovered (fading out), b = selected
 *              – soft-edged fills; the shader draws a crisp line along their
 *              edge and tints the inside.
 */

import * as THREE from '../vendor/three.js';
import { rawColor } from './relief.js';

const DEFAULT_COLOUR = 0x8c2f1e;

export class TerritoryOverlay {
  constructor({ store, mapId, map, territories }) {
    this.store = store;
    this.mapId = mapId;
    this.map = map;
    this.territories = territories;

    this.borderCanvas = canvas(2048, Math.round((2048 * map.height) / map.width));
    this.highlightCanvas = canvas(1024, Math.round((1024 * map.height) / map.width));
    this.borders = canvasTexture(this.borderCanvas);
    this.highlight = canvasTexture(this.highlightCanvas);

    this.hoverId = null;
    this.prevId = null;
    this.selectedId = null;
    this.fade = { hover: 0, prev: 0, sel: 0 };
    this.target = { hover: 0, prev: 0, sel: 0 };
    this.uniforms = null;
    this.drawBorders();
    this.drawHighlight();
  }

  bind(uniforms) { this.uniforms = uniforms; }

  setTerritories(list) {
    this.territories = list;
    this.drawBorders();
    this.drawHighlight();
  }

  setHover(id) {
    id = this.has(id) ? id : null;
    if (id === this.hoverId) return;
    // The old highlight hands its current strength to the fading layer,
    // so moving across a shared border never flickers.
    this.prevId = this.hoverId;
    this.fade.prev = this.fade.hover;
    this.target.prev = 0;
    this.hoverId = id;
    this.fade.hover = 0;
    this.target.hover = id ? 1 : 0;
    this.drawHighlight();
    this.applyColours();
  }

  setSelected(id) {
    id = this.has(id) ? id : null;
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.fade.sel = 0;
    this.target.sel = id ? 1 : 0;
    this.drawHighlight();
    this.applyColours();
  }

  /** Ease highlight strengths; returns true while still changing. */
  update(dt) {
    let busy = false;
    const k = 1 - Math.exp(-dt / 110);
    for (const key of ['hover', 'prev', 'sel']) {
      const d = this.target[key] - this.fade[key];
      if (Math.abs(d) > 0.002) { this.fade[key] += d * k; busy = true; } else this.fade[key] = this.target[key];
    }
    if (this.uniforms) {
      // A selected territory under the cursor keeps its selected look.
      const same = this.hoverId && this.hoverId === this.selectedId;
      this.uniforms.uHoverA.value = same ? 0 : this.fade.hover;
      this.uniforms.uPrevA.value = this.prevId && this.prevId === this.selectedId ? 0 : this.fade.prev;
      this.uniforms.uSelA.value = this.fade.sel;
    }
    return busy;
  }

  /* ---------- drawing ---------- */

  has(id) { return !!id && this.territories.some((t) => t.id === id); }

  depth(loc) { return this.store.ancestry(loc).length - 1; }

  drawBorders() {
    const c = this.borderCanvas;
    const ctx = c.getContext('2d');
    const k = c.width / this.map.width;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.lineJoin = 'round';
    // Deeper subdivisions first, so realm borders draw over them.
    const list = [...this.territories].sort((a, b) => this.depth(b) - this.depth(a));
    for (const t of list) {
      const d = this.depth(t);
      ctx.strokeStyle = `rgb(${d === 0 ? 255 : 170},0,0)`;
      ctx.lineWidth = d === 0 ? 3.2 : 2;
      if (d > 0) ctx.setLineDash([6, 4]); else ctx.setLineDash([]);
      path(ctx, t.area, k);
      ctx.stroke();
    }
    this.borders.needsUpdate = true;
  }

  drawHighlight() {
    const c = this.highlightCanvas;
    const ctx = c.getContext('2d');
    const k = c.width / this.map.width;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.globalCompositeOperation = 'lighter';
    if ('filter' in ctx) ctx.filter = 'blur(2px)';
    const fill = (id, colour) => {
      const t = id && this.store.get(id);
      if (!t || !Array.isArray(t.area)) return;
      ctx.fillStyle = colour;
      path(ctx, t.area, k);
      ctx.fill();
    };
    fill(this.hoverId, '#ff0000');
    fill(this.prevId, '#00ff00');
    fill(this.selectedId, '#0000ff');
    if ('filter' in ctx) ctx.filter = 'none';
    this.highlight.needsUpdate = true;
  }

  applyColours() {
    if (!this.uniforms) return;
    const colourOf = (id) => {
      const t = id && this.store.get(id);
      return rawColor(t && t.color ? parseInt(String(t.color).replace('#', ''), 16) : DEFAULT_COLOUR);
    };
    if (this.hoverId) this.uniforms.uHoverCol.value.copy(colourOf(this.hoverId));
    if (this.prevId) this.uniforms.uPrevCol.value.copy(colourOf(this.prevId));
    if (this.selectedId) this.uniforms.uSelCol.value.copy(colourOf(this.selectedId));
  }

  dispose() {
    this.borders.dispose();
    this.highlight.dispose();
  }
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function canvasTexture(c) {
  const t = new THREE.CanvasTexture(c);
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  return t;
}

function path(ctx, pts, k) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
  ctx.closePath();
}
