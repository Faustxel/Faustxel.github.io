/**
 * GLSL for the relief model.
 *
 * Two dials drive the 2D → 3D metamorphosis:
 *   uRise   0 → 1  heights grow out of the flat map
 *   uStyle  0 → 1  the illustration gives way to sculpted, lit ground
 * At uRise = uStyle = 0 the terrain renders exactly like the 2D map image,
 * which is what lets the two views hand over without a visible cut.
 */

const NOISE = /* glsl */ `
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float a = 0.0, w = 0.5;
    for (int i = 0; i < 4; i++) { a += w * vnoise(p); p *= 2.03; w *= 0.5; }
    return a;
  }
`;

const POLITICAL = /* glsl */ `
  uniform sampler2D uBorders;
  uniform sampler2D uHighlight;
  uniform float uOverlay;
  uniform float uHoverA, uPrevA, uSelA;
  uniform vec3 uHoverCol, uPrevCol, uSelCol;

  // A crisp line along the 0.5 contour of a soft mask, ~2px on screen at any zoom.
  float contour(float m) {
    float w = fwidth(m) + 1e-4;
    return 1.0 - smoothstep(w * 0.8, w * 2.2, abs(m - 0.5));
  }

  // Borders in faint ink; hovered, fading and selected territories tinted
  // inside and traced along their edge in the territory's own colour.
  vec3 political(vec3 col, vec2 uv) {
    float border = texture2D(uBorders, uv).r;
    col = mix(col, vec3(0.2, 0.12, 0.08), border * 0.6 * uOverlay);
    vec4 hl = texture2D(uHighlight, uv);
    col = mix(col, col * 1.08 + uPrevCol * 0.12, hl.g * uPrevA * uOverlay);
    col = mix(col, uPrevCol, contour(hl.g) * uPrevA * 0.9 * uOverlay);
    col = mix(col, col * 1.06 + uSelCol * 0.14, hl.b * uSelA * uOverlay);
    col = mix(col, uSelCol, contour(hl.b) * uSelA * uOverlay);
    col = mix(col, col * 1.1 + uHoverCol * 0.16, hl.r * uHoverA * uOverlay);
    col = mix(col, uHoverCol, contour(hl.r) * uHoverA * 0.95 * uOverlay);
    return col;
  }
`;

export const terrainVertex = /* glsl */ `
  uniform sampler2D uHeight;
  uniform vec2 uMapSize;
  uniform float uRise;
  attribute float aSkirt;
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec2 uv = clamp(wp.xz / uMapSize, 0.0, 1.0);
    float h = texture2D(uHeight, uv).r;
    wp.y = h * uRise - aSkirt * 30.0 * uRise;
    vUv = uv;
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const terrainFragment = /* glsl */ `
  uniform sampler2D uPaint;
  uniform sampler2D uAlbedo;
  uniform sampler2D uNormal;
  uniform sampler2D uBiome;
  uniform sampler2D uHeight;
  uniform float uRise, uStyle, uSnowLine;
  uniform vec3 uSun, uSea, uFogColor;
  uniform float uFogNear, uFogFar;
  varying vec2 vUv;
  varying vec3 vWorld;
  ${NOISE}
  ${POLITICAL}

  void main() {
    vec2 uv = vUv;
    vec3 paint = texture2D(uPaint, uv).rgb;
    vec4 nt = texture2D(uNormal, uv);
    vec3 n = normalize(nt.xyz * 2.0 - 1.0);
    float h = texture2D(uHeight, uv).r;
    vec4 bio = texture2D(uBiome, uv);
    float camDist = length(cameraPosition - vWorld);

    // Fine relief that only appears close up (progressive detail).
    float detail = (1.0 - smoothstep(60.0, 380.0, camDist)) * bio.a;
    if (detail > 0.001) {
      vec2 p = vWorld.xz * 0.32;
      float e = 0.2;
      float c0 = fbm(p), cx = fbm(p + vec2(e, 0.0)), cz = fbm(p + vec2(0.0, e));
      float k = (0.25 + 0.6 * bio.g + 0.3 * bio.r) * detail;
      n = normalize(n + vec3(-(cx - c0) / e, 0.0, -(cz - c0) / e) * k);
    }
    n = normalize(mix(vec3(0.0, 1.0, 0.0), n, uRise));
    float slope = 1.0 - n.y;

    // ---- ground colour: the map's own colours, sculpted ----
    vec3 alb = texture2D(uAlbedo, uv).rgb;
    alb *= 0.94 + 0.12 * fbm(vWorld.xz * 0.045);
    alb = mix(alb, vec3(0.19, 0.26, 0.11), bio.b * 0.55);                       // woodland
    float rockAmt = smoothstep(0.16, 0.5, slope + bio.g * 0.22) * (0.3 + 0.7 * bio.g);
    vec3 rock = mix(vec3(0.50, 0.44, 0.37), vec3(0.70, 0.64, 0.56), fbm(vWorld.xz * 0.09));
    alb = mix(alb, rock, rockAmt);
    float snow = smoothstep(uSnowLine - 8.0, uSnowLine + 6.0, h + (fbm(vWorld.xz * 0.05) - 0.5) * 18.0)
               * (1.0 - smoothstep(0.55, 0.9, slope));
    alb = mix(alb, vec3(0.93, 0.94, 0.96), snow);
    vec3 seabed = mix(vec3(0.64, 0.6, 0.47), vec3(0.2, 0.28, 0.31), smoothstep(0.0, 22.0, -h));
    alb = mix(alb, seabed, smoothstep(0.6, -1.2, h));

    // ---- light ----
    float diff = max(dot(n, uSun), 0.0);
    float shade = mix(1.0, nt.a, uRise);
    float sky = 0.55 + 0.45 * n.y;
    vec3 lit = alb * (0.4 * sky + 0.82 * diff * shade + 0.12 * bio.g);
    lit *= mix(vec3(0.84, 0.89, 1.0), vec3(1.05, 1.0, 0.93), clamp(diff * shade * 1.4, 0.0, 1.0));

    vec3 col = mix(paint, lit, uStyle);

    // ---- political geography ----
    col = political(col, uv);

    // ---- air ----
    float fog = smoothstep(uFogNear, uFogFar, camDist) * 0.5 * uStyle;
    col = mix(col, uFogColor, fog);

    // While flat, fade the edges into the sea exactly as the 2D page does.
    vec2 e = clamp(min(uv, 1.0 - uv) / 0.05, 0.0, 1.0);
    col = mix(uSea, col, mix(e.x * e.y, 1.0, uStyle));
    gl_FragColor = vec4(col, 1.0);
  }
`;

export const waterVertex = /* glsl */ `
  uniform vec2 uMapSize;
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vUv = wp.xz / uMapSize;
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const waterFragment = /* glsl */ `
  uniform sampler2D uHeight;
  uniform sampler2D uPaint;
  uniform float uRise, uStyle, uTime;
  uniform vec3 uSun, uFogColor;
  uniform float uFogNear, uFogFar;
  varying vec2 vUv;
  varying vec3 vWorld;
  ${NOISE}
  ${POLITICAL}
  void main() {
    float h = texture2D(uHeight, vUv).r * uRise;
    float depth = max(-h, 0.0);
    float wet = smoothstep(0.0, 0.9, depth);
    if (wet <= 0.001) discard;

    vec3 shallow = vec3(0.38, 0.58, 0.58);
    vec3 deep = vec3(0.15, 0.24, 0.29);
    vec3 col = mix(shallow, deep, smoothstep(0.5, 30.0, depth));
    // Keep the painted sea's clouded texture in open water, but not the pale
    // ink drawn on it (the compass rose): it is capped at the sea's own tone.
    vec3 paint = min(texture2D(uPaint, vUv).rgb, vec3(0.36, 0.45, 0.48));
    col = mix(col, paint * 0.85, 0.3 * smoothstep(3.0, 22.0, depth));

    vec2 p = vWorld.xz * 0.11;
    float w1 = vnoise(p + vec2(uTime * 0.05, uTime * 0.02));
    float w2 = vnoise(p * 1.9 - vec2(uTime * 0.03, uTime * 0.05));
    vec3 n = normalize(vec3((w1 - 0.5) * 0.22, 1.0, (w2 - 0.5) * 0.22));
    vec3 V = normalize(cameraPosition - vWorld);
    float fres = pow(1.0 - max(dot(n, V), 0.0), 4.0);
    float spec = pow(max(dot(reflect(-V, n), uSun), 0.0), 90.0);
    col = mix(col, vec3(0.74, 0.82, 0.85), fres * 0.35);
    col += vec3(1.0, 0.95, 0.85) * spec * 0.5;

    // A pale rim along every shore, like the inked coastline of the map.
    float foam = 1.0 - smoothstep(0.15, 1.6, depth);
    col = mix(col, vec3(0.8, 0.88, 0.88), foam * 0.5);
    // Borders run on across lakes and straits, as they do on the map.
    col = political(col, vUv);

    float camDist = length(cameraPosition - vWorld);
    col = mix(col, uFogColor, smoothstep(uFogNear, uFogFar, camDist) * 0.5);

    float alpha = wet * mix(0.55, 0.94, smoothstep(0.4, 12.0, depth));
    alpha *= smoothstep(0.08, 0.5, uStyle);
    gl_FragColor = vec4(col, alpha);
  }
`;

export const wallVertex = /* glsl */ `
  uniform sampler2D uHeight;
  uniform vec2 uMapSize;
  uniform float uRise, uBase;
  attribute float aTop;
  varying vec3 vWorld;
  varying vec3 vNormalW;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec2 uv = clamp(wp.xz / uMapSize, 0.0, 1.0);
    float h = texture2D(uHeight, uv).r * uRise;
    wp.y = aTop > 0.5 ? max(h, 0.0) : -uBase;
    vWorld = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const wallFragment = /* glsl */ `
  uniform sampler2D uHeight;
  uniform vec2 uMapSize;
  uniform float uRise, uBase;
  uniform vec3 uSun;
  varying vec3 vWorld;
  varying vec3 vNormalW;
  ${NOISE}
  void main() {
    vec2 uv = clamp(vWorld.xz / uMapSize, 0.0, 1.0);
    float ground = texture2D(uHeight, uv).r * uRise;
    vec3 col;
    if (vWorld.y > ground) {
      // Water seen through the glass side of the model.
      float d = clamp(-vWorld.y / 40.0, 0.0, 1.0);
      col = mix(vec3(0.30, 0.46, 0.5), vec3(0.12, 0.2, 0.25), d);
    } else {
      // Bands of earth and rock.
      float y = vWorld.y + fbm(vWorld.xz * 0.02 + vWorld.y * 0.01) * 10.0;
      float band = 0.5 + 0.5 * sin(y * 0.45);
      col = mix(vec3(0.30, 0.23, 0.17), vec3(0.44, 0.35, 0.26), band);
      col = mix(col, vec3(0.2, 0.16, 0.13), smoothstep(-10.0, -uBase, vWorld.y) * 0.6);
      col = mix(vec3(0.36, 0.42, 0.22), col, smoothstep(0.0, 2.5, ground - vWorld.y)); // turf lip
    }
    float l = 0.5 + 0.5 * max(dot(vNormalW, uSun), 0.0);
    // A thin gilt rim where the model meets its base.
    float rim = 1.0 - smoothstep(0.0, 1.5, vWorld.y + uBase);
    col = mix(col * l, vec3(0.62, 0.5, 0.3), rim);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export const shadowFragment = /* glsl */ `
  uniform float uStyle;
  varying vec2 vUv;
  void main() {
    vec2 d = (vUv - 0.5) * 2.0;
    float a = 1.0 - smoothstep(0.55, 1.0, length(d * vec2(0.92, 1.0)));
    gl_FragColor = vec4(0.04, 0.06, 0.07, a * 0.45 * uStyle);
  }
`;

export const shadowVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
