/**
 * Woodland: instanced trees placed by the terrain generator.
 *
 * Trees are grouped into a few map cells; each cell is one instanced draw
 * per tree kind, culled with the view frustum. Within a cell the trees are
 * stored in random order, so drawing only the first n thins the forest
 * evenly – that is how detail fades with distance. From far away no trees
 * are drawn at all; the terrain's own forest tint carries the woods.
 */

import * as THREE from '../vendor/three.js';

const STRIDE = 7; // x, y, z, scale, rotation, kind, shade
const NEAR = 260;  // full density within this distance of a cell
const FAR = 950;   // no trees beyond this

export class Forest {
  constructor(data) {
    this.group = new THREE.Group();
    this.grow = { value: 0 };
    const { trees, treeCells, mapW, mapH } = data;

    const conifer = new THREE.ConeGeometry(1.15, 3.4, 6, 1);
    conifer.translate(0, 1.7, 0);
    const broadleaf = new THREE.IcosahedronGeometry(1.35, 0);
    broadleaf.scale(1, 1.15, 1);
    broadleaf.translate(0, 1.9, 0);

    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uGrow = this.grow;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uGrow;')
        .replace('#include <begin_vertex>', 'vec3 transformed = vec3(position) * uGrow;');
    };
    this.material = material;

    const cellW = mapW / treeCells.cols;
    const cellH = mapH / treeCells.rows;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const col = new THREE.Color();
    const pine = new THREE.Color(0x2f4a26), pine2 = new THREE.Color(0x3d5a2c);
    const leaf = new THREE.Color(0x4f6b2a), leaf2 = new THREE.Color(0x6b7a34);

    this.cells = [];
    let offset = 0;
    treeCells.counts.forEach((count, ci) => {
      const cx = ci % treeCells.cols, cz = Math.floor(ci / treeCells.cols);
      const kinds = [[], []];
      for (let k = 0; k < count; k++) {
        const o = (offset + k) * STRIDE;
        kinds[trees[o + 5]].push(o);
      }
      offset += count;
      const meshes = [];
      kinds.forEach((list, kind) => {
        if (!list.length) return;
        const mesh = new THREE.InstancedMesh(kind ? conifer : broadleaf, material, list.length);
        list.forEach((o, n) => {
          const s = trees[o + 3];
          pos.set(trees[o], trees[o + 1] - 0.3, trees[o + 2]);
          q.setFromAxisAngle(up, trees[o + 4]);
          scl.set(s, s * (0.9 + 0.25 * ((n * 7919) % 13) / 13), s);
          m.compose(pos, q, scl);
          mesh.setMatrixAt(n, m);
          const shade = 0.55 + 0.45 * trees[o + 6];
          const t = ((n * 2654435761) % 1000) / 1000;
          col.copy(kind ? pine : leaf).lerp(kind ? pine2 : leaf2, t).multiplyScalar(shade);
          mesh.setColorAt(n, col);
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.userData.total = list.length;
        meshes.push(mesh);
        this.group.add(mesh);
      });
      this.cells.push({
        meshes,
        centre: [(cx + 0.5) * cellW, (cz + 0.5) * cellH],
        half: [cellW / 2, cellH / 2],
      });
    });
  }

  /** Thin or hide each cell's trees by distance (progressive detail). */
  update(camera, quality = 1) {
    const p = camera.position;
    const visibleAtAll = this.grow.value > 0.001;
    for (const cell of this.cells) {
      const dx = Math.max(0, Math.abs(p.x - cell.centre[0]) - cell.half[0]);
      const dz = Math.max(0, Math.abs(p.z - cell.centre[1]) - cell.half[1]);
      const d = Math.hypot(dx, p.y, dz) / quality;
      const density = 1 - smooth(NEAR, FAR, d);
      for (const mesh of cell.meshes) {
        mesh.count = Math.floor(mesh.userData.total * density);
        mesh.visible = visibleAtAll && mesh.count > 0;
      }
    }
  }

  /**
   * Fell the trees standing inside any of the given circles ({ x, z, r }),
   * so buildings are not pierced by them. Earlier clearings are restored first.
   */
  clear(circles) {
    for (const cell of this.cells) {
      for (const mesh of cell.meshes) {
        const arr = mesh.instanceMatrix.array;
        if (!mesh.userData.orig) {
          if (!circles.length) continue;
          mesh.userData.orig = arr.slice();
        }
        const orig = mesh.userData.orig;
        arr.set(orig);
        for (let n = 0; n < mesh.userData.total; n++) {
          const x = orig[n * 16 + 12], z = orig[n * 16 + 14];
          if (circles.some((c) => (x - c.x) ** 2 + (z - c.z) ** 2 < c.r * c.r)) {
            arr.fill(0, n * 16, n * 16 + 16);   // zero scale: not drawn
          }
        }
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  dispose() {
    for (const c of this.cells) for (const m of c.meshes) { m.geometry.dispose(); m.dispose?.(); }
    this.material.dispose();
  }
}

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
