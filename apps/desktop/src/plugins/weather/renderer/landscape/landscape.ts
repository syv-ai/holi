// Copied from the owner's design system (design-system/code/src/atmosphere/weather-mood/landscape.ts, v3.5.0),
// where its rules and tests live; only the imports differ, and the `zoom` and `rest` options are Holi's own. Change it there first, then copy it here again.
// Weather mood: a painted, dithered landscape for the foot of a page, one scene per weather.
//   sunny    the terraces: Bali rice terraces at golden hour, a palm grove, jungle ridges and mountains in mist;
//   cloudy   the coast: a shelf of basalt columns stepping into a cold sea under a low overcast, with tide pools;
//   snowing  the Himalaya: a high valley under snow peaks in falling snow, two yaks with their fur in the wind;
//   rainy    the rainforest: a stream between mossy rocks in heavy rain, a poison frog sheltering under a leaf;
//   night    the dunes: an oryx in profile on a dune crest under a big low moon, rows of dunes in violet haze.
// Ported from the owner's five weather footers (the first after Alfi's animated footer on Inspora; lit after
// photographs of Balinese terraces, a basalt coast, yaks and prayer flags, a rainforest in the rain, and an oryx on
// the dunes, drawn as the classic silhouette against the moon).
// Rules and reasons: design-system/atmosphere/weather-mood/README.md.
//
// Three passes, two of them once:
//   bake       the whole scene ray marched into colour + depth and material info (two textures), in strips over a
//              few frames, timed on the first strip so a slow GPU bakes at a lower resolution;
//   paint      a generalized Kuwahara filter over the bake, so thin hard lines melt into brush-like patches (the
//              rainforest adds a lens focused on the frog, so all around it goes soft);
//   composite  every frame: depth parallax, the scene's motion (the terraces: rippling water with glints and flare,
//              wind over the rice; the coast: swells, whitecaps, foam over the shelf, spray, wind on the tide pools;
//              the Himalaya: fur and flags in the wind, gusts of blown snow, falling snow; the rainforest: rain in
//              curtains, splashes, rings on the stream, leaves struck by drops, a drip off the frog's leaf; the
//              dunes: stars, a shooting star, sand blowing off the crest, the oryx's tail and the grass in the wind),
//              drifting mist, sun rays, brush marks and an ordered dither on a 2px grid.
// The scene's colours are the picture's own (like a photograph's pixels). The one theme colour is the paper the
// sky melts into, read from CSS (background-color of the canvas); a dark paper dims the day into dusk.

import { prefersReducedMotion as prefersReduced } from '@/plugin-api'
import { colorBytes, watchAmbient } from './ambient'
import { BAKE_FS, COMP_FS, PAINT_FS } from './sunny-glsl'
import { COAST_BAKE_FS, COAST_COMP_FS } from './cloudy-glsl'
import { HIMALAYA_BAKE_FS, HIMALAYA_COMP_FS } from './snowing-glsl'
import { RAINY_BAKE_FS, RAINY_COMP_FS, RAINY_PAINT_FS } from './rainy-glsl'
import { NIGHT_BAKE_FS, NIGHT_COMP_FS } from './night-glsl'

export type Cleanup = () => void
type V3 = [number, number, number]

/** Which picture: the warm terraces (the default), the cold basalt coast, the snowy Himalaya, the rainforest or the
 * dunes at night. */
export type LandscapeScene = 'terraces' | 'coast' | 'himalaya' | 'rainforest' | 'dunes'
const SCENES: readonly LandscapeScene[] = ['terraces', 'coast', 'himalaya', 'rainforest', 'dunes']
/** The five weathers, each with its scene: a weather page names the weather and gets the picture for it. Night is the
 * clear night, after dark in any weather that leaves the sky open. */
export type Weather = 'sunny' | 'cloudy' | 'snowing' | 'rainy' | 'night'
export const WEATHER: Readonly<Record<Weather, LandscapeScene>> = {
  sunny: 'terraces',
  cloudy: 'coast',
  snowing: 'himalaya',
  rainy: 'rainforest',
  night: 'dunes',
}
/** The scene asked for: an explicit scene, else a weather, else the canvas's data-scene, else its data-weather, else
 * the terraces. Unknown names fall through. */
export function sceneFor(
  scene?: string,
  weather?: string,
  dataScene?: string,
  dataWeather?: string,
): LandscapeScene {
  for (const s of [
    scene,
    weather && WEATHER[weather as Weather],
    dataScene,
    dataWeather && WEATHER[dataWeather as Weather],
  ]) {
    if (s && SCENES.includes(s as LandscapeScene)) return s as LandscapeScene
  }
  return 'terraces'
}

export interface LandscapeOptions {
  /** Which scene to draw. Default: the weather's scene, else the canvas's `data-scene` or `data-weather`, else 'terraces'. */
  scene?: LandscapeScene
  /** Which weather to draw: sunny, cloudy, snowing, rainy or night (each has its scene). */
  weather?: Weather
  /** What the picture shows. Without one the canvas is decorative and hidden from assistive technology. */
  label?: string
  /** Shift near things against far ones with the scroll and the pointer. Default true; off under reduced motion. */
  parallax?: boolean
  /** Below 1, the view is widened by that much around the fitted frame: more sky above and more land to the sides,
   * the frame's foot still on the canvas's bottom edge and its middle in the middle. Default 1. (Holi's own: not in
   * the design system.) */
  zoom?: number
  /** With `zoom`, frame row `row` sits at `at` (a fraction of the canvas's height, from its top) instead of the
   * frame's foot on the bottom edge, as long as the frame still reaches that edge: where a scene's subject should
   * rest. (Holi's own.) */
  rest?: { row: number; at: number }
}

// ---- The camera, the sun and the light: pure, so they are tested --------------------------------------------------

const rad = (d: number) => (d * Math.PI) / 180
const dot = (a: readonly number[], b: readonly number[]) =>
  a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!
const fract = (x: number) => x - Math.floor(x)
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The scene is laid out in units of a 1600 × 940 frame; the canvas shows part of it, fitted by `fitScene`. */
export const FRAME = { w: 1600, h: 940 } as const
const VFOV = rad(40)
/** A camera looking down -z, pitched by `pitch` degrees, with the sun at an azimuth and elevation in degrees. */
function camera(pitch: number, sunAz: number, sunEl: number) {
  const p = rad(pitch),
    az = rad(sunAz),
    el = rad(sunEl)
  const fw: V3 = [0, Math.sin(p), -Math.cos(p)]
  const rt: V3 = [1, 0, 0]
  const up: V3 = [0, -fw[2], fw[1]]
  const sun: V3 = [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)]
  const tanH = Math.tan(VFOV / 2)
  /** Where the sun sits in frame units: the god rays and the bloom are aimed at it. */
  const sunFrame: [number, number] = [
    800 + (dot(sun, rt) / dot(sun, fw) / tanH) * 470,
    470 - (dot(sun, up) / dot(sun, fw) / tanH) * 470,
  ]
  return { fw, rt, up, sun, tanH, sunFrame }
}
/** The terraces: a low sun ahead and to the right, the eye looking a little down into the bowl. */
export const CAMERA = camera(-4.2, 12, 8.5)
/** The coast: a weaker sun further right and lower, behind cloud; the eye looks down a little more, onto the shelf. */
export const COAST_CAMERA = camera(-6, 34, 6)
/** The Himalaya: a weak sun high behind snow cloud, above and left of the frame; the eye looks almost level, up the
 * valley to the peaks. */
export const HIMALAYA_CAMERA = camera(-0.3, -28, 22)
/** The rainforest: the light comes down from high up and to the left, through the canopy; the eye, at a frog's height,
 * looks a little up, under the leaves. */
export const RAINFOREST_CAMERA = camera(2, -30, 50)
/** The dunes at night: the "sun" is the moon, low and a little right of ahead, so the oryx and the crests are lit from
 * behind; the eye looks a little up, at the crest against the sky. */
export const NIGHT_CAMERA = camera(6, 10.2, 8.1)

// The shader's hash and noise, so the camera can stand on the same ground the shader draws.
const h21 = (x: number, y: number) => {
  x = fract(x * 123.34)
  y = fract(y * 456.21)
  const d = x * (x + 45.32) + y * (y + 45.32)
  x += d
  y += d
  return fract(x * y)
}
const noise = (x: number, y: number) => {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    fx = x - ix,
    fy = y - iy,
    ux = fx * fx * (3 - 2 * fx),
    uy = fy * fy * (3 - 2 * fy)
  const a = h21(ix, iy),
    b = h21(ix + 1, iy),
    c = h21(ix, iy + 1),
    d = h21(ix + 1, iy + 1)
  return a + (b - a) * ux + (c - a + (a - b + d - c) * ux) * uy
}
const fbm = (x: number, y: number, o: number) => {
  let s = 0,
    a = 0.5,
    w = 0
  for (let i = 0; i < o; i++) {
    s += a * noise(x, y)
    w += a
    const nx = 1.6 * x - 1.2 * y + 3.1,
      ny = 1.2 * x + 1.6 * y + 3.1
    x = nx
    y = ny
    a *= 0.5
  }
  return s / w
}
/** The terrain's height near the camera: the shader's macroH, its near terms only. */
export function groundAt(x: number, z: number): number {
  const dx = x - 10,
    dz = (z + 150) * 1.2,
    r = Math.hypot(dx, dz)
  const open = smooth(0.1, 0.85, -dz / Math.max(r, 1))
  const rw =
    r + (fbm(x * 0.006, z * 0.006, 3) - 0.5) * 60 + 10 * Math.sin(Math.atan2(dz, dx) * 5 + 1)
  return (
    34 * (1 + (0.25 - 1) * open) * smooth(-30, 200, rw) -
    4 -
    16 * smooth(-260, -650, z) +
    (fbm(x * 0.012, z * 0.012, 3) - 0.5) * 5
  )
}
/** The eye stands 7m above a terrace rim, at the front of the bowl. */
export const EYE: V3 = [0, groundAt(0, 6) + 7, 6]
/** On the coast the eye stands on the shelf, a few metres above the column tops (they lie near 3m there). */
export const COAST_EYE: V3 = [0, 6.5, 6]
/** In the Himalaya the eye is given as its height above the ground under it (2.4m, a person on the trail): the shader
 * adds the valley floor, which it alone knows. */
export const HIMALAYA_EYE: V3 = [0, 2.4, 6]
/** In the rainforest the eye is 15cm above the forest floor, at the frog's height, so it sees under the leaves. */
export const RAINFOREST_EYE: V3 = [0, 0.15, 0]
/** On the dunes the eye is given as its height above the sand under it (1.3m, sitting at the foot of the near dune); the
 * shader adds the dunes. */
export const NIGHT_EYE: V3 = [0, 1.3, 0]

// Single scattering (Rayleigh, Mie, ozone), the same constants as the shader: the sun's colour and the sky's light.
const RE = 6371e3,
  RA = 6471e3,
  BR = [5.8e-6, 13.5e-6, 33.1e-6],
  BO = [0.65e-6, 1.88e-6, 0.085e-6],
  BM = 21e-6,
  HR = 8000,
  HM = 1200
const rsi = (o: number[], d: readonly number[], r: number): [number, number] => {
  const b = dot(o, d),
    c = dot(o, o) - r * r,
    q = b * b - c
  return q < 0 ? [1e9, -1e9] : [-b - Math.sqrt(q), -b + Math.sqrt(q)]
}
const optical = (pos: number[], sun: V3): [number, number] => {
  const dl = rsi(pos, sun, RA)[1] / 6
  let lR = 0,
    lM = 0
  for (let j = 0; j < 6; j++) {
    const q = pos.map((v, i) => v + sun[i]! * dl * (j + 0.5))
    const h = Math.hypot(...q) - RE
    lR += Math.exp(-h / HR) * dl
    lM += Math.exp(-h / HM) * dl
  }
  return [lR, lM]
}
const scatter = (rd: number[], sun: V3): V3 => {
  const o = [0, RE + 150, 0],
    ds = rsi(o, rd, RA)[1] / 12
  let oR = 0,
    oM = 0
  const sR = [0, 0, 0],
    sM = [0, 0, 0]
  const mu = dot(rd, sun),
    g = 0.76
  const pR = (3 / (16 * Math.PI)) * (1 + mu * mu)
  const pM =
    ((3 / (8 * Math.PI)) * ((1 - g * g) * (1 + mu * mu))) /
    ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5))
  for (let i = 0; i < 12; i++) {
    const pos = o.map((v, k) => v + rd[k]! * ds * (i + 0.5)),
      h = Math.hypot(...pos) - RE
    const dR = Math.exp(-h / HR) * ds,
      dM = Math.exp(-h / HM) * ds
    oR += dR
    oM += dM
    const [lR, lM] = optical(pos, sun)
    for (let k = 0; k < 3; k++) {
      const att = Math.exp(-(BR[k]! * (oR + lR) + BO[k]! * (oR + lR) + BM * 1.1 * (oM + lM)))
      sR[k]! += dR * att
      sM[k]! += dM * att
    }
  }
  return [0, 1, 2].map((k) => 22 * (sR[k]! * BR[k]! * pR + sM[k]! * BM * pM)) as V3
}
/** The sunlight that reaches the ground and the sky's light. On the terraces the sun is a little desaturated, so the
 * scene reads as painted. On the coast, in the Himalaya and in the rainforest it comes through cloud, nearly white, and
 * the sky's light is drained toward a grey; the Himalaya's is brighter, off the snow and the thin air. (The rainforest's
 * shader turns that grey green, as the light under a canopy is.) At night it is moonlight and the night sky's violet. */
export function sceneLight(
  sun: V3 = CAMERA.sun,
  scene: LandscapeScene = 'terraces',
): { sunCol: V3; skyAmb: V3 } {
  // the night has no sky to scatter: moonlight, silver with a little lavender, and the dim violet of the night sky
  if (scene === 'dunes') return { sunCol: [0.62, 0.6, 0.74], skyAmb: [0.05, 0.033, 0.085] }
  const [oR, oM] = optical([0, RE + 150, 0], sun)
  const raw = [0, 1, 2].map((k) => Math.exp(-(BR[k]! * oR + BO[k]! * oR + BM * 1.1 * oM)))
  const l = 0.3 * raw[0]! + 0.55 * raw[1]! + 0.15 * raw[2]!
  const n = Math.hypot(-sun[0], 0.45, -sun[2])
  const a1 = scatter([-sun[0] / n, 0.45 / n, -sun[2] / n], sun),
    a2 = scatter([0, 1, 0], sun)
  const amb = [0, 1, 2].map((k) => a1[k]! * 1.4 + a2[k]! * 0.8) as V3
  if (scene === 'terraces')
    return { sunCol: raw.map((v) => (v + (l - v) * 0.4) * 2.6) as V3, skyAmb: amb }
  const al = 0.3 * amb[0] + 0.55 * amb[1] + 0.15 * amb[2]
  const [sunK, ambK] =
    scene === 'himalaya' ? [1.5, 1.2] : scene === 'rainforest' ? [1, 1] : [1.1, 1.25]
  return {
    sunCol: raw.map((v) => (v + (l - v) * 0.7) * sunK) as V3,
    skyAmb: [al * 0.9, al * 0.97, al * 1.06].map((v, k) => (v * 0.7 + amb[k]! * 0.3) * ambK) as V3,
  }
}

/** Everything that differs between the scenes: what is drawn, from where, in which light, how far near things shift
 * (CSS px at full pointer and full scroll) and which frame column a phone centres. The paint is the shared Kuwahara
 * filter, except in the rainforest, whose paint also focuses a lens on the frog. */
export function sceneSetup(scene: LandscapeScene) {
  const s = {
    terraces: {
      bake: BAKE_FS,
      paint: PAINT_FS,
      comp: COMP_FS,
      camera: CAMERA,
      eye: EYE,
      parallax: [26, 140] as const,
      focus: 1000,
    },
    coast: {
      bake: COAST_BAKE_FS,
      paint: PAINT_FS,
      comp: COAST_COMP_FS,
      camera: COAST_CAMERA,
      eye: COAST_EYE,
      parallax: [26, 140] as const,
      focus: 1000,
    },
    // gentler: the thin far flags and the pole would tear under a bigger shift; the phone keeps the near yak in view
    himalaya: {
      bake: HIMALAYA_BAKE_FS,
      paint: PAINT_FS,
      comp: HIMALAYA_COMP_FS,
      camera: HIMALAYA_CAMERA,
      eye: HIMALAYA_EYE,
      parallax: [14, 70] as const,
      focus: 1030,
    },
    // close: the plants a metre away shift against the walls of the forest behind; the phone keeps the frog in view;
    // its own paint, with a lens focused on the frog
    rainforest: {
      bake: RAINY_BAKE_FS,
      paint: RAINY_PAINT_FS,
      comp: RAINY_COMP_FS,
      camera: RAINFOREST_CAMERA,
      eye: RAINFOREST_EYE,
      parallax: [18, 90] as const,
      focus: 960,
    },
    // the near crest shifts against the far dunes; the phone keeps the oryx and the moon both in view
    dunes: {
      bake: NIGHT_BAKE_FS,
      paint: PAINT_FS,
      comp: NIGHT_COMP_FS,
      camera: NIGHT_CAMERA,
      eye: NIGHT_EYE,
      parallax: [18, 80] as const,
      focus: 825,
    },
  }[scene]
  return { ...s, light: sceneLight(s.camera.sun, scene) }
}

/** Fits the frame to a canvas of w × h CSS pixels: it covers the canvas and sits on its bottom edge, except on a
 * canvas so wide that the sky would be cut: then the rows from `top` stay in view and the foreground is cropped.
 * When the canvas is narrower than the frame (a phone) it centres frame column `phone`: on the terraces the far side
 * of the bowl, where the sun is. */
export function fitScene(
  w: number,
  h: number,
  top = 150,
  phone = 1000,
): { sc: number; ox: number; oy: number } {
  const sc = Math.max(w / FRAME.w, h / (FRAME.h - top))
  const oy = -Math.min(FRAME.h - h / sc, top) * sc
  const focus = w < 760 ? phone : 800
  const ox = Math.min(0, Math.max(w - FRAME.w * sc, w / 2 - focus * sc))
  return { sc, ox, oy }
}

/** 0 on a light paper, 1 on a dark one (relative luminance of the paper's bytes, eased). */
export function duskOf([r, g, b]: readonly number[]): number {
  const l = (0.2126 * r! + 0.7152 * g! + 0.0722 * b!) / 255
  return 1 - smooth(0.25, 0.6, l)
}

// ---- The binder ------------------------------------------------------------------------------------------------------

const VS = '#version 300 es\nin vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'
type Program = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }

/**
 * Draws the landscape on a `.ds-a-landscape` canvas, in the scene asked for (`scene`, else the scene of `weather`, else
 * `data-scene`, else the scene of `data-weather`, else the terraces). The bake and the paint run once (again after a resize or a theme change), within a few frames, starting
 * when the canvas comes near the screen. The water, the wind and the mist move only while ambient motion is live
 * (watchAmbient); with reduced motion one finished frame is drawn.
 * Without WebGL 2 the canvas keeps its paper background and nothing is drawn.
 */
export function bindLandscape(
  canvas: HTMLCanvasElement,
  { label, parallax = true, scene, weather, zoom = 1, rest }: LandscapeOptions = {},
): Cleanup {
  if (label) {
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', label)
  } else canvas.setAttribute('aria-hidden', 'true')
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    powerPreference: 'high-performance',
  })
  if (!gl) {
    canvas.dataset.landscape = 'none'
    return () => {}
  }

  const which = sceneFor(scene, weather, canvas.dataset.scene, canvas.dataset.weather)
  const setupOf = sceneSetup(which)
  const { fw, rt, up, sun, tanH, sunFrame } = setupOf.camera
  const { sunCol, skyAmb } = setupOf.light
  const eye = setupOf.eye
  const reduced = prefersReduced()

  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? 'landscape: shader')
    return s
  }
  const program = (fs: string): Program => {
    const p = gl.createProgram()!
    gl.attachShader(p, shader(gl.VERTEX_SHADER, VS))
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs))
    gl.bindAttribLocation(p, 0, 'a')
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(p) ?? 'landscape: link')
    const u: Program['u'] = {}
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i)!.name
      u[name.replace('[0]', '')] = gl.getUniformLocation(p, name)
    }
    return { p, u }
  }
  const bake = program(setupOf.bake),
    paint = program(setupOf.paint),
    comp = program(setupOf.comp)
  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

  // ---- state ----
  let paper: V3 = [1, 1, 1],
    dusk = 0
  const readStyle = () => {
    const [r, g, b] = colorBytes(getComputedStyle(canvas).backgroundColor)
    paper = [r / 255, g / 255, b / 255]
    dusk = duskOf([r, g, b])
  }
  let cssW = 0,
    cssH = 0,
    dpr = 1,
    q = 1,
    fit = { sc: 1, ox: 0, oy: 0 }
  let bw = 0,
    bh = 0
  let texC: WebGLTexture | null = null,
    texI: WebGLTexture | null = null,
    texP: WebGLTexture | null = null
  let fbo: WebGLFramebuffer | null = null,
    fboP: WebGLFramebuffer | null = null
  const STRIPS = 32,
    PSTRIPS = 16
  const ORDER = [20, ...Array.from({ length: STRIPS }, (_, i) => i).filter((i) => i !== 20)]
  let strip = 0,
    pStrip = 0,
    perFrame = 0,
    pPerFrame = 0,
    calibrated = false,
    fade = 0

  const makeTex = () => {
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, bw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }
  const release = () => {
    for (const t of [texC, texI, texP]) if (t) gl.deleteTexture(t)
    for (const f of [fbo, fboP]) if (f) gl.deleteFramebuffer(f)
  }
  const setup = () => {
    release()
    bw = Math.max(1, Math.round(cssW * dpr * q))
    bh = Math.max(1, Math.round(cssH * dpr * q))
    texC = makeTex()
    texI = makeTex()
    texP = makeTex()
    fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texC, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, texI, 0)
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
    fboP = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboP)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texP, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    strip = 0
    pStrip = 0
    fade = reduced ? 1 : 0
    canvas.dataset.landscape = 'baking'
  }
  const measure = () => {
    const r = canvas.getBoundingClientRect()
    cssW = Math.max(1, r.width)
    cssH = Math.max(1, r.height)
    dpr = Math.min(2, devicePixelRatio || 1)
    fit = fitScene(cssW, cssH, 150, setupOf.focus)
    if (zoom < 1) {
      const sc = fit.sc * zoom
      const focus = cssW < 760 ? setupOf.focus : 800
      const foot = cssH - FRAME.h * sc
      const oy = rest === undefined ? foot : Math.max(foot, rest.at * cssH - rest.row * sc)
      fit = { sc, ox: cssW / 2 - focus * sc, oy }
    }
    canvas.width = Math.round(cssW * dpr)
    canvas.height = Math.round(cssH * dpr)
    readStyle()
    setup()
  }
  const bakeStrips = (n: number) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.viewport(0, 0, bw, bh)
    gl.useProgram(bake.p)
    const k = dpr * q,
      u = bake.u
    gl.uniform2f(u.uRes!, bw, bh)
    gl.uniform1f(u.uScale!, fit.sc * k)
    gl.uniform2f(u.uOrigin!, fit.ox * k, fit.oy * k)
    gl.uniform3fv(u.uSun!, sun)
    gl.uniform3fv(u.uCam!, eye)
    gl.uniform3fv(u.uFw!, fw)
    gl.uniform3fv(u.uRt!, rt)
    gl.uniform3fv(u.uUp!, up)
    gl.uniform1f(u.uTanH!, tanH)
    gl.uniform3fv(u.uSunCol!, sunCol)
    gl.uniform3fv(u.uSkyAmb!, skyAmb)
    gl.uniform3fv(u.uPaper!, paper)
    gl.enable(gl.SCISSOR_TEST)
    const sh = Math.ceil(bh / STRIPS)
    for (let i = 0; i < n && strip < STRIPS; i++, strip++) {
      gl.scissor(0, bh - (ORDER[strip]! + 1) * sh, bw, sh)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    gl.disable(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }
  const sync = (f: WebGLFramebuffer | null) => {
    const px = new Uint8Array(4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }
  // Time one strip after a warm-up draw (the first draw includes compiling); a slow GPU bakes smaller.
  const calibrate = () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.useProgram(bake.p)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, 0, 1, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.SCISSOR_TEST)
    sync(fbo)
    const t0 = performance.now()
    bakeStrips(1)
    sync(fbo)
    const ms = performance.now() - t0
    calibrated = true
    if (ms > 120 && q > 0.5) {
      q = ms > 300 ? 0.5 : 0.7
      setup()
    }
    perFrame = Math.max(1, Math.min(8, Math.floor(14 / Math.max(ms * q * q, 1))))
  }
  const paintStrips = (n: number) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboP)
    gl.viewport(0, 0, bw, bh)
    gl.useProgram(paint.p)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texC)
    gl.uniform1i(paint.u.uC!, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, texI)
    gl.uniform1i(paint.u.uI!, 1)
    gl.uniform2f(paint.u.uRes!, bw, bh)
    gl.uniform1i(paint.u.uR!, Math.max(1, Math.min(6, Math.round(2.5 * dpr * q))))
    gl.enable(gl.SCISSOR_TEST)
    const sh = Math.ceil(bh / PSTRIPS)
    for (let i = 0; i < n && pStrip < PSTRIPS; i++, pStrip++) {
      gl.scissor(0, pStrip * sh, bw, sh)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    gl.disable(gl.SCISSOR_TEST)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }
  const paintStep = () => {
    if (pPerFrame) return paintStrips(pPerFrame)
    const t0 = performance.now()
    paintStrips(1)
    sync(fboP)
    pPerFrame = Math.max(
      1,
      Math.min(PSTRIPS, Math.floor(10 / Math.max(performance.now() - t0, 0.5))),
    )
  }

  // ---- motion ----
  let shift = 0,
    px = 0,
    tpx = 0
  const onPointer = (e: PointerEvent) => {
    tpx = e.clientX / innerWidth - 0.5
  }
  const motion = parallax && !reduced
  if (motion) addEventListener('pointermove', onPointer, { passive: true })
  const composite = (now: number) => {
    if (motion) {
      const r = canvas.getBoundingClientRect()
      const seen = Math.min(1, Math.max(0, (innerHeight - r.top) / r.height))
      shift += (1 - seen - shift) * 0.07
      px += (tpx - px) * 0.05
    }
    fade = Math.min(1, fade + 0.04)
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.useProgram(comp.p)
    const u = comp.u
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texP)
    gl.uniform1i(u.uC!, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, texI)
    gl.uniform1i(u.uI!, 1)
    gl.uniform2f(u.uRes!, canvas.width, canvas.height)
    gl.uniform1f(u.uTime!, reduced ? 30 : now / 1000)
    gl.uniform1f(u.uFade!, fade)
    gl.uniform1f(u.uDpr!, dpr)
    gl.uniform3fv(u.uPaper!, paper)
    gl.uniform1f(u.uDusk!, dusk)
    gl.uniform2f(u.uShift!, -px * setupOf.parallax[0] * dpr, shift * setupOf.parallax[1] * dpr)
    gl.uniform2f(
      u.uSunPx!,
      (fit.ox + sunFrame[0] * fit.sc) * dpr,
      (fit.oy + sunFrame[1] * fit.sc) * dpr,
    )
    gl.uniform3f(u.uFrame ?? null, fit.ox * dpr, fit.oy * dpr, fit.sc * dpr) // only the rainforest reads it
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  // ---- the loop: bake when near the screen, then move only while live ----
  let near = false,
    frame = 0
  const live = () => !reduced && canvas.dataset.ambient === 'live'
  const tick = (now: number) => {
    frame = 0
    if (!near) return
    if (strip < STRIPS) {
      if (!calibrated) calibrate()
      else bakeStrips(perFrame)
    } else if (pStrip < PSTRIPS) paintStep()
    else {
      composite(now)
      canvas.dataset.landscape = 'ready'
      if (!live() && fade >= 1) return
    }
    frame = requestAnimationFrame(tick)
  }
  const kick = () => {
    if (!frame && near) frame = requestAnimationFrame(tick)
  }

  readStyle()
  measure()
  const io = new IntersectionObserver(
    (e) => {
      near = e.some((x) => x.isIntersecting)
      kick()
    },
    { rootMargin: '600px 0px' },
  )
  io.observe(canvas)
  const stopAmbient = watchAmbient(canvas)
  let rt0 = 0
  const ro = new ResizeObserver(() => {
    clearTimeout(rt0)
    rt0 = window.setTimeout(() => {
      measure()
      kick()
    }, 200)
  })
  ro.observe(canvas)
  // A new theme changes the paper the sky melts into: read it and bake again.
  const mo = new MutationObserver((list) => {
    if (list.some((m) => m.attributeName === 'data-theme')) {
      measure()
      kick()
    } else kick()
  })
  mo.observe(canvas, { attributes: true, attributeFilter: ['data-ambient'] })
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  const scheme = matchMedia('(prefers-color-scheme: dark)')
  const onScheme = () => {
    measure()
    kick()
  }
  scheme.addEventListener('change', onScheme)
  const onLost = (e: Event) => {
    e.preventDefault()
    cancelAnimationFrame(frame)
    frame = 0
    near = false
  }
  canvas.addEventListener('webglcontextlost', onLost)

  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(rt0)
    io.disconnect()
    ro.disconnect()
    mo.disconnect()
    stopAmbient()
    scheme.removeEventListener('change', onScheme)
    canvas.removeEventListener('webglcontextlost', onLost)
    if (motion) removeEventListener('pointermove', onPointer)
    release()
    gl.deleteBuffer(buf)
    for (const p of [bake, paint, comp]) gl.deleteProgram(p.p)
  }
}
