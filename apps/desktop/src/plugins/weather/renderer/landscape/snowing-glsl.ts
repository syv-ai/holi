// Copied from the owner's design system (design-system/code/src/atmosphere/weather-mood/, v3.5.0), unchanged.
// GLSL for the snowing scene of landscape.ts (the Himalaya), ported from the standalone footer (himalaya-footer/index.html).
// Generated once and kept by hand since; the numbers inside are the scene's own (the valley, the peaks, the snow, the
// yaks, the cold palette), not theme colours. The paint pass is shared with the terraces (PAINT_FS in sunny-glsl.ts).
//
// What the passes write is the same contract as the other scenes: colour + log depth, and material / aux / altitude /
// sky. Materials are coded in sixteenths here (mat / 16): 1 ground and rock, 7 yak fur, 8 a yak's load, 9 horn,
// 10 cairn stone, 11 prayer flag, 12 the pole and the string. The aux channel is how far the fur hangs, how far along a
// flag it is, or how much snow lies on the ground.

/** The bake: a high valley climbing to snow peaks under cloud, two yaks on the trail, cairns and a string of prayer
 * flags, in falling snow. */
export const HIMALAYA_BAKE_FS = `#version 300 es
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
const float LOGMAX = 10.309;      // log(30000)

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h22(vec2 p) { float n = h21(p); return vec2(n, h21(p + n + 17.3)); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
}
const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p, int o) { float s = 0., a = .5, w = 0.; for (int i = 0; i < 8; i++) { if (i >= o) break; s += a * noise(p); w += a; p = ROT * p + 3.1; a *= .5; } return s / w; }
float ridged(vec2 p, int o) { float s = 0., a = .5, w = 0.; for (int i = 0; i < 8; i++) { if (i >= o) break; float n = 1. - abs(2. * noise(p) - 1.); s += a * n * n; w += a; p = ROT * p + 1.7; a *= .5; } return s / w; }

// ---------------- the mountains ----------------
// A valley climbing away from the camera between moraine walls, and the high peaks beyond it, all in metres
// relative to the ground under the camera.
float peak(vec2 p, vec2 c, float H, float R, float sh) { return H * pow(max(0., 1. - length((p - c) / R)), sh); }
float mountains(vec2 p) {
  vec2 w = p + (vec2(fbm(p * .00035, 3), fbm(p * .00035 + 5.2, 3)) - .5) * 2600.;
  float h = 0.;
  h = max(h, peak(w, vec2(-2900., -9800.), 2350., 3600., 1.75));   // a sharp pyramid on the left
  h = max(h, peak(w, vec2(1600., -13500.), 2700., 5600., 1.35));   // the great massif
  h = max(h, peak(w, vec2(6400., -11000.), 2150., 4000., 1.55));   // its shoulder on the right
  h = max(h, peak(w, vec2(-8200., -14500.), 2400., 5200., 1.45));  // far left, in the haze
  h = max(h, 1150. * smoothstep(-5500., -10500., p.y) * (.55 + .5 * fbm(p * .0003 + 1.3, 3)));  // the ridge that ties them
  float r = ridged(w * .00085, 7);
  return h * 1.2 * (.68 + .55 * r);
}
float pathX(float z) { return 3. + 1.4 * sin(z * .055 + .4) + 2.5 * sin(z * .013); }
float valley(vec2 p) {
  float vx = 160. * sin(p.y * .0007 + .5) - 90.;
  float dx = abs(p.x - vx);
  float floorH = -220. * smoothstep(-150., -3500., p.y);          // the trail drops toward the valley
  float walls = pow(max(dx - 70. + p.y * .06, 0.), 1.12) * .075 * (1. - .5 * smoothstep(-800., -3000., p.y));   // low moraine walls, so the peaks stand over them
  walls *= .65 + .7 * fbm(p * .0025, 4);
  return floorH + walls + (fbm(p * .012, 4) - .5) * 12. * smoothstep(0., 40., dx + 20.);
}
float groundBase(vec2 p) { return valley(p) + mountains(p); }
float onPath(vec2 p) { return 1. - smoothstep(1., 2., abs(p.x - pathX(p.y))); }
// Rounded boulders scattered on the moraine, off the trail.
float boulders(vec2 p) {
  float h = 0.;
  vec2 g = floor(p / 3.);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 c = g + vec2(i, j);
    vec2 r = h22(c);
    if (r.x < .42) continue;
    vec2 o = (c + .5 + (h22(c + 3.1) - .5) * .7) * 3.;
    float rad = .3 + 1.2 * pow(h21(c + 7.), 2.);
    vec2 dp = (p - o) * vec2(1., 1.1 + .5 * r.y);
    float ang = atan(dp.y, dp.x);
    float rr = rad * (.72 + .4 * noise(vec2(ang * 1.7 + c.x * 3., c.y * 2.)));          // an irregular outline
    float dd = length(dp) / rr;
    float top = rad * (.42 + .3 * r.x) + dot(p - o, h22(c + 9.) - .5) * .4;             // a tilted top
    float bh = top * (1. - smoothstep(.62, 1., dd));                                     // steep sides, a hard shoulder
    bh *= .82 + .36 * abs(noise((p - o) * 1.4 + c) - .5) * 2.;                          // broken into facets
    h = max(h, bh - .06);
  }
  return h > 0. ? h + (noise(p * 5.) - .5) * .06 + (noise(p * 13.) - .5) * .025 : 0.;
}
float gSnow, gAlt;
float terrainH(vec2 p, float t) {
  float h = groundBase(p);
  gAlt = h;
  float lod = 1. - smoothstep(70., 240., t);
  float mid = 1. - smoothstep(300., 1500., t);
  h += (fbm(p * .07, 4) - .5) * 2.4 * mid * smoothstep(-40., -2., -abs(p.x - pathX(p.y)) + 1.);
  if (lod > 0.) {
    float path = onPath(p);
    float rough = (fbm(p * .55, 4) - .5) * .45 + (noise(p * 2.3) - .5) * .1 + (noise(p * 7.) - .5) * .04 + boulders(p);
    h += mix(rough, (noise(p * 1.5) - .5) * .06 - .06, path) * lod;
  }
  return h;
}

// ---------------- the yaks ----------------
float gMat, gTyp, gYakMat, gYakHang, gYakPart;
float smin(float a, float b, float k) { float h = clamp(.5 + .5 * (b - a) / k, 0., 1.); return mix(b, a, h) - k * h * (1. - h); }
float sdEll(vec3 p, vec3 r) { float k0 = length(p / r), k1 = length(p / (r * r)); return k0 * (k0 - 1.) / k1; }
float sdCap(vec3 p, vec3 a, vec3 b, float r) { vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.); return length(pa - ba * h) - r; }
float sdRBox(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }

// Two yaks on the trail, loaded with sacks, their long winter fur hanging to the knees.
// Local frame: x forward, y up from the ground under the body, z to the side.
vec3 yakPos(int i) { float z = i == 0 ? -4.5 : -10.5; return vec3(pathX(z) + (i == 0 ? .35 : -.45), 0., z); }
vec2 yakDir(int i) { return i == 0 ? normalize(vec2(.82, .58)) : normalize(vec2(-.86, .52)); }
float gYakY[2];
float yakMat, yakHang, yakPart;
// Parts (yakPart): fur 0, legs 1, hooves 2; load (mat 8): pad 0, cloth 1, saddle wood 2.
vec3 gYakQ;
float yak(vec3 q, int idx) {
  vec3 qs = vec3(q.x, q.y, abs(q.z));
  float fi = float(idx);
  float stride = idx == 0 ? 1. : -1.;
  // the body: a high hump over the shoulders, the back sloping to a lower rump, the neck and head carried low
  float body = sdEll(q - vec3(-.1, 1.12, 0.), vec3(1.04, .48, .47));
  body = smin(body, sdEll(q - vec3(.4, 1.46, 0.), vec3(.52, .37, .37)), .26);
  body = smin(body, sdEll(q - vec3(-.74, 1.06, 0.), vec3(.44, .4, .42)), .2);
  body = smin(body, sdCap(q, vec3(.72, 1.24, 0.), vec3(1.12, .82, 0.), .31), .18);
  float head = sdEll(q - vec3(1.26, .7, 0.), vec3(.31, .27, .25));
  head = smin(head, sdEll(q - vec3(1.5, .5, 0.), vec3(.17, .15, .16)), .1);
  head = smin(head, sdEll(qs - vec3(1.2, .86, .2), vec3(.08, .05, .12)), .05);         // the ears under the horns
  // the hair: a skirt from the flanks, narrower than the body at the top, flaring to a ragged hem that hangs lowest
  // along the flank; and over all of it, long clumps of hair, ragged at every edge, not only at the hem
  float ang = atan(q.z, q.x);
  float side = abs(sin(ang));
  float hem = .5 - .2 * side + .1 * noise(vec2(ang * 9., fi * 5.)) + .07 * noise(vec2(ang * 33., 2.)) + .14 * pow(noise(vec2(ang * 70., 7.)), 3.);
  float down = clamp((1.02 - q.y) / .75, 0., 1.);
  float rad = length(q.xz / (vec2(.95, .46) * (1. + .22 * down)));
  float skirt = max(max((rad - 1.) * .45, hem - q.y), q.y - 1.08);
  float fur = smin(body, skirt, .2);
  fur = smin(fur, head, .1);
  float shag = .07 * (noise(vec2(ang * 16. + q.x * 2., q.y * 2. + fi)) - .5) + .035 * (noise(vec2(ang * 47., q.y * 5.)) - .5) + .015 * (noise(vec2(ang * 140., q.y * 9.)) - .5);
  fur += shag * (.45 + .55 * down);
  fur = min(fur, sdCap(q, vec3(-1.08, 1.12, 0.), vec3(-1.16, .48, 0.), .08 + .03 * noise(vec2(q.y * 9., fi))));   // the tail, bushy
  // legs below the hair, and dark hooves
  vec3 fa = vec3(.56, .75, .22), fb = vec3(.6 + .12 * stride, .07, .23);
  vec3 ra = vec3(-.68, .75, .22), rb = vec3(-.7 - .12 * stride, .07, .23);
  float legs = min(sdCap(qs, fa, fb, .085), sdCap(qs, ra, rb, .095));
  float hooves = min(sdEll(qs - fb + vec3(-.03, .04, 0.), vec3(.1, .06, .08)), sdEll(qs - rb + vec3(-.03, .04, 0.), vec3(.1, .06, .08)));
  // horns: out from the poll, curving up, the tips turning forward
  vec3 h0 = vec3(1.2, .9, .13), h1 = vec3(1.12, .98, .44), h2 = vec3(1.2, 1.24, .54), h3 = vec3(1.38, 1.36, .42);
  float horn = min(min(sdCap(qs, h0, h1, .06), sdCap(qs, h1, h2, .048)), sdCap(qs, h2, h3, .03));
  float d = fur; yakMat = 7.; yakPart = 0.;
  yakHang = down * smoothstep(.7, .95, rad) * (1. - smoothstep(1.05, 1.3, q.x));
  if (legs < d) { d = legs; yakHang = 0.; yakPart = 1.; }
  if (hooves < d) { d = hooves; yakHang = 0.; yakPart = 2.; }
  if (horn < d) { d = horn; yakMat = 9.; yakHang = 0.; }
  // the load: a cloth hung over the flanks, a quilted pad on the back, and a wooden saddle frame on top of it
  float cloth = max(max(abs(sdEll(q - vec3(-.12, 1.13, 0.), vec3(.64, .54, .56))) - .022, 1.16 - q.y + .04 * noise(vec2(q.x * 7., fi))), abs(q.x + .12) - .46);
  float pad = sdRBox(q - vec3(-.12, 1.67, 0.), vec3(.42, .05, .36), .05) + .01 * noise(vec2(q.x * 20., q.z * 20.));
  float bowF = sdCap(vec3(q.x - .14, q.y - 1.76 + .3 * q.z * q.z, q.z), vec3(0., 0., -.36), vec3(0., 0., .36), .035);
  float bowB = sdCap(vec3(q.x + .4, q.y - 1.76 + .3 * q.z * q.z, q.z), vec3(0., 0., -.36), vec3(0., 0., .36), .035);
  float wood = min(min(bowF, bowB), sdCap(qs, vec3(-.4, 1.8, .2), vec3(.14, 1.8, .2), .025));
  if (idx == 1) { wood = 1e9; pad += .02; }            // the far yak carries only its pad and cloth
  if (cloth < d) { d = cloth; yakMat = 8.; yakPart = 1.; yakHang = 0.; }
  if (pad < d) { d = pad; yakMat = 8.; yakPart = 0.; yakHang = 0.; }
  if (wood < d) { d = wood; yakMat = 8.; yakPart = 2.; yakHang = 0.; }
  return d * .7;                                       // the shaggy surface bends the field: step carefully
}
float yaks(vec3 p) {
  float d = 1e9;
  for (int i = 0; i < 2; i++) {
    vec3 c = yakPos(i); c.y = gYakY[i];
    vec3 dp = p - c;
    float bound = length(dp - vec3(0., 1., 0.)) - 2.2;
    if (bound > .5) { d = min(d, bound); continue; }
    vec2 f = yakDir(i);
    vec3 q = vec3(dot(dp.xz, f), dp.y, dot(dp.xz, vec2(-f.y, f.x)));
    float m = yak(q, i);
    if (m < d) { d = m; gTyp = float(i); gYakMat = yakMat; gYakHang = yakHang; gYakPart = yakPart; gYakQ = q; }
  }
  return d;
}

// A cairn by the trail: flat stones stacked, each a little smaller, offset and turned.
const vec2 CAIRN = vec2(-4.6, -9.), CAIRN2 = vec2(-21., -42.);
float gCairnY, gCairn2Y;
float cairnAt(vec3 p, vec2 c, float y0, float sc) {
  vec3 q = (p - vec3(c.x, y0, c.y)) / sc;
  float b = length(q - vec3(0., .8, 0.)) - 1.5;
  if (b > .4) return b;
  float d = 1e9, y = 0.;
  for (int i = 0; i < 7; i++) {
    float fi = float(i);
    float r = (.95 - fi * .1) * (.8 + .4 * h21(vec2(fi, 5.)));
    float th = .12 + .07 * h21(vec2(fi, 3.));
    y += th;
    vec2 off = (h22(vec2(fi, 7.)) - .5) * .32;
    vec3 lq = q - vec3(off.x, y, off.y);
    float a = h21(vec2(fi, 1.)) * 3.14;
    lq.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * lq.xz;
    float tl = (h21(vec2(fi, 4.)) - .5) * .35;                                  // each stone sits a little tilted
    lq.xy = mat2(cos(tl), -sin(tl), sin(tl), cos(tl)) * lq.xy;
    float st = sdEll(lq, vec3(r, th, r * (.68 + .22 * h21(vec2(fi, 9.)))));
    st += .025 * (noise(lq.xz * 5. + fi * 3.) - .5) + .012 * (noise(lq.xz * 14. + fi) - .5);
    d = min(d, st);
    y += th * .75;
  }
  return d * sc;
}
float cairn(vec3 p) { return min(cairnAt(p, CAIRN, gCairnY, 1.), cairnAt(p, CAIRN2, gCairn2Y, 1.35)); }

// Prayer flags: a pole on the cairn, and strings of flags running from its top down to the rocks, sagging under
// their own weight, the flags blown out sideways. mat 11 is a flag, mat 12 the pole and the strings.
const vec3 POLE_TOP = vec3(-21., 6.2, -42.);   // on the far cairn; y is above the ground there
// where each string is tied down, and how high above the ground there
vec3 flagTie(int i) { return i == 0 ? vec3(5.5, 1.2, -30.) : i == 1 ? vec3(-27., .6, -27.) : vec3(-2., .8, -64.); }
vec3 gTie[3];
vec3 gFlagEnd(int i) { return gTie[i]; }
float gFlagV, gFlagIdx;
vec3 flagStr(vec3 a, vec3 b, float sag, float s) { return mix(a, b, s) - vec3(0., sag * 4. * s * (1. - s), 0.); }
float flags(vec3 p) {
  vec3 top = vec3(POLE_TOP.x, gCairn2Y + POLE_TOP.y, POLE_TOP.z);
  float d = sdCap(p, vec3(POLE_TOP.x, gCairn2Y + .8, POLE_TOP.z), top, .05);   // the pole
  float best = d; gFlagV = -1.;
  for (int k = 0; k < 3; k++) {
    vec3 b = gFlagEnd(k); b.y += k == 1 ? 0. : 0.;
    vec3 lo = min(top, b) - vec3(.6, 1.6, .6), hi = max(top, b) + vec3(.6, .6, .6);
    vec3 cq = clamp(p, lo, hi);
    if (length(p - cq) > .5) { best = min(best, length(p - cq) + .3); continue; }
    float L = length(b - top), sag = .07 * L;
    // the nearest point on the string: sample, then refine
    float sb = 0., db = 1e9;
    for (int j = 0; j <= 16; j++) { float s = float(j) / 16.; float dd = length(p - flagStr(top, b, sag, s)); if (dd < db) { db = dd; sb = s; } }
    for (int j = 0; j < 3; j++) {
      float h = .25 / 16. / float(j + 1);
      float s0 = max(sb - h, 0.), s1 = min(sb + h, 1.);
      float d0 = length(p - flagStr(top, b, sag, s0)), d1 = length(p - flagStr(top, b, sag, s1));
      if (d0 < db) { db = d0; sb = s0; } if (d1 < db) { db = d1; sb = s1; }
    }
    vec3 P = flagStr(top, b, sag, sb);
    vec3 T = normalize(b - top - vec3(0., sag * 4. * (1. - 2. * sb), 0.));
    float strD = db - .007;
    if (strD < best) { best = strD; gFlagV = -1.; }
    // the flags hang below the string, blown out by the wind
    vec3 D = normalize(vec3(0., -1., 0.) - T * dot(T, vec3(0., -1., 0.)));
    vec3 Nn = normalize(cross(T, D));
    float bl = .75 + .2 * sin(sb * 23. + float(k));
    vec3 Db = D * cos(bl) + Nn * sin(bl), Nb = cross(T, Db);
    vec3 r = p - P;
    float sp = .5, along = sb * L;
    float idx = floor(along / sp);
    float u = along - (idx + .5) * sp;
    float v = dot(r, Db), w = dot(r, Nb);
    float fray = .03 * noise(vec2(u * 40., idx));
    float fl = max(max(abs(u) - sp * .43, abs(v - .25) - .24 + fray), abs(w) - .005);
    fl = max(fl, -v);                                   // only below the string
    if (idx < 1. || along > L - .3) fl = 1e9;           // none at the very ends
    if (fl < best) { best = fl; gFlagV = clamp(v / .49, 0., 1.); gFlagIdx = idx + float(k) * 7.; }
  }
  return best;
}

// ---------------- scene distance ----------------
// mat: 1 ground (rock, gravel, snow), 7 yak fur, 8 the load, 9 horn
float mapD(vec3 p, float t) {
  float h = terrainH(p.xz, t);
  float d = (p.y - h) * (t < 300. ? .5 : .38);
  gMat = 1.; gSnow = 0.;
  if (t < 110.) {
    float gt = gTyp;
    float dy = yaks(p);
    if (dy < d) { d = dy; gMat = gYakMat; } else gTyp = gt;
    float dc = cairn(p);
    if (dc < d) { d = dc; gMat = 10.; }
  }
  if (t > 15. && t < 110.) {
    float df = flags(p);
    if (df < d) { d = df; gMat = gFlagV < 0. ? 12. : 11.; }
  }
  return d;
}
float march(vec3 ro, vec3 rd, float tmax, float t0) {
  float t = t0, tp = t0;
  for (int i = 0; i < 420; i++) {
    float d = mapD(ro + rd * t, t);
    if (d < .0005 * t) {
      if (d < 0.) {
        float a = tp, b = t;
        for (int j = 0; j < 6; j++) { float m = (a + b) * .5; if (mapD(ro + rd * m, m) > 0.) a = m; else b = m; }
        t = b;
      }
      break;
    }
    if (t > tmax) break;
    tp = t;
    t += clamp(d * mix(1., 1.8, smoothstep(400., 3000., t)), .01, t < 60. ? .4 + t * .02 : 1e5);
  }
  return t;
}
vec3 calcNormal(vec3 p, float t) {
  float e = .004 + t * .0007; vec2 k = vec2(1, -1);
  return normalize(k.xyy * mapD(p + k.xyy * e, t) + k.yyx * mapD(p + k.yyx * e, t) + k.yxy * mapD(p + k.yxy * e, t) + k.xxx * mapD(p + k.xxx * e, t));
}
float softShadow(vec3 ro, vec3 rd, float tc) {
  float res = 1., t = .05;
  for (int i = 0; i < 90; i++) {
    vec3 p = ro + rd * t;
    float d = (p.y - terrainH(p.xz, tc + t * .5)) * .5;
    if (tc + t < 110.) d = min(d, min(min(yaks(p), cairn(p)), flags(p)));
    res = min(res, 5. * d / t);
    t += clamp(d, .04 + t * .02, 200.);
    if (res < .002 || t > 9000.) break;
  }
  res = clamp(res, 0., 1.);
  return res * res * (3. - 2. * res);
}
float calcAO(vec3 p, vec3 n, float t) {
  float occ = 0., sca = 1.;
  for (int i = 1; i <= 4; i++) { float hr = .08 * float(i) * float(i); occ += (hr - mapD(p + n * hr, t)) * sca; sca *= .6; }
  return clamp(1. - 1.4 * occ, 0., 1.);
}

// ---------------- atmosphere ----------------
const float RE = 6371e3, RA = 6471e3;
const vec3 BR = vec3(5.8e-6, 13.5e-6, 33.1e-6);
const vec3 BO = vec3(.65e-6, 1.88e-6, .085e-6);
const float BM = 21e-6, HR = 8000., HM = 1200.;
vec2 rsi(vec3 ro, vec3 rd, float r) { float b = dot(ro, rd), c = dot(ro, ro) - r * r, d = b * b - c; if (d < 0.) return vec2(1e9, -1e9); d = sqrt(d); return vec2(-b - d, -b + d); }
vec3 opticalSun(vec3 pos) {
  float dl = rsi(pos, uSun, RA).y / 6.; float lR = 0., lM = 0.;
  for (int j = 0; j < 6; j++) { float lh = length(pos + uSun * (dl * (float(j) + .5))) - RE; lR += exp(-lh / HR) * dl; lM += exp(-lh / HM) * dl; }
  return vec3(lR, lM, 0.);
}
vec3 atmosphere(vec3 rd) {
  vec3 ro = vec3(0., RE + 150., 0.);
  float tmax = rsi(ro, rd, RA).y;
  float ds = tmax / 12.; vec3 sR = vec3(0), sM = vec3(0); float oR = 0., oM = 0.;
  float mu = dot(rd, uSun);
  float pR = 3. / (16. * PI) * (1. + mu * mu);
  float g = .76; float pM = 3. / (8. * PI) * ((1. - g * g) * (1. + mu * mu)) / ((2. + g * g) * pow(1. + g * g - 2. * g * mu, 1.5));
  for (int i = 0; i < 12; i++) {
    vec3 pos = ro + rd * (ds * (float(i) + .5)); float hh = length(pos) - RE;
    float dR = exp(-hh / HR) * ds, dM = exp(-hh / HM) * ds; oR += dR; oM += dM;
    vec3 l = opticalSun(pos);
    vec3 att = exp(-(BR * (oR + l.x) + BO * (oR + l.x) + BM * 1.1 * (oM + l.y)));
    sR += dR * att; sM += dM * att;
  }
  return 22. * (sR * BR * pR + sM * BM * pM);
}

vec3 gSunCol, gSkyAmb;
// A low, heavy overcast with one thin break near the horizon where the cold sun shows through.
vec4 clouds(vec3 rd) {
  if (rd.y < .002) return vec4(0.);
  float t = 1800. / rd.y; vec2 pc = rd.xz * t;
  vec2 w = pc * .00022;
  w += vec2(fbm(w * .6 + 1.3, 3), fbm(w * .6 + 8.1, 3)) * 1.2 - .6;
  float n = fbm(w * vec2(.5, 1.4), 6);
  float mu = max(dot(rd, uSun), 0.);
  float gap = smoothstep(.02, .0, rd.y - .015) * smoothstep(.6, .95, mu);   // the break, low and toward the sun
  float dens = clamp(smoothstep(.12, .5, n) * smoothstep(.0, .03, rd.y) - gap * .55, 0., 1.);
  float thick = smoothstep(.4, .8, n);
  float lump = fbm(w * 3.1 + 4.4, 4);
  vec3 under = gSkyAmb * vec3(.8, .84, .9) * (1.25 - .75 * thick - .35 * lump) * (.78 + .18 * smoothstep(.22, .0, rd.y));
  vec3 rim = gSkyAmb * .9 + gSunCol * .6 * pow(mu, 12.);
  vec3 col = mix(rim, under, smoothstep(.15, .6, thick) * (1. - .55 * pow(mu, 10.)));
  return vec4(col, dens * .97);
}
vec3 skyColor(vec3 rd, bool withSun) {
  vec3 c = atmosphere(vec3(rd.x, max(rd.y, .002), rd.z));
  c = mix(c, vec3(dot(c, vec3(.3, .55, .15))) * vec3(.9, .97, 1.08), .55);   // a cold, washed sky
  c /= 1. + .9 * pow(max(dot(rd, uSun), 0.), 6.);
  if (withSun) {
    float mu = dot(rd, uSun);
    c += gSunCol * smoothstep(.99982, .99992, mu) * 1.2;
    c += gSunCol * pow(max(mu, 0.), 600.) * .25;
  }
  vec4 cl = clouds(rd);
  return mix(c, cl.rgb, cl.a);
}
float fogAmount(vec3 ro, vec3 rd, float t) {
  float a = .00003, b = .0008;                        // the air, thinning with height
  float k = rd.y * b;
  float fo = abs(k) < 1e-6 ? a * exp(-ro.y * b) * t : a * exp(-ro.y * b) * (1. - exp(-t * k)) / k;
  float a2 = .00025, b2 = .009, k2 = rd.y * b2;        // cloud lying in the valley
  fo += (abs(k2) < 1e-6 ? a2 * t : a2 * (1. - exp(-t * k2)) / k2) * smoothstep(400., 2500., t);
  fo += min(t, 4000.) * .00003 * smoothstep(0., 60., t);         // falling snow thickens the air
  return 1. - exp(-fo);
}

// ---------------- materials & lighting ----------------
// How much snow lies on a surface: on what faces up, more with height, none on steep faces; the trail is trodden.
float snowCover(vec3 p, vec3 n, float t) {
  float v = noise(p.xz * .9) * .6 + noise(p.xz * 4.1) * .4;
  float hi = smoothstep(150., 900., gAlt);
  float s = smoothstep(.7 - .35 * hi, .95 - .3 * hi, n.y + (v - .5) * .5);
  s *= mix(smoothstep(.5, .72, noise(p.xz * .3 + 3.)) * .8 + .2 * smoothstep(.85, .97, n.y), 1., hi);   // near: patches, and caps on the stones
  s *= 1. - onPath(p.xz) * .85 * (1. - smoothstep(60., 200., t));
  return clamp(s + hi * .35 * smoothstep(.35, .6, n.y), 0., 1.);
}
vec3 groundAlbedo(vec3 p, vec3 n, float t, float snow) {
  float v = noise(p.xz * 1.3), v2 = noise(p.xz * 6.1 + p.y);
  float peb = noise(p.xz * 17.) * .6 + noise(p.xz * 41.) * .4;
  vec3 rock = mix(vec3(.11, .095, .08), vec3(.27, .235, .19), v * .55 + v2 * .25 + peb * .2);
  rock *= .8 + .4 * smoothstep(.35, .75, peb) * (1. - smoothstep(30., 120., t));   // gravel, near
  rock = mix(rock, vec3(.045, .045, .048), smoothstep(.1, .6, gAlt / 1500.) * (1. - n.y * .6));   // dark faces up high
  vec3 path = mix(vec3(.17, .14, .11), vec3(.23, .2, .16), v2);
  rock = mix(rock, path, onPath(p.xz) * (1. - smoothstep(60., 200., t)));
  return mix(rock, vec3(.86, .89, .93), snow);
}
vec3 yakAlbedo(vec3 p, vec3 q, vec3 n, float idx, float mat, float hang, float part) {
  if (mat > 8.5) return mix(vec3(.5, .46, .38), vec3(.16, .13, .1), smoothstep(.35, .56, abs(q.z) + q.y * .1 - .1));   // horn, pale at the base
  if (mat > 7.5) {
    if (part > 1.5) return vec3(.2, .13, .08);                                                    // saddle wood
    if (part > .5) {                                                                              // the cloth: pink-red, a dark border
      vec3 cl = (idx < .5 ? vec3(.5, .1, .13) : vec3(.36, .07, .08)) * (.8 + .35 * noise(vec2(q.x * 9., q.y * 3.)));   // folds
      float edge = smoothstep(.06, .0, q.y - 1.2) + smoothstep(.36, .44, abs(q.x + .12));
      return mix(cl, cl * .35, clamp(edge, 0., 1.));
    }
    return vec3(.36, .36, .37) * (.85 + .3 * noise(vec2(q.x * 30., q.z * 30.)));               // the grey quilted pad
  }
  if (part > 1.5) return vec3(.02);                                                               // hooves
  vec3 c = idx < .5 ? vec3(.03, .025, .021) : vec3(.022, .02, .019);
  // hair: long streaks down the coat, and lighter, browner tips here and there
  float ang = atan(q.z, q.x);
  float str = noise(vec2(ang * 60., q.y * 2.)) * .6 + noise(vec2(ang * 150., q.y * 4.5)) * .4;
  c *= .7 + .6 * str;
  float tip = smoothstep(.62, .9, noise(vec2(ang * 30., q.y * 1.3 + idx * 3.)));
  c = mix(c, c * 2.4 + vec3(.03, .022, .014), tip * .45);
  // snow: lying on the back, and caught in the hair as specks
  float lie = smoothstep(.55, .85, n.y + (noise(q.xz * 9.) - .5) * .4);
  float specks = smoothstep(.78, .9, noise(vec2(ang * 90., q.y * 14.))) * (1. - hang * .5);
  return mix(c, vec3(.84, .87, .91), clamp(lie * .8 + specks * .5, 0., 1.));
}

vec3 shadeHit(vec3 ro, vec3 rd, float t, out float mat, out float aux, out float alt) {
  vec3 p = ro + rd * t;
  mapD(p, t); mat = gMat;
  float idx = gTyp, hang = gYakHang, part = gYakPart, ymat = gYakMat;
  vec3 yq = gYakQ;
  terrainH(p.xz, t); alt = gAlt;
  vec3 n = calcNormal(p, t);
  float sha = softShadow(p + n * .02, uSun, t);
  // the overcast breaks here and there: patches of sun move over the high slopes
  sha *= .3 + .7 * smoothstep(.38, .62, fbm(p.xz * .00018 + 2.1, 3));
  float ao = calcAO(p, n, t);
  vec3 c;
  if (mat > 10.5) {                                                    // prayer flags and their pole
    float fv = gFlagV, fi = gFlagIdx;
    vec3 alb;
    if (mat > 11.5) alb = vec3(.2, .19, .18);
    else {
      int ci = int(mod(fi, 5.));
      alb = ci == 0 ? vec3(.06, .16, .5) : ci == 1 ? vec3(.78, .76, .7) : ci == 2 ? vec3(.58, .07, .05) : ci == 3 ? vec3(.05, .34, .14) : vec3(.76, .6, .08);
      alb *= .85 + .3 * noise(vec2(fi * 7., fv * 9.));          // faded, printed cloth
    }
    float dif = abs(dot(n, uSun)) * sha;                         // thin cloth is lit from either side
    c = alb * (gSunCol * dif * 1.3 + gSkyAmb * 1.7 * ao) + alb * gSunCol * .25 * (mat < 11.5 ? 1. : 0.);   // and the light shows through it
    aux = mat < 11.5 ? fv : 0.;
  } else if (mat > 6.5 && mat < 9.5) {                                  // the yaks
    vec3 alb = yakAlbedo(p, yq, n, idx, mat, hang, part);
    float wrap = clamp((dot(n, uSun) + .45) / 1.45, 0., 1.);           // light soaks into fur
    float fur = mat < 7.5 ? 1. : 0.;
    float dif = mix(clamp(dot(n, uSun), 0., 1.), wrap, fur) * sha;
    c = alb * (gSunCol * dif * 1.5 + gSkyAmb * (.6 + .4 * n.y) * ao * 1.7);
    c += (gSunCol * .5 + gSkyAmb) * pow(1. - clamp(dot(-rd, n), 0., 1.), 3.) * .09 * fur * ao;   // a soft rim of light in the hair
    aux = mat < 7.5 ? hang : 0.;
  } else {
    float snow = snowCover(p, n, t);
    vec3 alb = groundAlbedo(p, n, t, snow);
    float dif = clamp(dot(n, uSun), 0., 1.) * sha;
    vec3 amb = gSkyAmb * (.55 + .45 * n.y) * ao;
    c = alb * (gSunCol * dif * 1.6 + amb * 1.7 + vec3(.06, .065, .075) * snow * ao);
    c += gSkyAmb * vec3(.85, .92, 1.08) * snow * .12 * ao;            // snow in shade goes blue
    aux = snow;
  }
  return c;
}

void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 sp = (fc - uOrigin) / uScale;                 // scene units 1600 x 940
  vec2 ndc = vec2((sp.x - 800.) / 470., (470. - sp.y) / 470.);
  vec3 rd = normalize(uFw + (ndc.x * uRt + ndc.y * uUp) * uTanH);
  gSunCol = uSunCol;
  gSkyAmb = uSkyAmb;
  // the eye stands uCam.y above the ground under it; the yaks stand on the trail
  vec3 ro = vec3(uCam.x, uCam.y + terrainH(uCam.xz, 0.), uCam.z);
  for (int i = 0; i < 2; i++) gYakY[i] = terrainH(yakPos(i).xz, 0.);
  gCairnY = terrainH(CAIRN, 0.) - .08;
  gCairn2Y = terrainH(CAIRN2, 0.) - .1;
  for (int i = 0; i < 3; i++) { vec3 e = flagTie(i); gTie[i] = vec3(e.x, terrainH(e.xz, 0.) + e.y, e.z); }

  float t = march(ro, rd, 30000., .3);
  vec3 col; float mat = 0., aux = 0., alt = 0.;
  float isSky = 0.;
  if (t < 30000.) {
    col = shadeHit(ro, rd, t, mat, aux, alt);
    float fo = fogAmount(ro, rd, t);
    vec3 fogc = skyColor(vec3(rd.x, max(rd.y, .002), rd.z), false);
    fogc = mix(fogc, vec3(dot(fogc, vec3(.3, .55, .15))) * vec3(.94, .98, 1.04), .7);
    col = mix(col, fogc, fo);
  } else {
    col = skyColor(rd, true); isSky = 1.; t = 30000.;
  }

  col *= 1.3;
  col = clamp((col * (2.51 * col + .03)) / (col * (2.43 * col + .59) + .14), 0., 1.);
  col = pow(col, vec3(1. / 2.2));
  float l = dot(col, vec3(.299, .587, .114));
  col = mix(vec3(l), col, isSky > .5 ? .4 : .72);
  col = mix(col, col * col * (3. - 2. * col), .3);
  col *= vec3(.96, .99, 1.03);
  col = mix(col * vec3(.92, .97, 1.08) + vec3(.01, .016, .026), col, smoothstep(.1, .55, l));
  if (isSky > .5) col = mix(col, uPaper, smoothstep(.2, .45, rd.y) * .85);

  outC = vec4(clamp(col, 0., 1.), log(max(t, 1.)) / LOGMAX);
  outI = vec4(isSky > .5 ? 0. : mat / 16., aux, clamp(alt / 3000., 0., 1.), isSky);
}
`

/** The composite, every frame: the yaks' fur and the flags in the wind, snow blown off the ridges, cloud over the
 * peaks, gusts that tear snow across the foreground, six layers of falling snow, brush marks and the ordered dither on
 * the 2px grid (churning where the snow blows). */
export const HIMALAYA_COMP_FS = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uC, uI;
uniform vec2 uRes;
uniform float uTime, uFade;
uniform vec2 uShift;
uniform vec2 uSunPx;
uniform float uDpr;
uniform vec3 uPaper;   // the ground the art melts into, read from CSS
uniform float uDusk;   // 0 on a light ground, 1 on a dark one: the snowy day is dimmed into night
const float LOGMAX = 10.309;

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
float depth(vec2 s) { return exp(texture(uC, tc(s)).a * LOGMAX); }
float T;

// How far the hanging fur has swung, in CSS px: more toward the hem, in waves that run along the flank, with gusts.
vec2 furOff(vec2 pos, float hang) {
  float w = sin(T * 1.8 + pos.y * .035 - pos.x * .02 + noise(vec2(pos.x * .3, 3.)) * 2.5);
  float g = .6 + .4 * sin(T * .43 + pos.x * .004);
  float strand = noise(vec2(pos.x * .45, T * .9)) - .5;
  float a = pow(hang, 1.4) * g;
  return vec2(a * (4.2 * w + 4. * strand), -a * 1.1 * abs(w));
}

// Prayer flags flap faster, in ripples that run from the string to the free edge.
vec2 flagOff(vec2 pos, float v) {
  float w = sin(T * 7.5 - v * 5. + pos.x * .12 + noise(vec2(pos.x * .05, T * .6)) * 4.);
  float g = .55 + .45 * sin(T * .7 + pos.x * .01);
  float a = pow(v, 1.2) * g;
  return vec2(a * 2.6 * w, a * (2.2 * sin(T * 5.3 + pos.x * .2) + 1.2));
}
bool hangs(vec4 I) { return (isMat(I, 7.) || isMat(I, 11.)) && I.g > .02; }
vec2 hangOff(vec4 I, vec2 pos, float g) { return isMat(I, 11.) ? flagOff(pos, g) : furOff(pos, g); }

void main() {
  float cell = uDpr * 2.;
  vec2 fc0 = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cp = floor(fc0 / cell);
  vec2 fc = (cp + .5) * cell;
  vec2 uv = fc / uRes;
  T = uTime;
  vec2 s = uv;
  // depth-aware parallax: the foreground moves, things from ~14 m back move less and less, so the thin far things (the flags, the pole) never tear
  for (int i = 0; i < 5; i++) s = uv - uShift / uRes * clamp((14. / depth(s) - .45) / .55, 0., 1.);   // still beyond ~30 m
  s = clamp(s, vec2(0.), vec2(1.));
  vec2 fs = s * uRes / uDpr;                         // scene-fixed position in CSS px

  // ---------------- the yaks' fur, in the wind ----------------
  // Find where this pixel's hair hung from: try the furthest swing first, then the swing of the hair found there.
  vec2 k = uDpr / uRes;
  vec4 I0 = texture(uI, tc(s));
  bool moved = false;
  for (int m = 0; m < 2 && !moved; m++) {             // the fur's swing, then the flags'
    vec4 probe = m == 0 ? vec4(7. / 16., 1., 0., 0.) : vec4(11. / 16., 1., 0., 0.);
    vec2 q1 = s - hangOff(probe, fs, 1.) * k;
    vec4 Iq = texture(uI, tc(q1));
    if (hangs(Iq) && abs(Iq.r - probe.r) < .02) {
      vec2 q2 = s - hangOff(Iq, fs, Iq.g) * k;
      vec4 I2 = texture(uI, tc(q2));
      if (hangs(I2)) { s = q2; moved = true; }
    }
  }
  if (!moved && hangs(I0)) s = s - hangOff(I0, fs, I0.g) * k;   // the hair or the cloth swung away: what was behind it

  vec4 C = texture(uC, tc(s));
  vec4 I = texture(uI, tc(s));
  vec3 col = C.rgb;
  float t = exp(C.a * LOGMAX);
  float near = clamp(60. / t, 0., 1.);
  if (isMat(I, 7.)) col *= 1. + .12 * pow(I.g, 1.5) * sin(T * 1.8 + fs.y * .035 - fs.x * .02);   // light moving in the hair

  // ---------------- snow blowing off the ridges ----------------
  float plume = 0.;
  if (I.a > .5 || I.b > .3) {
    for (int i = 1; i <= 8; i++) {
      vec4 Ip = texture(uI, tc(s + vec2(-float(i) * 9., float(i) * 3.) * cell / uRes));
      plume += (Ip.a < .5 && Ip.b > .45 ? Ip.g : 0.) * (1. - float(i) / 9.);
    }
    float streak = smoothstep(.4, .8, fbm3(vec2(fs.x * .012 - T * .35, fs.y * .06)));
    col = mix(col, vec3(.93, .95, .97), clamp(plume * .14, 0., 1.) * streak * .7);
  }

  // ---------------- cloud drifting over the peaks and down the valley ----------------
  float band = smoothstep(1500., 6000., t) * (1. - I.a * .6);
  float m = smoothstep(.4, .85, fbm3(vec2(fs.x * .0022 - T * .012, fs.y * .0055 + C.a * 3.)));
  col = mix(col, vec3(.84, .87, .9), band * m * .2);
  float veil = smoothstep(.45, .9, fbm3(vec2(fs.x * .0015 - T * .03, fs.y * .005 + T * .01)));
  col = mix(col, vec3(.86, .89, .91), veil * .06);

  // a weak sun behind the cloud: a dim, cold glow from above the left side
  float sd = length(fc - uSunPx) / uRes.y;
  col += vec3(.9, .94, 1.) * exp(-sd * 2.2) * .04;

  // vignette, the paper fade, brush marks
  vec2 v = uv - .5;
  col *= 1. - .2 * smoothstep(.4, .85, length(v * vec2(1., .9)));
  col = mix(col, col * vec3(.45, .52, .68), uDusk * .62);
  col = mix(uPaper, col, uFade);
  if (I.a < .5) {
    float bs = fbm3(fc / cell * vec2(.035, .14) + vec2(fbm3(fc / cell * .02) * 3., 0.));
    float fine = noise(fc / cell * vec2(.18, .5));
    float nS = clamp(120. / t, 0., 1.);
    col *= 1. + (.1 + .12 * nS) * (bs - .5) + (.05 + .05 * nS) * (fine - .5);
    col = mix(col, col * vec3(.97, 1., 1.04), smoothstep(.55, .75, bs) * .6);
  }

  vec3 dim = mix(vec3(1.), vec3(.5, .56, .7), uDusk);   // the blowing and falling snow, dimmed and cooled with the dusk
  // ---------------- the wind ----------------
  // Gusts come and go; while one passes, snow is torn off the ground and blown across the foreground in streaks,
  // and the near air thickens.
  float gust = smoothstep(.25, .9, .5 + .5 * sin(T * .55 + fs.x * .0015) * sin(T * .23 + 1.3));
  float nearG = (1. - smoothstep(8., 45., t)) * (1. - I.a);
  float low = smoothstep(.35, 1., uv.y);                                   // strongest low in the frame
  float reach = (.3 + .7 * gust) * max(nearG, low * .6);
  float drift = 0.;
  if (reach > .02) {
    vec2 wp = vec2(fs.x * .0045 - T * 1.9, fs.y * .02);
    wp += (fbm3(wp * .7 + T * .3) - .5) * vec2(3.2, 1.9);                   // the gust curls as it goes
    float sweep = fbm3(wp);
    float fine = noise(vec2(fs.x * .02 - T * 3.4, fs.y * .05 + sweep * 3.));
    drift = clamp(smoothstep(.48, .85, sweep) * reach * (.35 + 1.1 * fine), 0., 1.);   // wisps, not bands
  }
  col = mix(col, vec3(.9, .92, .95) * dim, drift * .45);
  col = mix(col, vec3(.86, .89, .92) * dim, (.06 + .14 * gust) * max(nearG * .8, low * .5));   // the near air, thick with snow

  // ---------------- falling snow ----------------
  // Six layers of flakes from 2.5 m to 70 m away. Near ones are big, soft and fast; far ones are specks. A flake
  // shows only where nothing nearer than it stands in front.
  vec2 sc = fc / uDpr;
  float snow = 0.;
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float D = 2.5 * pow(1.9, fi);
    float G = 70. / pow(1. + fi, .6);
    vec2 vel = vec2(72. / pow(D, .45), 125. / pow(D, .5));               // a steady slant with the wind
    vec2 p = sc - T * vel;
    vec2 cl = floor(p / G), f = p - cl * G;
    vec2 r = h22(cl + fi * 17.3);
    if (r.x > .72) continue;
    vec2 c = (.15 + .7 * h22(cl + 5.1 + fi)) * G;
    float rad = clamp(.012 / D * 1150. * (.6 + .8 * r.y), 1., 5.5);
    vec2 dir = normalize(vel), rel = f - c;
    float streak = 1. + .7 * (1. - fi / 5.);                              // near flakes blur a little along their path
    float a = smoothstep(rad, rad * (.3 + .3 * fi / 5.), length(vec2(dot(rel, vec2(-dir.y, dir.x)), dot(rel, dir) / streak)));
    if (t < D) a = 0.;
    snow = max(snow, a * (1. - fi * .1));
  }
  col = mix(col, vec3(.95, .96, .98) * dim, snow * .85);

  // onto a cold ink and the paper, then the ordered dither on the 2px grid
  col = mix(vec3(.06, .07, .085), vec3(.95, .96, .965), col);
  const float L = 9.;
  // inside the blowing snow the dither churns: its pattern jumps a few times a second, cell block by cell block
  vec2 jit = floor(h22(floor(cp / 6.) + floor(T * 11.)) * 4.);
  float th = mix(bayer4(cp), bayer4(cp + jit), step(.18, drift + snow * .5));
  col = floor(clamp(col, 0., 1.) * L + th) / L;
  o = vec4(col, 1.);
}
`
