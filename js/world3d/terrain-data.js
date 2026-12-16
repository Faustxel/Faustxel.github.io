/**
 * Runs the terrain worker for a map and keeps a CPU copy of the heights for
 * picking, marker placement and camera clearance.
 */

const GRID = 1024; // cells along the longer side of the map

export async function buildTerrainData({ image, map, forests = [] }) {
  const landscape = map.width >= map.height;
  const W = landscape ? GRID : Math.round((GRID * map.width) / map.height);
  const H = landscape ? Math.round((GRID * map.height) / map.width) : GRID;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, W, H);
  const pixels = ctx.getImageData(0, 0, W, H).data;

  const worker = new Worker(new URL('./terrain-worker.js', import.meta.url));
  const data = await new Promise((resolve, reject) => {
    worker.onmessage = (e) => resolve(e.data);
    worker.onerror = (e) => reject(e.error || new Error(e.message));
    worker.postMessage({ pixels, W, H, mapW: map.width, mapH: map.height, forests, seed: 7 }, [pixels.buffer]);
  });
  worker.terminate();

  const cs = map.width / W;
  data.mapW = map.width;
  data.mapH = map.height;
  /** Terrain height (world units) under a map-pixel position, bilinear. */
  data.heightAt = (x, z) => {
    const gx = Math.min(W - 1.001, Math.max(0, x / cs - 0.5));
    const gz = Math.min(H - 1.001, Math.max(0, z / cs - 0.5));
    const x0 = Math.floor(gx), z0 = Math.floor(gz);
    const fx = gx - x0, fz = gz - z0;
    const h = data.height;
    const a = h[z0 * W + x0] * (1 - fx) + h[z0 * W + x0 + 1] * fx;
    const b = h[(z0 + 1) * W + x0] * (1 - fx) + h[(z0 + 1) * W + x0 + 1] * fx;
    return a * (1 - fz) + b * fz;
  };
  return data;
}
