// Copied from the owner's design system (design-system/code/src/atmosphere/weather-mood/, v3.5.0), unchanged.
// GLSL for the rainy scene of landscape.ts, ported from the standalone footer (rainforest-footer/index.html).
// Generated once and kept by hand since; the numbers inside are the scene's own (the stream, the rocks, the leaves, the
// frog, the green light under the canopy), not theme colours. The paint pass is this scene's own: the Kuwahara filter the
// others share (PAINT_FS in sunny-glsl.ts), then a lens focused on the frog, so the small frog is sharp and the plants
// in front and the forest behind go soft, as in a tilt-shift photograph. The composite blurs its rain, splashes, spray
// and rings with the same lens (FOCUS and cocOf agree in both).
//
// What the passes write is the same contract as the other scenes, with two differences kept inside this scene: depth is
// stored finer (log(1 + 20 t) / log(1 + 20 * 30000), since nearly everything is within a metre or two), and the third
// info channel packs a leaf's phase (high four bits) with which of the four nearest rain layers a leaf or a rock keeps
// dry at this pixel (low four bits), so the composite reads the info texture with texelFetch, never filtered.
// Materials are coded in sixteenths (mat / 16): 1 soil and moss, 2 rock, 3 leaf seen from above, 4 water, 5 far
// foliage, 6 stalk and trunk, 7 frog, 8 the frog's eye, 9 leaf seen from below. The aux channel is how far along a leaf
// (0 at the stalk, 1 at the tip) or how much a surface faces up. The composite reads uFrame, where the 1600 x 940 frame
// lies on the canvas, to hang the drip on the tip of the frog's leaf.

/** The bake: a third of a metre above a rainforest floor, a stream between mossy boulders, big wet leaves, a strawberry
 * poison frog (slim, sitting up on long front legs) sheltering on a rock under an elephant-ear leaf, and walls of foliage fading up into the rain haze. */
export const RAINY_BAKE_FS = `#version 300 es
precision highp float;
layout(location = 0) out vec4 outC;
layout(location = 1) out vec4 outI;
uniform vec2 uRes;
uniform float uScale;
uniform vec2 uOrigin;
uniform vec3 uSun;
uniform vec3 uCam;
uniform vec3 uFw, uRt, uUp;
uniform float uTanH;
uniform vec3 uSunCol, uSkyAmb;
uniform vec3 uPaper;   // the ground the art melts into, read from CSS

const float PI = 3.14159265;
// Depth is stored finer than in the other scenes, since nearly everything here is within a metre or two:
// log(1 + 20 t) / log(1 + 20 * 30000).
const float LOGMAX = 13.305;

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h22(vec2 p) { float n = h21(p); return vec2(n, h21(p + n + 17.3)); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
}
const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p, int o) { float s = 0., a = .5, w = 0.; for (int i = 0; i < 8; i++) { if (i >= o) break; s += a * noise(p); w += a; p = ROT * p + 3.1; a *= .5; } return s / w; }
float smin(float a, float b, float k) { float h = clamp(.5 + .5 * (b - a) / k, 0., 1.); return mix(b, a, h) - k * h * (1. - h); }
float sdEll(vec3 p, vec3 r) { float k0 = length(p / r), k1 = length(p / (r * r)); return k0 * (k0 - 1.) / k1; }
float sdCap(vec3 p, vec3 a, vec3 b, float r) { vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.); return length(pa - ba * h) - r; }

// The scene is small: the eye is a third of a metre above the forest floor, by a stream, everything in metres.
// Materials (mat / 16): 1 soil and moss, 2 rock, 3 leaf seen from above, 4 water, 5 far foliage, 6 stem and trunk,
// 7 frog, 8 frog eye, 9 leaf seen from below.
// The third info channel packs a leaf's phase (high four bits) and which of the four nearest rain layers are sheltered
// at this pixel (low four bits): the composite reads it with texelFetch, never filtered.

// ---------------- the floor and the stream ----------------
const float WATER = -.07;
float streamX(float z) { return -.2 - .12 * z + .04 * sin(z * 2.7 + .5); }
float streamW(float z) { return .11 + .025 * sin(z * 3.3) - .03 * z; }
float inStream(vec2 p) { return 1. - smoothstep(.55, 1.15, abs(p.x - streamX(p.y)) / streamW(p.y)); }
float groundH(vec2 p) {
  float h = (fbm(p * 1.3, 4) - .5) * .16 + (noise(p * 6.) - .5) * .03;
  h += .14 * smoothstep(.3, 1.6, p.x) + .3 * smoothstep(2.5, 7., -p.y) * fbm(p * .5, 3);
  return mix(h, -.17 + .04 * noise(p * 4.), inStream(p));
}

// Mossy boulders, rounded by the water: x, y, z of the centre and a radius.
const int NR = 9;
const vec4 ROCK[NR] = vec4[NR](
  vec4(.12, -.03, -.8, .16),      // the frog's rock
  vec4(-.24, -.06, -.7, .1),
  vec4(-.62, -.07, -1.15, .2),
  vec4(.5, -.05, -1.2, .18),
  vec4(-.05, -.08, -1.65, .22),
  vec4(.32, -.06, -2.15, .3),
  vec4(-.75, -.1, -2.3, .3),
  vec4(1.0, -.05, -1.8, .35),
  vec4(-.14, -.06, -.55, .06));
float gRock;
float rocks(vec3 p) {
  float d = 1e9;
  for (int i = 0; i < NR; i++) {
    vec4 r = ROCK[i];
    vec3 q = p - r.xyz;
    float b = length(q) - r.w * 1.3;
    if (b > .08) { d = min(d, b); continue; }
    float fi = float(i);
    float e = sdEll(q, r.w * vec3(1.15, .72, 1.));
    e += r.w * (.1 * (noise(q.xz * 7. / r.w + fi * 3.) - .5) + .06 * (noise(q.xy * 9. / r.w + fi) - .5) + .025 * (noise(q.zy * 26. / r.w) - .5));
    if (e < d) { d = e; gRock = fi; }
  }
  return d * .8;
}

// ---------------- the plants ----------------
// Each leaf: where its blade starts (A), where its stalk comes from (B), its heading (yaw: 0 away from the eye,
// pi toward it), pitch, length and width, then how far its tip droops, its kind and its roll.
// Kinds: 0 an elephant ear (a heart with two lobes behind the stalk, pale veins), 1 a begonia (round, toothed),
// 2 a long pointed leaf.
const int NL = 16;
const vec3 LA[NL] = vec3[NL](
  vec3(.27, .29, -.98),           // the frog's shelter
  vec3(.27, .12, -.5), vec3(.33, .16, -.58), vec3(.24, .08, -.45), vec3(.37, .19, -.66),
  vec3(-.2, .1, -.6), vec3(-.17, .13, -.63), vec3(-.19, .16, -.66),
  vec3(-.55, .5, -1.8), vec3(.75, .55, -1.7), vec3(.02, .44, -1.45),
  vec3(-.32, .3, -1.3), vec3(.55, .25, -1.1), vec3(-.9, .45, -1.4),
  vec3(.95, .35, -1.0), vec3(-.25, .65, -2.2));
const vec3 LB[NL] = vec3[NL](
  vec3(.46, .0, -1.2),
  vec3(.36, .0, -.6), vec3(.36, .0, -.6), vec3(.36, .0, -.6), vec3(.36, .0, -.6),
  vec3(-.18, .0, -.63), vec3(-.18, .0, -.63), vec3(-.18, .0, -.63),
  vec3(-.6, .0, -2.), vec3(.82, .0, -1.95), vec3(.12, .0, -1.7),
  vec3(-.3, .0, -1.45), vec3(.6, .0, -1.25), vec3(-.95, .0, -1.6),
  vec3(1.0, .0, -1.15), vec3(-.2, .0, -2.4));
const vec4 LP[NL] = vec4[NL](
  vec4(PI + .62, .02, .36, .32),
  vec4(-.5, .75, .12, .1), vec4(.3, .9, .13, .11), vec4(-1.1, .6, .11, .09), vec4(.7, .8, .14, .12),
  vec4(PI + .9, .15, .085, .035), vec4(PI - .6, .25, .085, .035), vec4(.3, .55, .075, .03),
  vec4(PI + .5, -.15, .5, .42), vec4(PI - .6, -.1, .55, .46), vec4(PI + .15, -.1, .32, .27),
  vec4(PI + .4, .15, .3, .09), vec4(PI - .5, .2, .28, .085), vec4(PI + .7, -.05, .4, .34),
  vec4(PI - .9, .0, .38, .32), vec4(PI + .1, -.1, .45, .38));
const vec3 LK[NL] = vec3[NL](
  vec3(.16, 0., .1),
  vec3(.2, 1., .3), vec3(.2, 1., -.2), vec3(.15, 1., .1), vec3(.25, 1., -.3),
  vec3(.3, 2., .2), vec3(.3, 2., -.2), vec3(.3, 2., 0.),
  vec3(.3, 0., -.1), vec3(.32, 0., .2), vec3(.3, 0., 0.),
  vec3(.45, 2., .1), vec3(.45, 2., -.1), vec3(.3, 0., .15),
  vec3(.3, 0., -.2), vec3(.3, 0., 0.));
vec3 gLF[NL], gLS[NL], gLN[NL];
vec4 gLC[NL];                     // a bounding sphere

float gLeafS, gLeafW, gLeafId, gStem;
float leafD(vec3 p, int i, out float s, out float wn) {
  vec3 r = p - LA[i];
  float L = LP[i].z, W = LP[i].w;
  vec3 K = LK[i];
  float u = dot(r, gLF[i]), w = dot(r, gLS[i]), v = dot(r, gLN[i]);
  s = u / L;
  float sc = clamp(s, 0., 1.);
  float aw = abs(w);
  // the blade droops toward its tip, folds up a little along the midrib, and its edges curl down
  float v0 = -K.x * L * sc * sc + (K.y < .5 ? .2 : .1) * aw - .3 * w * w / W;
  float h = v - v0;
  float hw, d2;
  if (K.y < .5) {
    hw = .5 * W * pow(clamp(1. - s, 0., 1.), .72) * (1. - smoothstep(-.14, -.3, s));
    d2 = max(max(aw - hw, -(s + .3) * L), (s - 1.) * L);
    if (s < 0.) d2 = max(d2, -s * L * 1.2 - aw);                  // the notch between the lobes
  } else if (K.y < 1.5) {
    hw = W * sqrt(max(sc * (1. - sc), 0.)) * (1. + .14 * sign(w)) * (1. + .05 * sin(s * 50.));
    d2 = max(aw - hw, max(-u, u - L));
  } else {
    hw = .5 * W * pow(sin(PI * sc), .75);
    d2 = max(aw - hw, max(-u, u - L));
  }
  wn = clamp(w / max(hw, 1e-4), -1., 1.);
  float th = (.0018 + .0025 * (1. - sc)) * (L / .4 + .3);
  return max(abs(h) - th, d2) * .6;
}
float plants(vec3 p) {
  float d = 1e9;
  for (int i = 0; i < NL; i++) {
    vec4 c = gLC[i];
    float b = length(p - c.xyz) - c.w;
    // the stalk, from the ground (or from above, for the leaves hanging into the frame) to the blade
    vec3 M = mix(LB[i], LA[i], .55) + vec3(0., .04, 0.) + (LB[i] - LA[i]) * vec3(.15, 0., .15);
    float sr = .003 + .009 * LP[i].z;
    float st = min(sdCap(p, LB[i], M, sr * 1.15), sdCap(p, M, LA[i], sr));
    if (st < d) { d = st; gStem = 1.; gLeafId = float(i); gLeafS = 0.; }
    if (b > .03) { d = min(d, b + .01); continue; }
    float s, wn;
    float l = leafD(p, i, s, wn);
    if (l < d) { d = l; gStem = 0.; gLeafId = float(i); gLeafS = s; gLeafW = wn; }
  }
  return d;
}

// ---------------- the frog ----------------
// A strawberry poison frog ("blue jeans"), 4.5cm long, small on its rock: slim and glossy, sitting up on long thin front
// legs with splayed fingers, the body sloping down to a rounded rump, a pointed snout and a big black eye on the side
// of the head; orange-red above, the legs blue-black with paler specks, folded tight under the hips. Seen in profile,
// facing left and a little toward the eye. Local frame: x forward, y up, z to the side, in units of its 4.5cm.
const vec2 FROG = vec2(.12, -.8);
const vec2 FROGF = vec2(-.96, .28);
const float FS = .045;
float gFrogY, gFrogPart;
vec3 gFrogQ;
mat2 rot(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
// a finger or a toe, and the disc at its tip
float digit(vec3 q, vec3 a, vec3 b, float r) { return min(sdCap(q, a, b, r), length(q - b) - r * 1.7); }
float frog(vec3 p) {
  vec3 dp = p - vec3(FROG.x, gFrogY, FROG.y);
  float bound = length(dp - vec3(0., .5 * FS, 0.)) - .86 * FS;
  if (bound > .35 * FS) return bound;
  vec3 q = vec3(dot(dp.xz, FROGF), dp.y, dot(dp.xz, vec2(-FROGF.y, FROGF.x))) / FS;
  vec3 qs = vec3(q.x, q.y, abs(q.z));
  // the body: long and narrow, raised at the shoulders and sloping back to the rump
  vec3 bq = q - vec3(-.06, .38, 0.);
  bq.xy = rot(-.42) * bq.xy;                                                       // the front raised
  float body = sdEll(bq, vec3(.42, .16, .18));
  body = smin(body, sdEll(q - vec3(-.36, .22, 0.), vec3(.15, .14, .16)), .14);       // the rump, low
  body = smin(body, sdEll(q - vec3(.17, .5, 0.), vec3(.14, .12, .15)), .12);         // the shoulders
  // the head: flat on top, narrowing to a rounded point
  vec3 hq = q - vec3(.4, .55, 0.);
  hq.xy = rot(.12) * hq.xy;                                                        // the snout a little down
  float head = sdEll(hq, vec3(.2, .11, .15));
  head = smin(head, sdEll(q - vec3(.57, .5, 0.), vec3(.08, .055, .075)), .08);      // the snout, pointed
  float b = smin(body, head, .07);
  b = max(b, -sdEll(q - vec3(.5, .45, 0.), vec3(.14, .012, .2)) * .3 - .0);          // the mouth line, a faint groove
  float eye = length(qs - vec3(.41, .6, .115)) - .078;
  // front legs: nearly straight down from the shoulder, the hand splayed on the rock
  vec3 sh = vec3(.24, .46, .12), el = vec3(.27, .24, .17), wr = vec3(.32, .035, .17);
  float fl = min(sdCap(qs, sh, el, .042), sdCap(qs, el, wr, .03));
  fl = min(fl, min(min(digit(qs, wr, vec3(.42, .012, .2), .011), digit(qs, wr, vec3(.38, .012, .27), .011)), digit(qs, wr, vec3(.3, .012, .26), .011)));
  // hind legs: the thigh forward along the flank, the shin back, the foot forward again with long toes
  vec3 hp = vec3(-.38, .26, .12), kn = vec3(-.06, .15, .24), an = vec3(-.44, .06, .24), ft = vec3(-.2, .018, .3);
  float hl = min(sdCap(qs, hp, kn, .06), sdCap(qs, kn, an, .042));
  hl = min(hl, sdCap(qs, an, ft, .024));
  hl = min(hl, min(digit(qs, ft, vec3(-.04, .012, .32), .01), digit(qs, ft, vec3(-.1, .012, .4), .01)));
  float legs = min(fl, hl);
  float d = smin(b, legs, .03);
  gFrogPart = legs < b - .005 ? 1. : 0.;
  if (eye < d) { d = eye; gFrogPart = 2.; }
  gFrogQ = q;
  return d * FS;
}

// ---------------- scene distance ----------------
float gMat;
float mapD(vec3 p, float t) {
  float d = (p.y - groundH(p.xz)) * .6;
  gMat = 1.;
  if (p.z > -2.7) {
    float r = rocks(p);
    if (r < d) { d = r; gMat = 2.; }
    float pl = plants(p);
    if (pl < d) { d = pl; gMat = gStem > .5 ? 6. : 3.; }
    float f = frog(p);
    if (f < d) { d = f; gMat = gFrogPart > 1.5 ? 8. : 7.; }
  }
  return d;
}
float march(vec3 ro, vec3 rd, float tmax, float t0, int n) {
  float t = t0, tp = t0;
  for (int i = 0; i < 360; i++) {
    if (i >= n) break;
    float d = mapD(ro + rd * t, t);
    if (d < .00025 + .0004 * t) {
      if (d < 0.) {
        float a = tp, b = t;
        for (int j = 0; j < 5; j++) { float m = (a + b) * .5; if (mapD(ro + rd * m, m) > 0.) a = m; else b = m; }
        t = b;
      }
      break;
    }
    if (t > tmax) break;
    tp = t;
    t += clamp(d, .0015, .25);
  }
  return t;
}
vec3 calcNormal(vec3 p, float t) {
  float e = .0006 + t * .0006; vec2 k = vec2(1, -1);
  return normalize(k.xyy * mapD(p + k.xyy * e, t) + k.yyx * mapD(p + k.yyx * e, t) + k.yxy * mapD(p + k.yxy * e, t) + k.xxx * mapD(p + k.xxx * e, t));
}
float softShadow(vec3 ro, vec3 rd) {
  float res = 1., t = .01;
  for (int i = 0; i < 48; i++) {
    vec3 p = ro + rd * t;
    float d = min(min(rocks(p), plants(p)), frog(p));
    res = min(res, 6. * d / t);
    t += clamp(d, .006, .2);
    if (res < .01 || t > 2.5 || p.z < -2.7) break;
  }
  res = clamp(res, 0., 1.);
  return res * res * (3. - 2. * res);
}
float calcAO(vec3 p, vec3 n, float t) {
  float occ = 0., sca = 1.;
  for (int i = 1; i <= 4; i++) { float hr = .025 * float(i) * float(i); occ += (hr - mapD(p + n * hr, t)) * sca; sca *= .6; }
  return clamp(1. - 1.5 * occ, 0., 1.);
}

// Is this point under cover: a leaf or a rock somewhere above it, within a metre and a half?
bool sheltered(vec3 P) {
  float y = .004;
  for (int j = 0; j < 28; j++) {
    vec3 Q = P + vec3(0., y, 0.);
    float d = min(plants(Q), rocks(Q));
    if (d < .0015) return true;
    y += max(d, .006);
    if (y > 1.5) break;
  }
  return false;
}

// ---------------- the jungle behind ----------------
// Walls of foliage at four depths, each a field of leaf shapes, thinning up and to the left where the canopy opens.
const float LZ[4] = float[4](-2.7, -4.2, -6.8, -11.);
float gBS, gBW, gBId;
float gapOf(vec3 rd) { return smoothstep(.0, .2, rd.y - .2 - .5 * max(rd.x + .1, 0.)) * smoothstep(.0, -.4, rd.x); }
// 0 nothing, 1 a leaf, 2 a trunk or a vine
float layerHit(vec3 P, int k, vec3 rd) {
  vec2 q = P.xy;
  float fk = float(k);
  float gap = gapOf(rd) * (.55 + .15 * fk);
  // trunks and hanging vines in the deeper walls
  if (k >= 1) {
    float cw = 1.1 + .4 * fk;
    float cx = floor(q.x / cw);
    float r = h21(vec2(cx, fk * 7.1));
    if (r > .45) {
      float tx = (cx + .5 + (r - .5) * .6) * cw + .06 * sin(q.y * 2.5 + r * 9.) + .1 * q.y * (r - .7);
      float tw = .05 + .12 * h21(vec2(cx, fk + 3.)) * (1. - .3 * smoothstep(0., 3., q.y));
      if (abs(q.x - tx) < tw) { gBS = q.y; gBW = (q.x - tx) / tw; gBId = r; return 2.; }
    }
    float vx = floor(q.x / .37);
    float rv = h21(vec2(vx, fk + 11.));
    if (rv > .72 && q.y > .6 + rv * 1.2) {
      float tx = (vx + .5) * .37 + .03 * sin(q.y * 4. + rv * 20.);
      if (abs(q.x - tx) < .008 + .004 * fk) { gBS = q.y; gBW = 0.; gBId = rv; return 2.; }
    }
  }
  float cell = .11 * pow(-LZ[k] / 2.7, .7);
  vec2 g = floor(q / cell);
  float best = -1.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 c = g + vec2(i, j);
    vec2 r = h22(c + fk * 13.7);
    float dens = mix(.97, .35, gap);
    if (r.x > dens) continue;
    vec2 o = (c + .5 + (h22(c + 5.3 + fk) - .5) * .9) * cell;
    float up = smoothstep(1.2, .2, q.y);                              // low down the plants point up, higher they hang
    float a = mix(-PI * .5, PI * .5, up) + (r.y - .5) * 2.6;
    vec2 dir = vec2(cos(a), sin(a));
    float L = cell * (1.15 + .9 * h21(c + 2.2 + fk));
    float W = L * (.3 + .35 * h21(c + 8.4));
    vec2 dp = q - o + dir * L * .1;
    float u = dot(dp, dir), w = dot(dp, vec2(-dir.y, dir.x));
    float s = u / L;
    if (s < 0. || s > 1.) continue;
    float hw = .5 * W * pow(sin(PI * pow(s, .8)), .75);
    if (abs(w) > hw) continue;
    float pr = h21(c + 9.9 + fk);
    if (pr > best) { best = pr; gBS = s; gBW = w / hw; gBId = h21(c + fk); }
  }
  return best >= 0. ? 1. : 0.;
}

// ---------------- light ----------------
vec3 gSunCol, gSkyAmb;
// The sky is the bright rain cloud seen through the gap in the canopy, and the mist.
vec3 skyColor(vec3 rd) {
  vec3 c = mix(vec3(.5, .56, .52), vec3(.86, .9, .87), smoothstep(-.1, .45, rd.y));
  c += vec3(.25, .27, .25) * gapOf(rd);
  return c * (gSkyAmb / max(dot(gSkyAmb, vec3(.3, .55, .15)), 1e-3)) * 1.25;
}
// The rain haze: dark low down among the plants, pale and bright higher up where the light comes in from above.
vec3 fogColor(vec3 rd, float y) {
  float b = clamp(.05 + .8 * smoothstep(.04, .36, rd.y) + .5 * gapOf(rd), 0., 1.);
  return mix(vec3(.05, .08, .06), vec3(.66, .72, .68), b) * (gSkyAmb / max(dot(gSkyAmb, vec3(.3, .55, .15)), 1e-3));
}
float gRdY;
float fogAmount(float t, float y) {
  float base = 1. - exp(-max(t - .5, 0.) * .06);
  float mist = smoothstep(.06, .36, gRdY) * smoothstep(.6, 2.5, t) * .9;   // the mist hangs higher up, further off
  return 1. - (1. - base) * (1. - mist);
}

vec3 leafAlbedo(float id, float kind, float s, float wn, vec3 p, float back) {
  float vr = h21(vec2(id, 3.));
  vec3 c;
  if (kind < .5) {
    c = mix(vec3(.025, .075, .03), vec3(.05, .12, .045), vr);
    // pale veins: the midrib and the ribs that run out from it toward the edge
    float mid = smoothstep(.07, .0, abs(wn)) * (1. - s * .6);
    float rib = smoothstep(.06, .0, abs(fract(s * 7. - abs(wn) * 1.4) - .5) - .44) * smoothstep(.05, .2, abs(wn)) * smoothstep(.95, .7, abs(wn));
    c = mix(c, vec3(.28, .38, .22), clamp(mid + rib * .7, 0., 1.) * (.7 - back * .45));
  } else if (kind < 1.5) {
    c = mix(vec3(.05, .13, .035), vec3(.1, .2, .05), vr);
    c *= .85 + .3 * noise(p.xz * 140.);
    c = mix(c, vec3(.16, .05, .05), back * .35);                    // begonias are reddish underneath
  } else {
    c = mix(vec3(.04, .1, .03), vec3(.09, .16, .04), vr);
    c = mix(c, c * 1.8, smoothstep(.12, .0, abs(wn)) * .6);
  }
  return mix(c, c * vec3(1.15, 1.25, .6) + vec3(.01, .025, 0.), back * .6);
}

vec3 shade(vec3 ro, vec3 rd, float t, out float mat, out float aux, out float ph) {
  vec3 p = ro + rd * t;
  mapD(p, t); mat = gMat;
  float id = gLeafId, ls = gLeafS, lw = gLeafW, fpart = gFrogPart;
  vec3 fq = gFrogQ;
  vec3 n = calcNormal(p, t);
  float back = 0.;
  if (dot(n, rd) > 0.) { n = -n; back = 1.; }                          // thin leaves are seen from either side
  if (mat > 2.5 && mat < 3.5) back = dot(n, gLN[int(id)]) < 0. ? 1. : 0.;
  float ao = calcAO(p, n, t);
  float sha = softShadow(p + n * .004, uSun);
  // the canopy far above lets the light through in patches
  float dap = .35 + .65 * smoothstep(.35, .7, fbm(p.xz * 1.4 + p.y * .7 + 3., 3));
  sha *= dap;
  float dif = clamp(dot(n, uSun), 0., 1.) * sha;
  vec3 amb = gSkyAmb * (.12 + .5 * clamp(n.y * .5 + .5, 0., 1.)) * ao;
  vec3 bounce = vec3(.012, .03, .012) * ao;                             // green light off the leaves all around
  vec3 R = reflect(rd, n);
  float fres = pow(1. - clamp(dot(-rd, n), 0., 1.), 4.);
  float spec = pow(clamp(dot(R, uSun), 0., 1.), 40.) * sha;
  vec3 c; aux = 0.; ph = 0.;
  if (mat < 1.5) {                                                     // soil, leaf litter and moss
    float m = smoothstep(.45, .7, fbm(p.xz * 5., 4) + n.y * .1) * (1. - inStream(p.xz) * .9) * .85;
    vec3 soil = mix(vec3(.022, .018, .012), vec3(.05, .036, .02), noise(p.xz * 30.));
    soil = mix(soil, vec3(.12, .05, .015), smoothstep(.7, .88, noise(p.xz * 26. + 4.)) * .8);   // fallen leaves
    soil = mix(soil, vec3(.05, .055, .02), smoothstep(.6, .8, noise(p.xz * 60. + 9.)) * .6);
    vec3 moss = mix(vec3(.03, .07, .015), vec3(.07, .14, .02), noise(p.xz * 40.));
    vec3 alb = mix(soil, moss, m);
    c = alb * (gSunCol * dif * .9 + amb + bounce) + (gSkyAmb * .12 * fres + gSunCol * spec * .25) * (1. - m * .7);
    aux = clamp(n.y, 0., 1.);
  } else if (mat < 2.5) {                                              // wet stone, moss on its shoulders
    float fi = gRock;
    float m = smoothstep(.15, .55, n.y + (fbm(p.xz * 9. + fi, 4) - .5) * .9);
    vec3 stone = mix(vec3(.035, .036, .035), vec3(.08, .078, .07), noise(p.xz * 20. + p.y * 8.));
    vec3 moss = mix(vec3(.04, .1, .015), vec3(.11, .21, .03), noise(p.xz * 55. + fi));
    moss *= .8 + .4 * noise(p.xz * 160.);
    vec3 alb = mix(stone, moss, m);
    c = alb * (gSunCol * dif + amb * 1.1 + bounce) + (gSkyAmb * .3 * fres + gSunCol * spec * .6) * (1. - m * .8);
    aux = clamp(n.y, 0., 1.);
  } else if (mat < 3.5) {                                              // a leaf, wet
    float kind = LK[int(id)].y;
    vec3 alb = leafAlbedo(id, kind, ls, lw, p, back);
    float trans = (.35 + .65 * clamp(dot(rd, uSun), 0., 1.)) * back;  // light through the leaf, from above and behind
    c = alb * (gSunCol * dif * 1.1 + amb + bounce) + alb * vec3(1.4, 1.6, .6) * gSunCol * trans * .6 * dap;
    // a wet sheen and beads of water
    float bead = smoothstep(.8, .95, noise(vec2(ls * 60., lw * 25.) + id * 7.)) * (1. - back);
    c += (gSkyAmb * (.2 * fres + .025) * (1. - back) + gSunCol * spec * .7) * .6 + gSkyAmb * bead * .12 * (1. - back);
    aux = clamp(ls, 0., 1.); ph = fract(id * .618 + .1);
    if (back > .5) mat = 9.;
  } else if (mat < 6.5) {                                              // a stalk
    vec3 alb = vec3(.06, .1, .035);
    c = alb * (gSunCol * dif + amb + bounce) + gSkyAmb * fres * .15;
  } else {                                                             // the frog: wet skin, shining
    vec3 alb;
    if (mat > 7.5) alb = vec3(.012, .01, .01);
    else {
      vec2 sp = vec2(fq.x * 14. + fq.z * 9., fq.y * 14. - fq.z * 5.);
      if (fpart > .5) {
        alb = vec3(.018, .028, .085);                                        // blue-black
        alb = mix(alb, vec3(.07, .1, .22), smoothstep(.62, .72, noise(sp * 1.6)) * .8);   // paler specks
      } else {
        alb = mix(vec3(.62, .05, .01), vec3(.75, .13, .015), smoothstep(.3, .6, fq.y));    // red below, a little oranger on the back
        alb = mix(alb, vec3(.12, .02, .01), smoothstep(.86, .9, noise(sp * 3.1 + 4.)) * .6);   // a few small dark specks
      }
    }
    float wrap = clamp((dot(n, uSun) + .4) / 1.4, 0., 1.) * sha;
    c = alb * (gSunCol * wrap * 1.2 + amb * 1.3 + bounce * 2.);
    // wet, glossy skin: a broad sheen of the sky and a sharp highlight from the gap in the canopy
    c += gSkyAmb * (.04 + .45 * fres) * (mat > 7.5 ? .6 : .8) + gSunCol * pow(clamp(dot(R, uSun), 0., 1.), 80.) * 2.2;
    c += gSkyAmb * pow(clamp(dot(R, vec3(0., 1., 0.)), 0., 1.), 12.) * .12;
    c += alb * .06;                                                    // it is so bright it reads even in the shade
  }
  return c;
}

vec3 shadeLayer(vec3 rd, float t, float kind, int k) {
  float fk = float(k);
  vec3 c;
  if (kind > 1.5) {
    vec3 alb = vec3(.035, .04, .03) * (.8 + .4 * gBId);
    float rnd = sqrt(max(1. - gBW * gBW, 0.));
    c = alb * (gSkyAmb * (.25 + .5 * rnd) + vec3(.01, .02, .01));
  } else {
    vec3 alb = mix(vec3(.015, .045, .015), vec3(.06, .13, .035), gBId * gBId) * (.6 + .7 * h21(vec2(gBId * 9., fk)));
    float fold = (gBW > 0. ? .9 : .45) * (1. - .45 * gBS) * (1. - .45 * gBW * gBW);   // one half faces the light, the edges curl away
    float rib = smoothstep(.12, .0, abs(gBW)) * .35 * (1. - gBS);
    float dap = .5 + .5 * smoothstep(.3, .7, noise(vec2(gBId * 13., fk)));
    c = alb * (gSkyAmb * (.25 + .5 * fold) * dap + vec3(.008, .018, .008)) * (1. + rib);
    c += gSkyAmb * .05 * smoothstep(.6, 1., fold) * dap;              // wet, they shine a little
  }
  return c;
}

void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 sp = (fc - uOrigin) / uScale;
  vec2 ndc = vec2((sp.x - 800.) / 470., (470. - sp.y) / 470.);
  vec3 rd = normalize(uFw + (ndc.x * uRt + ndc.y * uUp) * uTanH);
  gRdY = rd.y;
  // under the canopy the sky's light comes through leaves: green
  gSunCol = uSunCol * vec3(.95, 1., .85);
  gSkyAmb = dot(uSkyAmb, vec3(.3, .55, .15)) * vec3(.82, 1., .78);
  vec3 ro = uCam;
  // the leaves' frames, once
  for (int i = 0; i < NL; i++) {
    vec4 P = LP[i];
    vec3 F = vec3(sin(P.x) * cos(P.y), sin(P.y), -cos(P.x) * cos(P.y));
    vec3 S = normalize(cross(F, vec3(0., 1., 0.)));
    vec3 N = cross(S, F);
    float rl = LK[i].z;
    vec3 S2 = S * cos(rl) + N * sin(rl);
    gLF[i] = F; gLS[i] = S2; gLN[i] = cross(S2, F);
    gLC[i] = vec4(LA[i] + F * P.z * .4, P.z * .75 + .03);
  }
  // the frog sits on its rock
  gFrogY = .4;
  for (int i = 0; i < 24; i++) { float d = rocks(vec3(FROG.x, gFrogY, FROG.y)); gFrogY -= d; if (abs(d) < 1e-4) break; }
  gFrogY -= .0015;

  float t = march(ro, rd, 30., .02, 360);
  float tHit = t < 30. ? t : 1e9;
  vec3 col; float mat = 0., aux = 0., ph = 0., isSky = 0.;
  // water lies over the stream bed
  float tW = rd.y < 0. ? (WATER - ro.y) / rd.y : 1e9;
  // the walls of foliage behind
  float tL = 1e9, lk = 0.; int kL = 0;
  for (int k = 0; k < 4; k++) {
    float tk = (LZ[k] - ro.z) / rd.z;
    if (rd.z >= 0. || tk > tHit || tk > tL) continue;
    float h = layerHit(ro + rd * tk, k, rd);
    if (h > .5) { tL = tk; lk = h; kL = k; break; }
  }
  if (tW < min(tHit, tL) && inStream((ro + rd * tW).xz) > .02) {
    // the stream: dark water mirroring the leaves and the bright gap above
    vec3 p = ro + rd * tW;
    vec3 n = vec3(0., 1., 0.);
    n.xz += (vec2(noise(p.xz * 18.), noise(p.xz * 18. + 7.)) - .5) * .06;
    n = normalize(n);
    vec3 rr = reflect(rd, n);
    float tr = march(p + n * .002, rr, 4., .01, 90);
    vec3 refl;
    if (tr < 4.) { float m2, a2, p2; refl = shade(p + n * .002, rr, tr, m2, a2, p2); }
    else {
      refl = skyColor(rr);
      for (int k = 0; k < 4; k++) {
        float tk = (LZ[k] - p.z) / rr.z;
        if (rr.z >= 0.) break;
        float h = layerHit(p + rr * tk, k, rr);
        if (h > .5) { float ry = gRdY; gRdY = rr.y; refl = mix(shadeLayer(rr, tk, h, k), fogColor(rr, 0.), fogAmount(tk, 0.)); gRdY = ry; break; }
      }
    }
    float fres = .04 + .96 * pow(1. - clamp(dot(-rd, n), 0., 1.), 5.);
    float depth = tHit < 1e8 ? clamp((tHit - tW) * 6., 0., 1.) : 1.;
    vec3 bed = vec3(.015, .025, .015) * gSkyAmb;
    col = mix(bed, refl * .7, clamp(fres + .4, 0., 1.)) * mix(1., .85, depth);
    mat = 4.; t = tW;
    col = mix(col, fogColor(rd, p.y), fogAmount(t, p.y));
  } else if (tHit < tL) {
    col = shade(ro, rd, tHit, mat, aux, ph);
    vec3 ph3 = ro + rd * tHit;
    col = mix(col, fogColor(rd, ph3.y), fogAmount(tHit, ph3.y));
    t = tHit;
  } else if (tL < 1e8) {
    col = shadeLayer(rd, tL, lk, kL);
    float yL = (ro + rd * tL).y;
    col = mix(col, fogColor(rd, yL), fogAmount(tL, yL));
    mat = lk > 1.5 ? 6. : 5.; t = tL;
    aux = lk > 1.5 ? 0. : clamp(gBS, 0., 1.); ph = gBId;
  } else {
    // past the last wall: the darkest of the forest, unless the canopy is open
    float g = gapOf(rd);
    if (g > .35) { col = skyColor(rd); isSky = 1.; t = 30000.; }
    else { float y = (ro + rd * 25.).y; col = mix(vec3(.02, .035, .025) * gSkyAmb, fogColor(rd, y), fogAmount(25., y)); col = mix(col, skyColor(rd), smoothstep(.15, .35, g)); t = 25.; mat = 5.; }
  }

  col *= 1.25;
  col = clamp((col * (2.51 * col + .03)) / (col * (2.43 * col + .59) + .14), 0., 1.);
  col = pow(col, vec3(1. / 2.2));
  float l = dot(col, vec3(.299, .587, .114));
  col = mix(vec3(l), col, isSky > .5 ? .5 : 1.08);
  col = mix(col, col * col * (3. - 2. * col), .25);
  if (isSky < .5) col = pow(col, vec3(1.12));                         // deeper shadows among the plants
  if (isSky > .5) col = mix(col, uPaper, smoothstep(.15, .4, rd.y) * .85);

  outC = vec4(clamp(col, 0., 1.), log(1. + 20. * t) / LOGMAX);
  // which of the four nearest rain layers (0.4, 0.78, 1.5 and 3m away) fall under a leaf here
  int mask = 0;
  for (int i = 0; i < 4; i++) {
    float D = .4 * pow(1.95, float(i));
    if (D >= t) break;
    if (sheltered(ro + rd * D)) mask |= 1 << i;
  }
  float packed = (floor(clamp(ph, 0., .999) * 16.) * 16. + float(mask)) / 255.;
  outI = vec4(isSky > .5 ? 0. : mat / 16., aux, packed, isSky);
}
`

/** The paint, once: the generalized Kuwahara filter, then a depth-of-field gather focused at the frog (0.81m), so
 * everything nearer or further melts into soft discs; a far sample never blurs over a nearer sharp one. */
export const RAINY_PAINT_FS = `#version 300 es
precision highp float;
// One-time painterly pass for the rainforest: the generalized Kuwahara filter of the other scenes, then a lens. The
// frog's distance is in focus and everything nearer or further melts into soft discs, as in a tilt-shift photograph
// of something small: the plants in front and the forest behind go soft, the frog on its rock stays sharp.
uniform sampler2D uC, uI;
uniform vec2 uRes;
uniform int uR;
out vec4 o;
const float LOGMAX = 13.305;      // the rainforest's finer depth: log(1 + 20 t) / log(1 + 20 * 30000)
const float FOCUS = .81;          // metres: the frog
float depthOf(vec4 c) { return (exp(c.a * LOGMAX) - 1.) / 20.; }
// how blurred a distance is, 0 sharp to 1 the widest disc (a thin lens: it grows with |1 - focus / distance|)
float cocOf(float d) { return clamp(abs(1. - FOCUS / max(d, .05)) * 1.8 - .1, 0., 1.); }

vec3 kuwahara(ivec2 p, ivec2 mx) {
  vec3 m0 = vec3(0), m1 = vec3(0), m2 = vec3(0), m3 = vec3(0);
  vec3 s0 = vec3(0), s1 = vec3(0), s2 = vec3(0), s3 = vec3(0);
  float n0 = 0., n1 = 0., n2 = 0., n3 = 0.;
  for (int j = -6; j <= 6; j++) for (int i = -6; i <= 6; i++) {
    if (abs(i) > uR || abs(j) > uR || i * i + j * j > uR * uR + uR) continue;
    vec3 c = texelFetch(uC, clamp(p + ivec2(i, j), ivec2(0), mx), 0).rgb, c2 = c * c;
    if (i <= 0 && j <= 0) { m0 += c; s0 += c2; n0++; }
    if (i >= 0 && j <= 0) { m1 += c; s1 += c2; n1++; }
    if (i <= 0 && j >= 0) { m2 += c; s2 += c2; n2++; }
    if (i >= 0 && j >= 0) { m3 += c; s3 += c2; n3++; }
  }
  m0 /= n0; m1 /= n1; m2 /= n2; m3 /= n3;
  float v0 = dot(s0 / n0 - m0 * m0, vec3(1)), v1 = dot(s1 / n1 - m1 * m1, vec3(1));
  float v2 = dot(s2 / n2 - m2 * m2, vec3(1)), v3 = dot(s3 / n3 - m3 * m3, vec3(1));
  vec4 w = 1. / pow(vec4(v0, v1, v2, v3) * 400. + 1e-3, vec4(2.));
  vec3 col = (m0 * w.x + m1 * w.y + m2 * w.z + m3 * w.w) / (w.x + w.y + w.z + w.w);
  return mix(col, (m0 + m1 + m2 + m3) * .25, .3);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 mx = ivec2(uRes) - 1;
  vec4 c0 = texelFetch(uC, p, 0);
  float d0 = depthOf(c0);
  float maxR = float(uR) * 5.;                        // the widest disc, in bake pixels
  float coc0 = cocOf(d0) * maxR;
  vec3 sharp = texelFetch(uI, p, 0).a > .5 ? c0.rgb : kuwahara(p, mx);
  // gather the discs that cover this pixel: a sample behind it may blur onto it only as far as its own blur reaches
  // (so the soft forest never spills over the sharp frog), a sample in front by its full disc (so near leaves do)
  vec3 acc = vec3(0.);
  float wsum = 0., front = 0.;
  const int N = 64;
  for (int i = 0; i < N; i++) {
    float fi = float(i) + .5;
    float r = sqrt(fi / float(N)) * maxR;
    float a = fi * 2.39996;
    ivec2 q = clamp(p + ivec2(round(vec2(cos(a), sin(a)) * r)), ivec2(0), mx);
    vec4 cs = texelFetch(uC, q, 0);
    float ds = depthOf(cs);
    float cc = cocOf(ds) * maxR;
    float reach = ds > d0 ? min(cc, coc0) : cc;
    float w = smoothstep(r - 1.5, r + .5, reach);
    acc += cs.rgb * w; wsum += w;
    if (ds < d0 - .05) front += w;
  }
  vec3 blur = wsum > 0. ? acc / wsum : c0.rgb;
  float k = max(smoothstep(.6, 3.5, coc0), clamp(front / float(N) * 4., 0., 1.));
  o = vec4(mix(sharp, blur, k), c0.a);
}
`

/** The composite, every frame: seven layers of rain in curtains, broken into drops and kept off where leaves shelter
 * it, splashes where it lands, spray off the leaves' upper edges, rings on the stream, all blurred by their distance through the same lens, the leaves bobbing as drops
 * strike them, a drop gathering at the leaf tip over the frog and falling, drifting mist,
 * brush marks and the ordered dither on the 2px grid. */
export const RAINY_COMP_FS = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uC, uI;
uniform vec2 uRes;
uniform float uTime, uFade;
uniform vec2 uShift;
uniform vec2 uSunPx;
uniform float uDpr;
uniform vec3 uPaper;   // the ground the art melts into, read from CSS
uniform float uDusk;   // 0 on a light ground, 1 on a dark one: the wet day is dimmed into night
uniform vec3 uFrame;   // where the 1600 x 940 frame lies on the canvas: its origin and scale, in device px
const float LOGMAX = 13.305;

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h22(vec2 p) { float n = h21(p); return vec2(n, h21(p + n + 17.3)); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y); }
float fbm3(vec2 p) { return noise(p) * .57 + noise(p * 2.03 + 3.1) * .29 + noise(p * 4.1 + 7.7) * .14; }
vec2 tc(vec2 uv) { return vec2(uv.x, 1. - uv.y); }
float bayer4(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.));
  const float M[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
  return (M[q.x + q.y * 4] + .5) / 16.;
}
bool isMat(vec4 I, float m) { return abs(I.r * 16. - m) < .4 && I.a < .5; }
float depth(vec2 s) { return (exp(texture(uC, tc(s)).a * LOGMAX) - 1.) / 20.; }
// The info texture holds codes and packed bits, so it is read exactly, never filtered.
vec4 info(vec2 s) { vec2 sz = vec2(textureSize(uI, 0)); return texelFetch(uI, ivec2(clamp(tc(s) * sz, vec2(0.), sz - 1.)), 0); }
float phaseOf(vec4 I) { return float(int(I.b * 255. + .5) >> 4) / 16.; }
int shelterOf(vec4 I) { return int(I.b * 255. + .5) & 15; }
float T;
// The lens of the paint pass, focused on the frog: how blurred a distance is (0 sharp, 1 the widest disc), and the
// widest disc in CSS px. What the composite draws over the picture blurs with it, by its own distance.
const float FOCUS = .81, BLUR = 12.5;
float cocOf(float d) { return clamp(abs(1. - FOCUS / max(d, .05)) * 1.8 - .1, 0., 1.); }

// The leaves bob when the rain hits them: a heavy drop now and then, and a steady small tremble. In CSS px,
// mostly up and down, more toward the tip.
vec2 leafOff(float flex, float ph, float amp) {
  float hit = pow(max(0., sin(T * (1.3 + ph * .9) + ph * 40.)), 14.);
  float bob = sin(T * 13. + ph * 30.) * hit * 1.5 + sin(T * 2.6 + ph * 17.) * .3 + sin(T * 7.1 + ph * 9.) * .15;
  return vec2(.2 * bob, bob) * flex * flex * amp;
}
bool nearLeaf(vec4 I) { return isMat(I, 3.) || isMat(I, 9.); }
float ampOf(vec4 I) { return nearLeaf(I) ? 3.2 : 1.1; }
bool bobs(vec4 I) { return (nearLeaf(I) || isMat(I, 5.)) && I.g > .02; }

// The drop that gathers at the tip of the frog's leaf and falls, in frame units.
const vec2 TIP = vec2(914., 347.), LAND = vec2(915., 778.);

void main() {
  float cell = uDpr * 2.;
  vec2 fc0 = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cp = floor(fc0 / cell);
  vec2 fc = (cp + .5) * cell;
  vec2 uv = fc / uRes;
  T = uTime;
  // depth-aware parallax: the plants in front move, the walls of the forest behind hardly at all
  vec2 s = uv;
  for (int i = 0; i < 5; i++) s = uv - uShift / uRes * clamp(1.6 / (depth(s) + .6) - .08, 0., 1.);
  s = clamp(s, vec2(0.), vec2(1.));
  vec2 fs = s * uRes / uDpr;

  // ---------------- the leaves, struck by the rain ----------------
  vec2 k = uDpr / uRes;
  vec4 I0 = info(s);
  vec2 q1 = s - leafOff(1., phaseOf(I0), 3.2) * k;
  vec4 Iq = info(q1);
  if (bobs(Iq)) {
    vec2 q2 = s - leafOff(Iq.g, phaseOf(Iq), ampOf(Iq)) * k;
    vec4 I2 = info(q2);
    if (bobs(I2)) s = q2;
    else if (bobs(I0)) s -= leafOff(I0.g, phaseOf(I0), ampOf(I0)) * k;
  } else if (bobs(I0)) s -= leafOff(I0.g, phaseOf(I0), ampOf(I0)) * k;

  vec4 I = info(s);
  int shelter = shelterOf(I);
  float t = depth(s);

  // ---------------- rings on the stream ----------------
  vec3 col;
  float ring = 0.;
  if (isMat(I, 4.)) {
    vec2 rp = fs * vec2(1., 2.6);                        // rings lie flat: squashed in the view
    float G = 34.;
    vec2 g = floor(rp / G);
    vec2 off = vec2(0.);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 c = g + vec2(i, j);
      vec2 r = h22(c);
      float per = .7 + 1.1 * r.y;
      float age = fract(T / per + r.x);
      vec2 ctr = (c + .2 + .6 * h22(c + 3.3 + floor(T / per + r.x))) * G;
      vec2 dv = rp - ctr;
      float dd = length(dv);
      float rad = age * 26.;
      float rr = exp(-pow((dd - rad) / 2.2, 2.)) * (1. - age) * (1. - age);
      ring += rr;
      off += dv / max(dd, 1.) * rr;
    }
    float sharpW = 1. - .8 * cocOf(t);                    // out of focus, the rings soften into the water
    ring *= sharpW;
    s += off * 1.5 * k * vec2(1., .4) * sharpW;
  }
  vec4 C = texture(uC, tc(s));
  col = C.rgb;
  col += vec3(.14, .16, .15) * clamp(ring, 0., 1.) * .9;

  // ---------------- splashes where the drops land ----------------
  float near = clamp(1.1 / max(t, .2), .35, 1.6);
  if (t < 5. && I.a < .5 && !isMat(I, 4.) && !isMat(I, 7.) && !isMat(I, 8.) && !isMat(I, 9.)) {
    bool top = isMat(I, 3.);                                // the top of a leaf takes the most rain
    float up = top ? 1. : I.g;
    float G = 15. * near;
    vec2 g = floor(fs / G);
    float sp = 0.;
    for (int j = 0; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 c = g + vec2(i, j);
      vec2 r = h22(c + 7.7);
      if (r.y > (top ? .9 : .5)) continue;
      float per = (top ? .45 : .8) + 1.2 * h21(c + 1.9);
      float n = floor(T / per + r.x);
      float age = fract(T / per + r.x) * per;           // seconds since it landed
      if (age > .16) continue;
      vec2 ctr = (c + .2 + .6 * h22(c + n * 1.7)) * G;
      vec2 dv = fs - ctr;
      float e = length(dv / vec2(1., .42));
      float rad = (1.5 + 30. * age) * near;
      // a crown of spray thrown up and out: the upper half of a ring, soft, gone in a sixth of a second
      float crown = smoothstep(1.3, 0., abs(e - rad)) * smoothstep(1., -1.5, dv.y) * (1. - age / .16);
      crown *= .55 + .45 * noise(vec2(atan(dv.y, dv.x) * 4., n));
      sp = max(sp, crown);
    }
    col = mix(col, vec3(.8, .85, .84), sp * smoothstep(.2, .6, up) * .75 * (1. - .85 * cocOf(t)));
  }

  // ---------------- spray off the leaves' upper edges ----------------
  // Where a leaf's top edge is just below this pixel (and nearer than what is here), drops strike it: now and then a
  // little burst of spray jumps up off the edge and falls back.
  {
    float dEdge = -1., tEdge = t;
    // this pixel on the leaf itself, at its very edge: it flashes when struck
    if (nearLeaf(I) && !nearLeaf(info(s - vec2(0., 2.) * k))) dEdge = 0.;
    for (int j = 1; j <= 7 && dEdge < 0.; j++) {
      vec2 sb = s + vec2(0., float(j) * 1.5) * k;
      vec4 Ib = info(sb);
      if (nearLeaf(Ib) && (!nearLeaf(I) || depth(sb) < t - .08)) { dEdge = float(j) * 1.5; tEdge = depth(sb); break; }
    }
    if (dEdge >= 0.) {
      float G = 6.;
      float cx = floor(fs.x / G);
      vec2 r = h22(vec2(cx, 41.));
      float per = .35 + .9 * r.y;
      float n = floor(T / per + r.x);
      float age = fract(T / per + r.x) * per;
      if (age < .25 && h21(vec2(cx, n)) < .7) {
        float x0 = (cx + .2 + .6 * h21(vec2(cx + 9., n))) * G;
        float fadeA = (1. - age / .25) * (1. - .85 * cocOf(tEdge));   // and fainter as the leaf is out of focus
        if (dEdge == 0.) col = mix(col, vec3(.8, .87, .84), smoothstep(3., 0., abs(fs.x - x0)) * fadeA * smoothstep(.1, .0, age) * .8);
        float hgt = 1.5 + 80. * age - 280. * age * age;             // up and back down
        for (int d = 0; d < 3; d++) {
          float fd = float(d);
          float dx = (fd - 1.) * (2.5 + 14. * age);
          float dot_ = smoothstep(2., .6, length(vec2(fs.x - x0 - dx, dEdge - hgt * (1. - .3 * abs(fd - 1.)))));
          col = mix(col, vec3(.84, .9, .88), dot_ * .85 * fadeA);
        }
      }
    }
  }

  // ---------------- the drip from the frog's leaf ----------------
  {
    vec2 tip = (uFrame.xy + TIP * uFrame.z) / uDpr, land = (uFrame.xy + LAND * uFrame.z) / uDpr;
    float zs = uFrame.z / uDpr;                          // CSS px per frame unit
    float per = 1.9, ph = fract(T / per) * per;
    float grow = smoothstep(0., 1.5, ph);
    vec2 dp;
    float r;
    if (ph < 1.5) { dp = fc / uDpr - tip - vec2(0., 2. + 4. * grow) * zs; dp.y *= 1. - .25 * grow; r = (1.5 + 3. * grow) * zs; }
    else {
      float f = (ph - 1.5) / .4;                           // falling, faster and faster
      vec2 at = mix(tip, land, f * f);
      dp = fc / uDpr - at; dp.y *= .5; r = 3.6 * zs;
    }
    float drop = smoothstep(r + .8, r - .6, length(dp));
    if (ph < 1.9) col = mix(col, vec3(.78, .84, .83), drop * .85);
    col += vec3(.5) * smoothstep(r * .5, 0., length(dp - vec2(-.35, -.35) * r)) * drop * .4;
  }

  // ---------------- mist and rain haze ----------------
  float far = smoothstep(1.5, 8., t) * (1. - I.a);
  float m = smoothstep(.35, .85, fbm3(vec2(fs.x * .003 - T * .02, fs.y * .009 + T * .005)));
  col = mix(col, vec3(.5, .56, .53), far * m * .22);
  float low = smoothstep(.55, 1., uv.y) * (1. - smoothstep(.4, 2.5, t));
  col = mix(col, vec3(.4, .46, .43), low * .08 * (.5 + m));

  // vignette, the paper fade, brush marks
  vec2 v = uv - .5;
  col *= 1. - .25 * smoothstep(.35, .85, length(v * vec2(1., .9)));
  col = mix(col, col * vec3(.45, .52, .68), uDusk * .62);
  col = mix(uPaper, col, uFade);
  if (I.a < .5) {
    float bs = fbm3(fc / cell * vec2(.035, .14) + vec2(fbm3(fc / cell * .02) * 3., 0.));
    float fine = noise(fc / cell * vec2(.18, .5));
    float nS = clamp(1. / t, 0., 1.);
    col *= 1. + (.1 + .12 * nS) * (bs - .5) + (.05 + .05 * nS) * (fine - .5);
  }

  // ---------------- the rain ----------------
  // Seven layers of streaks from 0.4m to 25m away, falling at a steady slant. Near ones are long, fast and few;
  // far ones short and dense. A streak shows only where nothing nearer than it stands in front, and not where a leaf
  // or a rock above it keeps the rain off (the nearest four layers, baked); it comes down in curtains, heavier in some
  // places than in others. The streaks are soft and broken along their length, so the dither turns them into
  // stippled runs of drops rather than drawn lines.
  vec2 sc = fc / uDpr;
  vec3 dim = mix(vec3(1.), vec3(.5, .56, .7), uDusk);
  float rain = 0.;
  for (int i = 0; i < 7; i++) {
    float fi = float(i);
    if (i < 4 && ((shelter >> i) & 1) == 1) continue;
    float D = .4 * pow(1.95, fi);
    float vy = 2400. / pow(D, .45);
    float L = clamp(150. / pow(D, .7), 9., 120.);
    float G = 30. / pow(1. + fi, .7);
    vec2 p = vec2(sc.x + sc.y * .07, sc.y);
    float cx = floor(p.x / G);
    vec2 r = h22(vec2(cx, fi * 31.));
    float P = L * (2.5 + 3.5 * r.y);
    float y = p.y - T * vy + r.x * 997.;
    float n = floor(y / P);
    float yy = y - n * P;
    if (h21(vec2(cx + n * 3.1, fi)) > .62) continue;
    float x0 = (cx + .15 + .7 * h21(vec2(cx, n + fi * 5.))) * G;
    float w = clamp(1.6 / pow(D, .35), .7, 1.8);
    float R = cocOf(D) * BLUR;                           // out of focus a streak spreads into a faint, wide smear
    float a = smoothstep(w + R + 1.2, 0., abs(p.x - x0)) * pow((w + 1.2) / (w + R + 1.2), .75);
    a *= smoothstep(-R, L * .3 + R, yy) * smoothstep(L + R, L * .55, yy);
    float drops = .35 + .65 * step(.35, h21(vec2(floor(yy / 3.), cx + n * 7. + fi)));   // broken into drops along its run
    a *= mix(drops, .8, smoothstep(1., 5., R));
    float curtain = .35 + .65 * smoothstep(.3, .75, noise(vec2(sc.x * .006 + fi * 3., T * .07 + fi)));
    a *= curtain * (1. - fi * .08);
    if (t < D) a = 0.;
    rain = max(rain, a);
  }
  // far off the rain is a sheet, not streaks: a fine, falling grain over the deep forest
  float sheet = smoothstep(.55, 1., noise(vec2(sc.x * .7, sc.y * .035 - T * 9.))) * smoothstep(2., 8., t) * (1. - I.a);
  float lum = dot(col, vec3(.3, .55, .15));
  col = mix(col, vec3(.8, .86, .85) * dim, clamp(rain * (.36 + .38 * (1. - lum)) + sheet * .12, 0., 1.));

  // onto a deep green ink and the paper, then the ordered dither on the 2px grid
  col = mix(vec3(.02, .04, .03), vec3(.95, .96, .945), col);
  const float L = 9.;
  // inside the rain the dither churns: its pattern jumps several times a second, block by block
  vec2 jit = floor(h22(floor(cp / 3.) + floor(T * 14.)) * 4.);
  float th = mix(bayer4(cp), bayer4(cp + jit), step(.06, rain + sheet * .5));
  col = floor(clamp(col, 0., 1.) * L + th) / L;
  o = vec4(col, 1.);
}
`
