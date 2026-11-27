import * as THREE from 'three';
import { mulberry32 } from './util.js';

const SIZE = 512;
const texCache = new Map();

/**
 * Sky / ambient / environment light as specular light. three.js sky and ambient lights only add diffuse light, so a metal (no
 * diffuse response) ignored them. A fill set holds the linear radiance of all enabled fill lights (intensity / PI, the same
 * brightness a matte surface gets); every material of the engine that owns the set adds it to its indirect specular radiance, so
 * "sky / ambient / environment light up = the logo gets brighter" holds for metals, glass and plastics alike. This is deliberate:
 * these lights lighten every material including metals, on top of `environment.intensity` reflections.
 * Each Engine owns one set (see `createFill`), so the main viewport, thumbnails and swatches never leak fill into each other.
 * All zero (no effect, identical frames) while no fill light is on.
 */
export function createFill() {
  const vecs = () => ({ value: Array.from({ length: DISC_MAX }, () => new THREE.Vector3()) });
  return {
    sky: { value: new THREE.Vector3() }, ground: { value: new THREE.Vector3() }, amb: { value: new THREE.Vector3() },
    disc: { n: { value: 0 }, pos: vecs(), hw: vecs(), hh: vecs(), col: vecs() },
  };
}

/** Most disc-shaped area lights lit at the same time (the rest are ignored). */
export const DISC_MAX = 4;

/** Zero a fill set (start of every light update, and whenever the lights are hidden). */
export function clearFill(fill) {
  fill.sky.value.set(0, 0, 0);
  fill.ground.value.set(0, 0, 0);
  fill.amb.value.set(0, 0, 0);
  fill.disc.n.value = 0;
}

/**
 * Add one disc-shaped area light to a fill set. three.js has no disc light, so the materials integrate a 16-sided polygon of
 * the same area themselves (see DISC_SHADER). Vectors are in world space.
 * @param {ReturnType<typeof createFill>} fill
 * @param {THREE.Vector3} pos centre
 * @param {THREE.Vector3} hw half width: centre to the right end of the horizontal axis
 * @param {THREE.Vector3} hh half height: centre to the top end of the vertical axis
 * @param {THREE.Color} color linear light colour
 * @param {number} scale intensity (radiance = colour x intensity, like a rectangle light)
 */
export function addDisc(fill, pos, hw, hh, color, scale) {
  const i = fill.disc.n.value;
  if (i >= DISC_MAX) return;
  fill.disc.pos.value[i].copy(pos);
  fill.disc.hw.value[i].copy(hw);
  fill.disc.hh.value[i].copy(hh);
  fill.disc.col.value[i].set(color.r * scale, color.g * scale, color.b * scale);
  fill.disc.n.value = i + 1;
}

/**
 * Add one fill light's radiance to a fill set.
 * @param {ReturnType<typeof createFill>} fill
 * @param {'sky'|'ambient'} type
 * @param {THREE.Color} color linear colour (sky colour for a sky light)
 * @param {THREE.Color} [ground] linear lower-hemisphere colour of a sky light
 * @param {number} intensity light intensity
 */
export function addFill(fill, type, color, ground, intensity) {
  const k = intensity / Math.PI;
  if (type === 'sky') {
    fill.sky.value.x += color.r * k; fill.sky.value.y += color.g * k; fill.sky.value.z += color.b * k;
    fill.ground.value.x += ground.r * k; fill.ground.value.y += ground.g * k; fill.ground.value.z += ground.b * k;
  } else {
    fill.amb.value.x += color.r * k; fill.amb.value.y += color.g * k; fill.amb.value.z += color.b * k;
  }
}

/**
 * Disc area light. The light is an ellipse with semi-axes `hw` and `hh`, integrated as a 16-sided polygon with the same linearly
 * transformed cosines (LTC) code three.js uses for rectangle lights, so diffuse light and glossy reflections follow the disc and
 * the highlight on a glossy surface is round. The polygon is scaled by DISC_SCALE = sqrt(PI / (8 sin(2 PI / 16))) so its area equals
 * the ellipse area (PI hw hh), which keeps the diffuse energy of a disc equal to that of a disc-sized surface. Each disc has a
 * zero-intensity rectangle light as a carrier (LightRig), which makes three.js declare the LTC tables.
 */
const DISC_SHADER = `
#define DISC_MAX ${DISC_MAX}
#define DISC_SIDES 16
#define DISC_SCALE 1.013
uniform int uDiscN; uniform vec3 uDiscPos[ DISC_MAX ]; uniform vec3 uDiscHW[ DISC_MAX ]; uniform vec3 uDiscHH[ DISC_MAX ]; uniform vec3 uDiscCol[ DISC_MAX ];
#if NUM_RECT_AREA_LIGHTS > 0
float discFormFactor( const in vec3 N, const in vec3 V, const in vec3 P, const in mat3 mInv, const in vec3 c, const in vec3 hw, const in vec3 hh ) {
  if ( dot( cross( - hw, hh ), P - c ) < 0.0 ) return 0.0;
  vec3 T1 = normalize( V - N * dot( V, N ) );
  vec3 T2 = - cross( N, T1 );
  mat3 m = mInv * transpose( mat3( T1, T2, N ) );
  vec3 first = vec3( 0.0 ), prev = vec3( 0.0 ), ff = vec3( 0.0 );
  for ( int k = 0; k < DISC_SIDES; k ++ ) {
    float a = - 6.2831853 * float( k ) / float( DISC_SIDES );
    vec3 p = normalize( m * ( c + DISC_SCALE * ( hw * cos( a ) + hh * sin( a ) ) - P ) );
    if ( k == 0 ) first = p; else ff += LTC_EdgeVectorFormFactor( prev, p );
    prev = p;
  }
  ff += LTC_EdgeVectorFormFactor( prev, first );
  return LTC_ClippedSphereFormFactor( ff );
}
#endif
`;

const DISC_LIGHT = `
#if NUM_RECT_AREA_LIGHTS > 0
for ( int di = 0; di < DISC_MAX; di ++ ) {
  if ( di >= uDiscN ) break;
  vec3 dc = ( viewMatrix * vec4( uDiscPos[ di ], 1.0 ) ).xyz;
  vec3 dhw = mat3( viewMatrix ) * uDiscHW[ di ];
  vec3 dhh = mat3( viewMatrix ) * uDiscHH[ di ];
  vec2 duv = LTC_Uv( geometryNormal, geometryViewDir, material.roughness );
  vec4 dt1 = texture2D( ltc_1, duv );
  vec4 dt2 = texture2D( ltc_2, duv );
  mat3 dInv = mat3( vec3( dt1.x, 0, dt1.y ), vec3( 0, 1, 0 ), vec3( dt1.z, 0, dt1.w ) );
  vec3 dFresnel = material.specularColorBlended * dt2.x + ( material.specularF90 - material.specularColorBlended ) * dt2.y;
  reflectedLight.directSpecular += uDiscCol[ di ] * dFresnel * discFormFactor( geometryNormal, geometryViewDir, geometryPosition, dInv, dc, dhw, dhh );
  reflectedLight.directDiffuse += uDiscCol[ di ] * material.diffuseContribution * discFormFactor( geometryNormal, geometryViewDir, geometryPosition, mat3( 1.0 ), dc, dhw, dhh );
  #ifdef USE_CLEARCOAT
    vec2 dcuv = LTC_Uv( geometryClearcoatNormal, geometryViewDir, material.clearcoatRoughness );
    vec4 dct1 = texture2D( ltc_1, dcuv );
    vec4 dct2 = texture2D( ltc_2, dcuv );
    mat3 dcInv = mat3( vec3( dct1.x, 0, dct1.y ), vec3( 0, 1, 0 ), vec3( dct1.z, 0, dct1.w ) );
    vec3 dcFresnel = material.clearcoatF0 * dct2.x + ( material.clearcoatF90 - material.clearcoatF0 ) * dct2.y;
    clearcoatSpecularDirect += uDiscCol[ di ] * dcFresnel * discFormFactor( geometryClearcoatNormal, geometryViewDir, geometryPosition, dcInv, dc, dhw, dhh );
  #endif
}
#endif
`;

const FILL_PARS = `uniform vec3 uFillSky; uniform vec3 uFillGround; uniform vec3 uFillAmb;\n${DISC_SHADER}`;
const FILL_RADIANCE = `
#if defined( RE_IndirectSpecular )
{
  vec3 fillR = normalize( mix( reflect( - geometryViewDir, geometryNormal ), geometryNormal, material.roughness * material.roughness ) );
  vec3 fillW = inverseTransformDirection( fillR, viewMatrix );
  vec3 fill = uFillAmb + mix( uFillGround, uFillSky, 0.5 + 0.5 * fillW.y );
  #ifdef USE_LIGHT_PROBES
    fill += max( shGetIrradianceAt( fillW, lightProbe ), vec3( 0.0 ) ) * RECIPROCAL_PI;
  #endif
  radiance += fill;
  #ifdef USE_CLEARCOAT
    clearcoatRadiance += fill;
  #endif
}
#endif
${DISC_LIGHT}
#include <lights_fragment_end>`;

/** Hook the fill-light radiance into a physical material's shader (the light probe of the environment light joins in). */
function patchFill(shader, fill) {
  shader.uniforms.uFillSky = fill.sky;
  shader.uniforms.uFillGround = fill.ground;
  shader.uniforms.uFillAmb = fill.amb;
  shader.uniforms.uDiscN = fill.disc.n;
  shader.uniforms.uDiscPos = fill.disc.pos;
  shader.uniforms.uDiscHW = fill.disc.hw;
  shader.uniforms.uDiscHH = fill.disc.hh;
  shader.uniforms.uDiscCol = fill.disc.col;
  shader.fragmentShader = shader.fragmentShader
    .replace('void main() {', `${FILL_PARS}void main() {`)
    .replace('#include <lights_fragment_end>', FILL_RADIANCE);
}

/** Per-material emission controls kept in `overrides` next to `emissive` / `emissiveIntensity` (see emission.js). */
export const EMISSION_DEFAULTS = { glow: 0, glowRadius: 0.5, flicker: 0, flickerRate: 9, pulse: 0, pulseRate: 0.5, emitLight: true };

/** Periodic 2-D value noise lattice generator. Returns f(x,y) in [0,1] tiling every (px,py) cells. */
function lattice(seed, px, py) {
  const r = mulberry32(seed);
  const g = new Float32Array(px * py);
  for (let i = 0; i < g.length; i++) g[i] = r();
  const at = (x, y) => g[(((y % py) + py) % py) * px + (((x % px) + px) % px)];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    return (at(xi, yi) * (1 - u) + at(xi + 1, yi) * u) * (1 - v) + (at(xi, yi + 1) * (1 - u) + at(xi + 1, yi + 1) * u) * v;
  };
}

/** Fractal noise, seamless over the unit square: freqX/freqY cells per tile. */
function fbmField(seed, freqX, freqY, octaves, gain = 0.5) {
  const layers = [];
  for (let o = 0; o < octaves; o++) layers.push({ n: lattice(seed + o * 17, freqX << o, freqY << o), fx: freqX << o, fy: freqY << o, a: gain ** o });
  const norm = layers.reduce((s, l) => s + l.a, 0);
  return (u, v) => layers.reduce((s, l) => s + l.n(u * l.fx, v * l.fy) * l.a, 0) / norm;
}

function fill(fn, srgb = false) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const c = fn(x / SIZE, y / SIZE);
      const i = (y * SIZE + x) * 4;
      if (typeof c === 'number') data[i] = data[i + 1] = data[i + 2] = Math.max(0, Math.min(255, c * 255));
      else { data[i] = c[0] * 255; data[i + 1] = c[1] * 255; data[i + 2] = c[2] * 255; }
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Periodic worley (cellular) distance field: dents for hammered metal. */
function worley(seed, n) {
  const r = mulberry32(seed);
  const pts = Array.from({ length: n * n }, () => [r(), r()]);
  return (u, v) => {
    const x = u * n, y = v * n, xi = Math.floor(x), yi = Math.floor(y);
    let best = 9;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cx = xi + i, cy = yi + j;
        const p = pts[(((cy % n) + n) % n) * n + (((cx % n) + n) % n)];
        best = Math.min(best, Math.hypot(cx + p[0] - x, cy + p[1] - y));
      }
    }
    return Math.min(1, best);
  };
}

/** Procedural map generators; each returns a THREE.DataTexture. Cached per name. */
const MAPS = {
  /** Hammered dents: soft cellular pits with fine grain. */
  hammered: () => { const w = worley(81, 9), g = fbmField(82, 48, 48, 2, 0.5); return fill((u, v) => 0.8 * (1 - w(u, v)) ** 0.8 + 0.2 * g(u, v)); },
  /** Directional brushing streaks along U. */
  brushed: () => { const a = fbmField(11, 1, 256, 2, 0.6), b = fbmField(12, 4, 512, 1, 0.5); return fill((u, v) => 0.35 + 0.65 * (0.6 * a(u, v) + 0.4 * b(u, v))); },
  /** Very fine, soft brushing along U for satin metals: many thin low-contrast streaks. */
  brushedFine: () => { const a = fbmField(15, 2, 480, 1, 0.5), b = fbmField(16, 8, 512, 1, 0.5); return fill((u, v) => 0.62 + 0.38 * (0.55 * a(u, v) + 0.45 * b(u, v))); },
  fine: () => { const f = fbmField(21, 128, 128, 2, 0.5); return fill((u, v) => f(u, v)); },
  cloudy: () => { const f = fbmField(31, 4, 4, 5, 0.55); return fill((u, v) => f(u, v)); },
  /** Stone relief: broad undulation, chisel streaks at two angles, pitting and fine grain. */
  stone: () => {
    const broad = fbmField(41, 5, 5, 5, 0.6), grain = fbmField(42, 96, 96, 2, 0.5), pits = worley(44, 26), pits2 = worley(45, 61);
    const chiselA = fbmField(46, 3, 90, 2, 0.5), chiselB = fbmField(47, 70, 4, 2, 0.5);
    return fill((u, v) => {
      const pit = (1 - sstep(0.12, 0.32, pits(u, v))) * 0.5 + (1 - sstep(0.1, 0.26, pits2(u, v))) * 0.3;
      const ch = 0.5 * chiselA(u, v) * sstep(0.45, 0.7, broad(u, v)) + 0.5 * chiselB(u, v) * (1 - sstep(0.3, 0.55, broad(u, v)));
      return Math.max(0, 0.45 * broad(u, v) + 0.2 * grain(u, v) + 0.42 * ch + 0.1 - pit * 0.33);
    });
  },
  stoneColor: () => {
    const f = fbmField(43, 5, 5, 5, 0.55), g = fbmField(48, 40, 40, 3, 0.5), pits = worley(44, 26), vein = fbmField(49, 3, 3, 4, 0.6);
    return fill((u, v) => {
      const base = mix3([0.30, 0.30, 0.30], [0.56, 0.55, 0.53], f(u, v) * 0.7 + g(u, v) * 0.3);
      const dark = 1 - 0.45 * (1 - sstep(0.12, 0.3, pits(u, v)));
      const streak = 1 - 0.18 * (1 - sstep(0, 0.05, Math.abs(vein(u, v) - 0.5)));
      return [base[0] * dark * streak, base[1] * dark * streak, base[2] * dark * streak * 1.02];
    }, true);
  },
  rustColor: () => {
    const a = fbmField(51, 4, 4, 6, 0.58), b = fbmField(52, 12, 12, 4, 0.5);
    return fill((u, v) => {
      const m = sstep(0.38, 0.62, a(u, v)), s = b(u, v);
      return mix3(mix3([0.14, 0.07, 0.04], [0.45, 0.18, 0.06], s), [0.62, 0.30, 0.10], m);
    }, true);
  },
  /** Cold desaturated rust with dark wet patches. */
  wetRustColor: () => {
    const a = fbmField(51, 4, 4, 6, 0.58), b = fbmField(52, 12, 12, 4, 0.5), w = fbmField(53, 3, 3, 4, 0.6);
    return fill((u, v) => {
      const m = sstep(0.4, 0.62, a(u, v)), s = b(u, v);
      const rust = mix3(mix3([0.07, 0.06, 0.06], [0.24, 0.17, 0.15], s), [0.34, 0.24, 0.19], m);
      const wet = 1 - 0.7 * sstep(0.48, 0.58, w(u, v));
      return [rust[0] * wet, rust[1] * wet, rust[2] * wet * 1.08];
    }, true);
  },
  wetRustRough: () => { const a = fbmField(51, 4, 4, 6, 0.58), w = fbmField(53, 3, 3, 4, 0.6); return fill((u, v) => (0.55 + 0.4 * sstep(0.35, 0.65, a(u, v))) * (1 - 0.8 * sstep(0.48, 0.58, w(u, v)))); },
  rustRough: () => { const a = fbmField(51, 4, 4, 6, 0.58); return fill((u, v) => 0.55 + 0.45 * sstep(0.35, 0.65, a(u, v))); },
  patinaColor: () => {
    const a = fbmField(61, 5, 5, 5, 0.58), b = fbmField(62, 24, 24, 3, 0.5);
    return fill((u, v) => {
      const m = sstep(0.45, 0.6, a(u, v) * 0.8 + b(u, v) * 0.3);
      return mix3([0.42, 0.24, 0.10], [0.16, 0.45, 0.38], m);
    }, true);
  },
  patinaRough: () => { const a = fbmField(61, 5, 5, 5, 0.58); const b = fbmField(62, 24, 24, 3, 0.5); return fill((u, v) => 0.3 + 0.55 * sstep(0.45, 0.6, a(u, v) * 0.8 + b(u, v) * 0.3)); },
  /** Weathered stone relief: patchy, clustered, domain-warped pitting of mixed size; never a regular lattice. */
  stoneWeathered: () => {
    const broad = fbmField(141, 5, 5, 5, 0.6), grain = fbmField(142, 96, 96, 2, 0.5), warp = fbmField(143, 6, 6, 3, 0.55);
    const patch = fbmField(144, 3, 3, 4, 0.6), p1 = worley(145, 17), p2 = worley(146, 43), p3 = worley(147, 7);
    const chiselA = fbmField(148, 3, 90, 2, 0.5), chiselB = fbmField(149, 70, 4, 2, 0.5);
    return fill((u, v) => {
      const wu = u + (warp(u, v) - 0.5) * 0.18, wv = v + (warp(v + 0.37, u + 0.11) - 0.5) * 0.18;
      const cluster = sstep(0.4, 0.66, patch(u, v));
      const pit = cluster * ((1 - sstep(0.1, 0.34, p1(wu, wv))) * 0.55 + (1 - sstep(0.08, 0.26, p2(wu, wv))) * 0.35) + (1 - sstep(0.05, 0.16, p3(wu, wv))) * 0.35 * sstep(0.55, 0.75, patch(v, u));
      const ch = 0.5 * chiselA(u, v) * sstep(0.45, 0.7, broad(u, v)) + 0.5 * chiselB(u, v) * (1 - sstep(0.3, 0.55, broad(u, v)));
      return Math.max(0, 0.45 * broad(u, v) + 0.2 * grain(u, v) + 0.42 * ch + 0.12 - pit * 0.4);
    });
  },
  stoneWeatheredColor: () => {
    const f = fbmField(150, 5, 5, 5, 0.55), g = fbmField(151, 40, 40, 3, 0.5), patch = fbmField(144, 3, 3, 4, 0.6), vein = fbmField(152, 3, 3, 4, 0.6), stain = fbmField(153, 4, 4, 5, 0.6);
    return fill((u, v) => {
      const base = mix3([0.34, 0.33, 0.32], [0.62, 0.6, 0.57], f(u, v) * 0.7 + g(u, v) * 0.3);
      const dark = 1 - 0.3 * sstep(0.4, 0.66, patch(u, v));
      const streak = 1 - 0.16 * (1 - sstep(0, 0.05, Math.abs(vein(u, v) - 0.5)));
      const warm = sstep(0.5, 0.75, stain(u, v));
      const k = dark * streak;
      return [base[0] * k * (1 + 0.1 * warm), base[1] * k * (1 + 0.02 * warm), base[2] * k * (1 - 0.1 * warm)];
    }, true);
  },
  /** Oxidised iron on cold blue-black steel: sharp orange-red rust blooms, not brown mud. */
  coldRustColor: () => {
    const a = fbmField(161, 7, 7, 6, 0.6), b = fbmField(162, 18, 18, 4, 0.5), w = fbmField(163, 3, 3, 4, 0.6);
    return fill((u, v) => {
      const m = sstep(0.5, 0.64, a(u, v)), s = b(u, v);
      const steel = mix3([0.07, 0.08, 0.1], [0.2, 0.22, 0.27], s);
      const rust = mix3([0.2, 0.07, 0.035], [0.46, 0.17, 0.07], s);
      const c = mix3(steel, rust, m);
      const wet = 1 - 0.55 * sstep(0.5, 0.6, w(u, v));
      return [c[0] * wet, c[1] * wet, c[2] * wet];
    }, true);
  },
  coldRustRough: () => { const a = fbmField(161, 7, 7, 6, 0.6); return fill((u, v) => 0.35 + 0.55 * sstep(0.5, 0.66, a(u, v))); },
  moltenColor: () => {
    const a = fbmField(71, 4, 4, 6, 0.6);
    return fill((u, v) => {
      const x = a(u, v), crack = 1 - sstep(0.0, 0.07, Math.abs(x - 0.5));
      return mix3([0.03, 0.02, 0.02], [1.0, 0.42, 0.05], crack);
    }, true);
  },
  moltenEmissive: () => {
    const a = fbmField(71, 4, 4, 6, 0.6);
    return fill((u, v) => { const crack = 1 - sstep(0.0, 0.09, Math.abs(a(u, v) - 0.5)); return mix3([0, 0, 0], [1.0, 0.38, 0.04], crack); }, true);
  },
};

function map(name) {
  if (!texCache.has(name)) texCache.set(name, MAPS[name]());
  return texCache.get(name);
}

function repeated(name, x, y) {
  const k = `${name}@${x}x${y}`;
  if (!texCache.has(k)) {
    const c = map(name).clone();
    c.repeat.set(x, y);
    c.needsUpdate = true;
    texCache.set(k, c);
  }
  return texCache.get(k);
}

/**
 * Fake glass for a transparent background (real transmission needs something behind the glass to refract).
 * The view ray is bent through the surface normal (IOR, per-channel dispersion) and used to look up the environment,
 * tinted by an absorption term that grows with path length (thickness / angle). Reflections come from the standard
 * physical lighting; a Fresnel rim lights the bevels. The result is written as premultiplied light with its own alpha,
 * so highlights and refracted bevels stay bright over any footage while the clear body stays mostly see-through.
 */
const GLASS_DEFAULTS = { opacity: 0.2, ior: 1.52, thickness: 1, dispersion: 0.025, absorb: 1.4, transmit: 0.7, body: 0.5, edge: 0.9, edgeColor: '#d8f2ff', edgePower: 2.4 };

const GLASS_PARS = `
uniform vec4 uGlassA; uniform vec4 uGlassB; uniform vec3 uGlassTint; uniform vec4 uGlassEdge;
vec3 glassEnv(vec3 viewDir, vec3 n, float eta, float lod, float thick){
  vec3 r = refract(-viewDir, n, eta);
  if(dot(r, r) < 1e-4) r = reflect(-viewDir, n);
  vec3 d = normalize(mix(-viewDir, r, thick));
  #ifdef ENVMAP_TYPE_PMREM
    return textureLod(envMap, envMapRotation * transformDirectionByInverseViewMatrix(d, viewMatrix), lod).rgb * envMapIntensity;
  #else
    return vec3(0.0);
  #endif
}`;

const GLASS_OUT = `
{
  float gOpacity = uGlassA.x, gIor = uGlassA.y, gThick = uGlassA.z, gDisp = uGlassA.w;
  float gAbsorb = uGlassB.x, gTransmit = uGlassB.y, gBody = uGlassB.z, gEdge = uGlassB.w;
  vec3 gV = normalize(vViewPosition);
  float gNoV = saturate(dot(normal, gV));
  float gF0 = pow((gIor - 1.0) / (gIor + 1.0), 2.0);
  float gF = gF0 + (1.0 - gF0) * pow(1.0 - gNoV, 5.0);
  float gEta = 1.0 / gIor;
  float gLod = roughnessToMip(roughnessFactor);
  vec3 gRefr = vec3(
    glassEnv(gV, normal, gEta + gDisp, gLod, gThick).r,
    glassEnv(gV, normal, gEta, gLod, gThick).g,
    glassEnv(gV, normal, gEta - gDisp, gLod, gThick).b);
  vec3 gAbs = exp(-(1.0 - uGlassTint) * gAbsorb * gThick / max(gNoV, 0.25));
  gRefr *= gAbs * (1.0 - gF) * gTransmit;
  vec3 gRim = uGlassEdge.rgb * gEdge * pow(1.0 - gNoV, uGlassEdge.a);
  vec3 gLight = gRefr + gRim + totalSpecular + totalEmissiveRadiance;
  vec3 gBodyColor = uGlassTint * gBody * gOpacity;
  float gAlpha = saturate(gOpacity + gF * (1.0 - gOpacity) + max(gLight.r, max(gLight.g, gLight.b)));
  outgoingLight = (gBodyColor + gLight) * opacity;
  diffuseColor.a = gAlpha * opacity;
}
#include <opaque_fragment>`;

function applyGlass(m, o) {
  const g = { ...GLASS_DEFAULTS, ...o };
  const tint = m.color.clone();
  const edge = new THREE.Color(g.edgeColor);
  m.color.setRGB(0, 0, 0);
  m.transparent = true;
  m.depthWrite = true;
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = m.blendSrcAlpha = THREE.OneFactor;
  m.blendDst = m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  m.userData.glass = g;
  m.userData.glassCompile = (shader) => {
    shader.uniforms.uGlassA = { value: new THREE.Vector4(g.opacity, g.ior, g.thickness, g.dispersion) };
    shader.uniforms.uGlassB = { value: new THREE.Vector4(g.absorb, g.transmit, g.body, g.edge) };
    shader.uniforms.uGlassTint = { value: tint };
    shader.uniforms.uGlassEdge = { value: new THREE.Vector4(edge.r, edge.g, edge.b, g.edgePower) };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${GLASS_PARS}
void main() {`)
      .replace('#include <opaque_fragment>', GLASS_OUT);
  };
}

const GOLD = '#ffc766';

/**
 * Library definitions: material parameters plus procedural map names. `maps` entries are
 * { slot: [mapName, repeatX, repeatY] }.
 * @type {Object<string,{label:string, params:Object, maps?:Object, glass?:Object}>}
 */
export const MATERIAL_LIBRARY = {
  'cut-metal': { label: 'Cut Metal', params: { color: '#25272b', metalness: 0.8, roughness: 0.55 } },
  'beaten-bronze': { label: 'Beaten Bronze', params: { color: '#c88a4a', metalness: 1, roughness: 0.44, bumpScale: 0.45 }, maps: { roughnessMap: ['hammered', 2, 2], bumpMap: ['hammered', 2, 2] } },
  'aged-gold': { label: 'Aged Gold', params: { color: '#d2a24a', metalness: 1, roughness: 0.34, bumpScale: 0.1 }, maps: { roughnessMap: ['cloudy', 2, 2], bumpMap: ['fine', 3, 3] } },
  titanium: { label: 'Titanium', params: { color: '#9aa1ab', metalness: 1, roughness: 0.26, anisotropy: 0.7, bumpScale: 0.1 }, maps: { roughnessMap: ['brushed', 1.5, 1.5], bumpMap: ['brushed', 1.5, 1.5] } },
  'rose-gold': { label: 'Rose Gold', params: { color: '#e6a08e', metalness: 1, roughness: 0.13 }, maps: { roughnessMap: ['fine', 3, 3] } },
  ceramic: { label: 'Ceramic', params: { color: '#e9e5dc', metalness: 0, roughness: 0.3, clearcoat: 0.45, clearcoatRoughness: 0.18, bumpScale: 0.05 }, maps: { bumpMap: ['fine', 3, 3] } },
  'soft-clay': { label: 'Soft Clay', params: { color: '#e6c3c3', metalness: 0, roughness: 0.78, sheen: 0.5, sheenColor: '#ffffff', sheenRoughness: 0.6, bumpScale: 0.12 }, maps: { bumpMap: ['fine', 3, 3] } },
  'black-matte': { label: 'Black Matte', params: { color: '#09090b', metalness: 0, roughness: 0.5, sheen: 0.4, sheenColor: '#3a3a42', sheenRoughness: 0.5 } },
  'forged-iron': { label: 'Forged Iron', params: { color: '#3a3b40', metalness: 0.9, roughness: 0.5, bumpScale: 0.35 }, maps: { roughnessMap: ['hammered', 2, 2], bumpMap: ['hammered', 2, 2] } },
  'clay-gray': { label: 'Clay Gray', params: { color: '#8d8d8f', roughness: 0.72, metalness: 0 } },
  'polished-gold': { label: 'Polished Gold', params: { color: GOLD, metalness: 1, roughness: 0.14 }, maps: { roughnessMap: ['fine', 3, 3] } },
  'brushed-gold': { label: 'Brushed Gold', params: { color: GOLD, metalness: 1, roughness: 0.34, anisotropy: 0.75, bumpScale: 0.12 }, maps: { roughnessMap: ['brushed', 1.5, 1.5], bumpMap: ['brushed', 1.5, 1.5] } },
  'satin-gold-fine': { label: 'Satin Gold Fine', params: { color: GOLD, metalness: 1, roughness: 0.4, anisotropy: 0.35, bumpScale: 0.03 }, maps: { roughnessMap: ['brushedFine', 3, 3], bumpMap: ['brushedFine', 3, 3] } },
  'brushed-steel': { label: 'Brushed Steel', params: { color: '#c7cbd1', metalness: 1, roughness: 0.36, anisotropy: 0.8, bumpScale: 0.12 }, maps: { roughnessMap: ['brushed', 1.5, 1.5], bumpMap: ['brushed', 1.5, 1.5] } },
  chrome: { label: 'Chrome', params: { color: '#ffffff', metalness: 1, roughness: 0.03 } },
  'clear-glass': { label: 'Clear Glass', params: { color: '#bfe3ee', metalness: 0, roughness: 0.02, ior: 1.52, specularIntensity: 1 }, glass: { opacity: 0.16, thickness: 1.1, dispersion: 0.03, edge: 1 } },
  'black-glass': { label: 'Black Glass', params: { color: '#050608', metalness: 0, roughness: 0.03, ior: 1.55, specularIntensity: 1 }, glass: { opacity: 0.9, thickness: 0.5, dispersion: 0.008, absorb: 2.5, transmit: 0.25, body: 0.15, edge: 0.18, edgeColor: '#9fb4c4', edgePower: 3.2 } },
  'frosted-glass': { label: 'Frosted Glass', params: { color: '#c3dde8', metalness: 0, roughness: 0.38, ior: 1.5, specularIntensity: 1, bumpScale: 0.05 }, maps: { bumpMap: ['fine', 4, 4] }, glass: { opacity: 0.36, thickness: 0.8, dispersion: 0.012, absorb: 1, transmit: 0.9, body: 0.8, edge: 0.55, edgePower: 2 } },
  'candy-plastic': { label: 'Candy Plastic', params: { color: '#d3123b', metalness: 0, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.05, sheen: 0.4, sheenColor: '#ff6f8c' } },
  'carved-stone': { label: 'Carved Stone', params: { color: '#ffffff', metalness: 0, roughness: 0.95, bumpScale: 3.2 }, maps: { map: ['stoneColor', 2, 2], bumpMap: ['stone', 2, 2], roughnessMap: ['cloudy', 2, 2] } },
  'rusted-iron': { label: 'Rusted Iron', params: { color: '#ffffff', metalness: 0.55, roughness: 1, bumpScale: 1.2 }, maps: { map: ['rustColor', 2, 2], roughnessMap: ['rustRough', 2, 2], bumpMap: ['stone', 2, 2] } },
  'wet-rust': { label: 'Wet Rust', params: { color: '#ffffff', metalness: 0.5, roughness: 1, bumpScale: 1.4 }, maps: { map: ['wetRustColor', 2, 2], roughnessMap: ['wetRustRough', 2, 2], bumpMap: ['stone', 2, 2] } },
  'bronze-patina': { label: 'Bronze Patina', params: { color: '#ffffff', metalness: 0.75, roughness: 1, bumpScale: 0.6 }, maps: { map: ['patinaColor', 2, 2], roughnessMap: ['patinaRough', 2, 2], bumpMap: ['cloudy', 2, 2] } },
  'weathered-stone': { label: 'Weathered Stone', params: { color: '#ffffff', metalness: 0, roughness: 0.95, bumpScale: 3.2 }, maps: { map: ['stoneWeatheredColor', 2, 2], bumpMap: ['stoneWeathered', 2, 2], roughnessMap: ['cloudy', 2, 2] } },
  'cold-rust': { label: 'Cold Rust', params: { color: '#ffffff', metalness: 0.6, roughness: 1, bumpScale: 1.1 }, maps: { map: ['coldRustColor', 2, 2], roughnessMap: ['coldRustRough', 2, 2], bumpMap: ['stone', 2, 2] } },
  'emissive-neon': { label: 'Emissive Neon', params: { color: '#10161a', metalness: 0, roughness: 0.35, emissive: '#35e0ff', emissiveIntensity: 3.5, clearcoat: 1, clearcoatRoughness: 0.1 } },
  'matte-rubber': { label: 'Matte Rubber', params: { color: '#141414', metalness: 0, roughness: 0.9, sheen: 0.5, sheenColor: '#2a2a2a', sheenRoughness: 0.8, bumpScale: 0.25 }, maps: { bumpMap: ['fine', 3, 3] } },
  pearlescent: { label: 'Pearlescent', params: { color: '#f2eee8', metalness: 0.15, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.04, iridescence: 1, iridescenceIOR: 1.7, iridescenceThicknessRange: [180, 560], sheen: 0.6, sheenColor: '#ffe8f6' } },
  molten: { label: 'Molten', params: { color: '#ffffff', metalness: 0.2, roughness: 0.55, emissive: '#ffffff', emissiveIntensity: 2.6, bumpScale: 1.2 }, maps: { map: ['moltenColor', 2, 2], emissiveMap: ['moltenEmissive', 2, 2], bumpMap: ['stone', 2, 2] } },
};

/** Ids of all library materials. */
export const MATERIAL_IDS = Object.keys(MATERIAL_LIBRARY);

const COLOR_KEYS = new Set(['color', 'emissive', 'sheenColor', 'attenuationColor', 'specularColor']);

/**
 * Create a MeshPhysicalMaterial from a library id plus overrides.
 * Overrides may set any MeshPhysicalMaterial scalar/colour property (colours as '#rrggbb'); glass materials also take a
 * `glass` object (opacity, ior, thickness, dispersion, absorb, transmit, body, edge, edgeColor, edgePower), and their `color` is the glass tint.
 * @param {string} base library id
 * @param {Object} [overrides]
 * @param {ReturnType<typeof createFill>} [fill] the owning engine's fill-light set (a private zero set when omitted)
 * @returns {THREE.MeshPhysicalMaterial}
 */
export function createMaterial(base, overrides = {}, fill = createFill()) {
  const def = MATERIAL_LIBRARY[base] || MATERIAL_LIBRARY['clay-gray'];
  const m = new THREE.MeshPhysicalMaterial({ side: THREE.FrontSide });
  const apply = (k, v) => {
    if (v === undefined || v === null || !(k in m)) return;
    if (COLOR_KEYS.has(k)) m[k].set(v);
    else if (Array.isArray(v)) m[k] = v.slice();
    else m[k] = v;
  };
  for (const [k, v] of Object.entries(def.params)) apply(k, v);
  for (const [slot, [name, rx, ry]] of Object.entries(def.maps || {})) m[slot] = repeated(name, rx, ry);
  for (const [k, v] of Object.entries(overrides)) apply(k, v);
  if (def.glass || overrides.glass) applyGlass(m, { ...def.glass, ...overrides.glass });
  m.onBeforeCompile = (shader) => {
    patchFill(shader, fill);
    m.userData.glassCompile?.(shader);
  };
  m.customProgramCacheKey = () => (m.userData.glass ? 'logo-vanity-glass-fill' : 'logo-vanity-fill');
  if (m.opacity < 1) m.transparent = true;
  m.userData.base = base;
  m.userData.emission = { ...EMISSION_DEFAULTS };
  for (const k of Object.keys(EMISSION_DEFAULTS)) if (overrides[k] !== undefined && overrides[k] !== null) m.userData.emission[k] = overrides[k];
  return m;
}
