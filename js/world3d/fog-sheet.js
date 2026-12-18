/**
 * The fog of war in 3D: the 2D fog canvas (see js/fog.js) draped as a sheet of
 * mist a little above the ground. Flat, it matches the 2D overlay exactly; as
 * the land rises the mist lifts with it and starts to drift.
 */

import * as THREE from '../vendor/three.js';

const vertex = /* glsl */ `
  uniform sampler2D uHeight;
  uniform vec2 uMapSize;
  uniform float uRise;
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec2 uv = clamp(wp.xz / uMapSize, 0.0, 1.0);
    float h = max(texture2D(uHeight, uv).r, 0.0);
    wp.y = (h + 7.0) * uRise + 0.15;
    vUv = uv;
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const fragment = /* glsl */ `
  uniform sampler2D uFog;
  uniform float uStyle, uTime, uFogOn;
  varying vec2 vUv;
  varying vec3 vWorld;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  void main() {
    vec4 f = texture2D(uFog, vUv);
    // Slow drifting wisps once the land has risen; none while it lies flat.
    vec2 p = vWorld.xz * 0.012;
    float drift = vnoise(p + vec2(uTime * 0.03, uTime * 0.012)) * 0.6
                + vnoise(p * 2.3 - vec2(uTime * 0.02, uTime * 0.035)) * 0.4;
    float a = f.a * mix(1.0, 0.7 + 0.55 * drift, uStyle) * uFogOn;
    if (a < 0.003) discard;
    gl_FragColor = vec4(f.rgb, min(a, 0.95));
  }
`;

export class FogSheet {
  constructor({ canvas, uniforms, mapW, mapH }) {
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.on = { value: 1 };

    const geo = new THREE.PlaneGeometry(mapW, mapH, 200, Math.round((200 * mapH) / mapW));
    geo.rotateX(-Math.PI / 2);
    geo.translate(mapW / 2, 0, mapH / 2);
    this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: {
        uHeight: uniforms.uHeight, uMapSize: uniforms.uMapSize, uRise: uniforms.uRise,
        uStyle: uniforms.uStyle, uTime: uniforms.uTime,
        uFog: { value: this.texture }, uFogOn: this.on,
      },
      vertexShader: vertex,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
    }));
    this.mesh.renderOrder = 5;
    this.mesh.frustumCulled = false;
  }

  /** The fog canvas was redrawn, or switched on or off. */
  refresh(enabled) {
    this.texture.needsUpdate = true;
    this.on.value = enabled ? 1 : 0;
    this.mesh.visible = enabled;
  }
}
