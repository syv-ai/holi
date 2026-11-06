// Copied from the owner's design system (design-system/code/src/atmosphere/weather-mood/, v3.5.0), unchanged.
// GLSL for the night scene of landscape.ts, ported from the standalone footer (dunes-footer/index.html).
// Generated once and kept by hand since; the numbers inside are the scene's own (the dunes, the oryx, the moon, the
// violet of the night sky), not theme colours. The paint pass is shared with the others (PAINT_FS in sunny-glsl.ts).
//
// The same contract as the other scenes. The sun's uniforms carry the moon: uSun is its direction (low, ahead and a
// little right), uSunCol the moonlight and uSkyAmb the night sky's light, both set by sceneLight. Depth is the usual
// log(t) / log(30000). Materials are coded in sixteenths (mat / 16): 1 sand, 7 the oryx's coat, 8 horn, 9 its tail,
// 10 dry grass. The aux channel is how near the near crest the sand is (1 on it: the sand blows off there), how far
// down the tail or up a grass blade (they sway). The composite reads the painted picture unfiltered, so a parallax
// shift of a fraction of a pixel never blends the crest into the sky.

/** The bake: a gemsbok (oryx) in profile on a near dune crest, its long horns swept back, dry grass on the crest, rows
 * of dunes fading into violet haze behind, and a big low moon, so the oryx and the crests stand dark against the sky. */
export const NIGHT_BAKE_FS = `#version 300 es
precision highp float;
layout(location = 0) out vec4 outC;
layout(location = 1) out vec4 outI;
uniform vec2 uRes;
uniform float uScale;
uniform vec2 uOrigin;
uniform vec3 uSun;     // here the moon: low, ahead and to the right
uniform vec3 uCam;     // the eye, as its height above the sand under it
uniform vec3 uFw, uRt, uUp;
uniform float uTanH;
uniform vec3 uSunCol, uSkyAmb;   // moonlight and the night sky's light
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
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

// ---------------- the dunes ----------------
// Rows of dunes running across the view, each a sharp crest with a long gentle side and a steep slip face, further
// rows taller and wider. sgn: which way the slip face looks (+1 toward the camera). The near row is the one the oryx
// stands on: its gentle side comes down toward the eye.
float gCrest;     // how near the nearest crest this point is, 1 on it
float ridge(vec2 p, float z0, float H, float amp, float fq, float seed, float sgn) {
  float zc = z0 + amp * (sin(p.x * fq + seed) + .45 * sin(p.x * fq * 2.3 + seed * 1.7) + .2 * sin(p.x * fq * 5.1 + seed * 3.));
  float hgt = H * (.62 + .38 * sin(p.x * fq * .73 + seed * 2.1)) * (.85 + .3 * noise(vec2(p.x * fq * .4, seed)));
  float d = (p.y - zc) * sgn;                    // > 0 on the slip face's side
  float s = d > 0. ? d / (hgt * 1.55) : -d / (hgt * 4.2);
  float prof = d > 0. ? pow(max(1. - s, 0.), 1.25) : pow(max(1. - s, 0.), 1.9);
  return hgt * prof;
}
// The near crest, where the oryx stands: highest to the left, falling away to the right, its slip face away from us.
const vec2 ORYX = vec2(-3.6, -20.);
float nearZ(float x) { return -20. + .9 * sin(x * .11 + 1.1) - .5 * sin(x * .27 + .3) - (.9 * sin(-3.6 * .11 + 1.1) - .5 * sin(-3.6 * .27 + .3)); }
float nearDune(vec2 p) {
  float hgt = 3.1 - .16 * p.x - .004 * p.x * p.x + .25 * sin(p.x * .19);
  hgt = max(hgt, .3);
  float d = p.y - nearZ(p.x);                     // > 0 toward the eye
  float s = d > 0. ? d / 17. : -d / (hgt * 1.4);
  return hgt * (d > 0. ? pow(max(1. - s, 0.), 1.55) : pow(max(1. - s, 0.), 1.2));
}
float dunesH(vec2 p) {
  float n = nearDune(p);
  float h = n;
  gCrest = smoothstep(.6, 0., abs(p.y - nearZ(p.x))) * smoothstep(0., .8, n);
  h = max(h, ridge(p, -62., 5., 6., .035, 1.3, 1.));
  h = max(h, ridge(p, -125., 11., 14., .016, 4.1, -1.));
  h = max(h, ridge(p, -250., 22., 30., .0075, 2.2, 1.));
  h = max(h, ridge(p, -520., 36., 60., .0036, 5.7, -1.));
  h = max(h, ridge(p, -1050., 55., 110., .0018, .9, 1.));
  h = max(h, ridge(p, -2100., 75., 200., .0009, 3.3, -1.));
  return h + (fbm(p * .004, 3) - .5) * 6. * smoothstep(-40., -400., p.y);
}
// sand ripples in the wind, only near: small, sharp-backed waves across the slope
float ripples(vec2 p, float t) {
  float lod = 1. - smoothstep(14., 40., t);
  if (lod <= 0.) return 0.;
  vec2 q = p + (vec2(fbm(p * .35, 3), fbm(p * .35 + 4.1, 3)) - .5) * 2.4;
  float w = fract(dot(q, normalize(vec2(.35, 1.))) * 3.1 + noise(p * .6) * .6);
  return (pow(w, 2.2) - .35) * .014 * lod * (.6 + .4 * noise(p * .8));
}
float terrainH(vec2 p, float t) { float h = dunesH(p); return h + ripples(p, t) * (1. - gCrest); }   // the crest itself stays clean

// ---------------- the oryx ----------------
// A gemsbok standing on the crest in profile, head to the left, its long straight horns swept back.
// Local frame: x forward, y up from the sand under it, z to the side. mat 7 the coat, 8 horn, 9 the tail.
float gMat, gAux;
vec3 gQ;
float smin(float a, float b, float k) { float h = clamp(.5 + .5 * (b - a) / k, 0., 1.); return mix(b, a, h) - k * h * (1. - h); }
float sdEll(vec3 p, vec3 r) { float k0 = length(p / r), k1 = length(p / (r * r)); return k0 * (k0 - 1.) / k1; }
float sdCap(vec3 p, vec3 a, vec3 b, float r) { vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.); return length(pa - ba * h) - r; }
float sdTaper(vec3 p, vec3 a, vec3 b, float ra, float rb, out float h) { vec3 pa = p - a, ba = b - a; h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.); return length(pa - ba * h) - mix(ra, rb, h); }
float leg(vec3 q, vec3 a, vec3 k, vec3 f, float r0, float r1) {
  float h;
  float up = sdTaper(q, a, k, r0, r1 * 1.15, h);
  float lo = sdTaper(q, k, f, r1, r1 * .8, h);
  return smin(up, lo, .03);
}
float gOryxY;
const vec2 ORYX_DIR = vec2(-.97, -.24);    // facing left and a little away, looking out over the dunes
float oryxLocal(vec3 q) {
  vec3 qs = vec3(q.x, q.y, abs(q.z));
  float h;
  // the body: a deep chest, a straight back with a slight hump at the withers, a rounded rump
  float body = sdEll(q - vec3(0., .98, 0.), vec3(.7, .27, .22));
  body = smin(body, sdEll(q - vec3(.36, 1.01, 0.), vec3(.36, .3, .21)), .14);
  body = smin(body, sdEll(q - vec3(.3, 1.2, 0.), vec3(.25, .1, .12)), .1);         // the withers
  body = smin(body, sdEll(q - vec3(-.46, 1., 0.), vec3(.31, .27, .21)), .13);
  // the neck, thick at the shoulder, and the head carried forward and a little down
  float neck = sdTaper(q, vec3(.44, 1.08, 0.), vec3(.8, 1.4, 0.), .19, .1, h);
  body = smin(body, neck, .09);
  vec3 hq = q - vec3(.84, 1.44, 0.);
  hq.xy = rot(.62) * hq.xy;                                                         // the face points down and forward
  float head = sdEll(hq - vec3(.13, 0., 0.), vec3(.2, .08, .07));
  head = smin(head, sdEll(hq - vec3(.29, -.01, 0.), vec3(.07, .06, .055)), .05);    // the muzzle
  head = smin(head, sdEll(hq - vec3(.0, .02, 0.), vec3(.09, .09, .08)), .05);       // the poll
  float ears = sdEll(qs - vec3(.79, 1.5, .08), vec3(.075, .028, .03));
  body = smin(body, min(head, ears), .05);
  // legs: thin, the front ones straight, the hind ones bent at the hock; one front leg a little ahead
  float legs = leg(qs, vec3(.44, .86, .1), vec3(.47, .42, .085), vec3(.45, .03, .08), .058, .026);
  legs = min(legs, leg(q, vec3(.48, .86, -.1), vec3(.56, .42, -.085), vec3(.58, .03, -.08), .058, .026));
  legs = min(legs, leg(qs, vec3(-.5, .86, .1), vec3(-.62, .42, .085), vec3(-.55, .03, .08), .075, .026));
  float hooves = min(sdEll(qs - vec3(.46, .025, .08), vec3(.045, .028, .03)), sdEll(qs - vec3(-.54, .025, .08), vec3(.045, .028, .03)));
  hooves = min(hooves, sdEll(q - vec3(.59, .025, -.08), vec3(.045, .028, .03)));
  body = smin(body, legs, .05);
  float d = min(body, hooves); gMat = 7.; gAux = 0.;
  // the horns: long, straight, ringed near the base, swept back from the poll
  // two of them, in a narrow V, so both show against the sky
  float h2;
  float hn = sdTaper(q, vec3(.8, 1.52, .04), vec3(.16, 2.2, .17), .04, .011, h);
  float hn2 = sdTaper(q, vec3(.8, 1.52, -.04), vec3(.3, 2.27, -.17), .04, .011, h2);
  if (hn2 < hn) { hn = hn2; h = h2; }
  hn -= .006 * sin(h * 70.) * (1. - smoothstep(.3, .55, h));
  if (hn < d) { d = hn; gMat = 8.; gAux = h; }
  // the tail: hanging from the rump, a long black tuft at its end
  float tl = sdTaper(q, vec3(-.74, 1.06, 0.), vec3(-.8, .58, 0.), .028, .02, h);
  float along = h;
  float tuft = sdEll(q - vec3(-.8, .52, 0.), vec3(.05, .16, .04));
  tl = smin(tl, tuft, .04);
  if (tl < d) { d = tl; gMat = 9.; gAux = clamp((1.06 - q.y) / .6, 0., 1.); }
  return d;
}
float oryx(vec3 p) {
  vec3 dp = p - vec3(ORYX.x, gOryxY, ORYX.y);
  float bound = length(dp - vec3(0., 1.1, 0.)) - 1.5;
  if (bound > .3) return bound;
  vec3 q = vec3(dot(dp.xz, ORYX_DIR), dp.y, dot(dp.xz, vec2(-ORYX_DIR.y, ORYX_DIR.x)));
  gQ = q;
  return oryxLocal(q) * .8;
}

// ---------------- dry grass on the crest ----------------
// A few tufts of dry grass along the near crest, their blades fanned out and bent to the left by the wind.
// mat 10; aux is how far up the blade (0 at the root), so the composite can sway them.
const int TUFTS = 6;
float tuftX(int i) { return i == 0 ? -10.2 : i == 1 ? -8.1 : i == 2 ? -1.4 : i == 3 ? 1.2 : i == 4 ? 5.6 : 9.4; }
float gTuftY[TUFTS];
float grass(vec3 p) {
  float d = 1e9;
  for (int i = 0; i < TUFTS; i++) {
    float x = tuftX(i);
    vec3 c = vec3(x, gTuftY[i], nearZ(x) + .05);
    vec3 dp = p - c;
    float bound = length(dp - vec3(-.1, .35, 0.)) - 1.;
    if (bound > .2) { d = min(d, bound); continue; }
    float sz = 1.1 + .6 * h21(vec2(float(i), 2.));
    for (int j = 0; j < 9; j++) {
      float fj = float(j);
      vec2 r = h22(vec2(float(i) * 9. + fj, 4.));
      float a = (fj / 8. - .5) * 1.5 + (r.x - .5) * .3;                          // fanned out
      float H = (.28 + .3 * r.y) * sz;
      vec3 b = vec3((r.x - .5) * .2, 0., (r.y - .5) * .2);
      vec3 tip = b + vec3(sin(a) * H * .6 - .14 * H, cos(a) * H, (r.x - .5) * .2);   // and bent to the left
      float hh;
      float bl = sdTaper(dp, b, tip, .03, .006, hh);
      if (bl < d) { d = bl; gAux = hh; }
    }
  }
  return d;
}

// ---------------- scene distance ----------------
// mat: 1 sand, 7 the oryx's coat, 8 horn, 9 tail, 10 dry grass
float mapD(vec3 p, float t) {
  float h = terrainH(p.xz, t);
  float d = (p.y - h) * (t < 60. ? .5 : .4);
  gMat = 1.; gAux = 0.;
  if (t < 60.) {
    float od = oryx(p);                                // sets the oryx's material when it is near
    if (od < d) d = od; else { gMat = 1.; gAux = 0.; }
    float a = gAux;
    float gd = grass(p);
    if (gd < d) { d = gd; gMat = 10.; } else gAux = a;
  }
  return d;
}
float march(vec3 ro, vec3 rd, float tmax, float t0) {
  float t = t0, tp = t0;
  for (int i = 0; i < 400; i++) {
    float d = mapD(ro + rd * t, t);
    if (d < .0004 * t) {
      if (d < 0.) {
        float a = tp, b = t;
        for (int j = 0; j < 6; j++) { float m = (a + b) * .5; if (mapD(ro + rd * m, m) > 0.) a = m; else b = m; }
        t = b;
      }
      break;
    }
    if (t > tmax) break;
    tp = t;
    t += clamp(d * mix(1., 1.8, smoothstep(300., 2500., t)), .005, t < 40. ? .25 + t * .02 : 1e5);
  }
  return t;
}
vec3 calcNormal(vec3 p, float t) {
  float e = .002 + t * .0006; vec2 k = vec2(1, -1);
  return normalize(k.xyy * mapD(p + k.xyy * e, t) + k.yyx * mapD(p + k.yyx * e, t) + k.yxy * mapD(p + k.yxy * e, t) + k.xxx * mapD(p + k.xxx * e, t));
}
float softShadow(vec3 ro, vec3 rd, float tc) {
  float res = 1., t = .03;
  for (int i = 0; i < 80; i++) {
    vec3 p = ro + rd * t;
    float d = (p.y - terrainH(p.xz, tc + t * .5)) * .5;
    if (tc + t < 60.) d = min(d, min(oryx(p), grass(p)));
    res = min(res, 8. * d / t);
    t += clamp(d, .03 + t * .02, 300.);
    if (res < .002 || t > 6000.) break;
  }
  res = clamp(res, 0., 1.);
  return res * res * (3. - 2. * res);
}

// ---------------- the night sky ----------------
// Violet, paling toward the horizon and around the moon; a big, low full moon with its grey seas.
vec3 skyColor(vec3 rd, bool withMoon) {
  float y = max(rd.y, -.02);
  vec3 zen = vec3(.07, .045, .11), mid = vec3(.2, .12, .25), hor = vec3(.46, .3, .44);
  vec3 c = mix(hor, mid, smoothstep(-.01, .12, y));
  c = mix(c, zen, smoothstep(.08, .45, y));
  float mu = dot(rd, uSun);
  c += vec3(.5, .42, .55) * pow(max(mu, 0.), 24.) * .2 + vec3(.6, .52, .62) * pow(max(mu, 0.), 260.) * .25;   // the moon's halo
  if (withMoon) {
    const float R = .058;                                      // drawn big, as the eye sees a rising moon
    float a = acos(clamp(mu, -1., 1.));
    if (a < R + .004) {
      vec3 mx = normalize(cross(uSun, vec3(0., 1., 0.))), my = cross(mx, uSun);
      vec2 m = vec2(dot(rd, mx), dot(rd, my)) / R;            // on the disc, -1..1
      float seas = smoothstep(.45, .7, fbm(m * 1.6 + 2.3, 4)) * .55 + smoothstep(.55, .8, fbm(m * 3.4 + 7.1, 3)) * .25;
      float craters = 0.;
      for (int i = 0; i < 7; i++) {
        vec2 cc = (h22(vec2(float(i), 3.)) - .5) * 1.5, rr = vec2(.08 + .14 * h21(vec2(float(i), 9.)));
        craters += smoothstep(rr.x, rr.x * .6, length(m - cc)) * .22;
      }
      float limb = sqrt(max(0., 1. - dot(m, m)));
      vec3 moon = vec3(1., .97, .92) * (1. - seas * .32 - craters) * (.78 + .22 * limb);
      c = mix(c, moon * 1.15, smoothstep(R + .004, R - .002, a));
    }
  }
  return c;
}
vec3 fogCol(vec3 rd) {
  vec3 c = skyColor(vec3(rd.x, max(rd.y, 0.) * .6 + .01, rd.z), false);
  return c * vec3(.82, .78, .9);
}
float fogAmount(vec3 ro, vec3 rd, float t) {
  float a = .0011, b = .012;                           // haze lying low between the dunes, thinning with height
  float k = rd.y * b;
  float fo = abs(k) < 1e-6 ? a * exp(-ro.y * b) * t : a * exp(-ro.y * b) * (1. - exp(-t * k)) / k;
  return 1. - exp(-fo);
}

// ---------------- materials and light ----------------
vec3 sandAlbedo(vec3 p, float t) {
  float v = noise(p.xz * .08) * .6 + noise(p.xz * .9) * .4;
  return mix(vec3(.62, .44, .36), vec3(.72, .54, .42), v);
}
vec3 oryxAlbedo(vec3 q, vec3 n, float mat) {
  if (mat > 8.5) return vec3(.02, .018, .02);                                      // the tail: black
  if (mat > 7.5) return vec3(.05, .045, .045);                                     // horn
  vec3 grey = vec3(.2, .19, .19), black = vec3(.03, .027, .03), white = vec3(.36, .35, .34);
  vec3 c = grey;
  // the black band along the flank, the white belly below it
  float band = smoothstep(.02, 0., abs(q.y - (.8 + .05 * q.x)) - .05) * step(-.7, q.x) * step(q.x, .55);
  if (q.y < .76 + .05 * q.x && q.y > .6) c = white;
  // legs: black on the upper leg, white below the knee with a dark garter
  if (q.y < .7) c = q.y > .45 ? black : (abs(q.y - .3) < .03 ? black : white);
  c = mix(c, black, band);
  // the neck stripe and the face mask: black over the nose and through the eye, white between
  if (q.x > .6 && q.y > 1.) {
    vec3 hq = q - vec3(.84, 1.44, 0.); hq.xy = rot(.62) * hq.xy;
    float onHead = step(-.05, hq.x);
    float mask = step(abs(hq.y + .005 + .02 * hq.x), .028) + step(.2, hq.x);
    c = mix(c, onHead > .5 ? (mask > .5 ? black : white) : c, onHead);
    if (onHead < .5 && q.y < 1.35) c = mix(c, black, smoothstep(.06, .03, abs(q.z * 0. + (q.x - .62 - (q.y - 1.1) * .9))));
  }
  return c;
}

vec3 shadeHit(vec3 ro, vec3 rd, float t, out float mat, out float aux) {
  vec3 p = ro + rd * t;
  mapD(p, t); mat = gMat; aux = gAux;
  vec3 q = gQ;
  vec3 n = calcNormal(p, t);
  float sha = softShadow(p + n * .02, uSun, t);
  vec3 c;
  float dif = clamp(dot(n, uSun), 0., 1.);
  if (mat > 9.5) {                                     // dry grass: pale straw, lit through from behind
    vec3 alb = vec3(.3, .25, .17);
    c = alb * (uSunCol * (abs(dot(n, uSun)) * .6 + .25) * sha + uSkyAmb * 1.2);
  } else if (mat > 6.5) {
    vec3 alb = oryxAlbedo(q, n, mat);
    float wrap = clamp((dot(n, uSun) + .3) / 1.3, 0., 1.);
    c = alb * (uSunCol * wrap * sha * 1.3 + uSkyAmb * (.5 + .5 * n.y) * 1.1);
    // backlit: a thin bright rim where the moon grazes the coat along the silhouette
    float rim = pow(1. - clamp(dot(-rd, n), 0., 1.), 3.) * clamp(dot(n, uSun) + .5, 0., 1.);
    c += uSunCol * rim * (mat > 8.5 ? .35 : .6) * sha;
  } else {
    vec3 alb = sandAlbedo(p, t);
    vec3 amb = uSkyAmb * (.5 + .5 * n.y);
    c = alb * (uSunCol * dif * sha * 1.25 + amb * 1.2);
    // the sand glows a little where the moon skims a crest
    c += uSunCol * pow(dif, 4.) * sha * .08 * smoothstep(.2, .8, gCrest + .3);
    aux = gCrest;
  }
  return c;
}

void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 sp = (fc - uOrigin) / uScale;                 // scene units 1600 x 940
  vec2 ndc = vec2((sp.x - 800.) / 470., (470. - sp.y) / 470.);
  vec3 rd = normalize(uFw + (ndc.x * uRt + ndc.y * uUp) * uTanH);
  vec3 ro = vec3(uCam.x, uCam.y + terrainH(uCam.xz, 0.), uCam.z);
  gOryxY = dunesH(ORYX) - .03;
  for (int i = 0; i < TUFTS; i++) gTuftY[i] = dunesH(vec2(tuftX(i), nearZ(tuftX(i)) + .05)) - .04;

  float t = march(ro, rd, 30000., .2);
  vec3 col; float mat = 0., aux = 0.;
  float isSky = 0.;
  if (t < 30000.) {
    col = shadeHit(ro, rd, t, mat, aux);
    col = mix(col, fogCol(rd), fogAmount(ro, rd, t));
  } else {
    col = skyColor(rd, true); isSky = 1.; t = 30000.;
  }

  // the night's grade: everything drawn toward violet, the lights kept pale
  col *= 1.15;
  col = clamp((col * (2.51 * col + .03)) / (col * (2.43 * col + .59) + .14), 0., 1.);
  col = pow(col, vec3(1. / 2.2));
  float l = dot(col, vec3(.299, .587, .114));
  col = mix(vec3(l) * vec3(1.02, .9, 1.12), col, isSky > .5 ? .8 : .62);
  col = mix(col, col * col * (3. - 2. * col), .25);
  if (isSky > .5) col = mix(col, uPaper, smoothstep(.22, .45, rd.y) * .85);

  outC = vec4(clamp(col, 0., 1.), log(max(t, 1.)) / LOGMAX);
  outI = vec4(isSky > .5 ? 0. : mat / 16., aux, 0., isSky);
}
`

/** The composite, every frame: stars twinkling, a shooting star now and then, sand blowing off the near crest, the
 * oryx's tail and the grass swaying in the wind, haze drifting between the dunes, the moon's glow, brush marks and the
 * ordered dither on the 2px grid. */
export const NIGHT_COMP_FS = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uC, uI;
uniform vec2 uRes;
uniform float uTime, uFade;
uniform vec2 uShift;
uniform vec2 uSunPx;   // the moon, in device px
uniform float uDpr;
uniform vec3 uPaper;   // the ground the art melts into, read from CSS
uniform float uDusk;   // 0 on a light ground, 1 on a dark one: the night deepens a little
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
// unfiltered, for the parallax: a blend of the crest's depth and the sky's would shift a sliver of crest into the sky
float depthN(vec2 s) { vec2 sz = vec2(textureSize(uC, 0)); return exp(texelFetch(uC, ivec2(clamp(tc(s) * sz, vec2(0.), sz - 1.)), 0).a * LOGMAX); }
float T;
float shiftOf(float d) { return clamp((25. / d - .3) / .7, 0., 1.); }

// The tail swishes: a slow sway, and now and then a flick, more toward the tuft. In CSS px.
vec2 tailOff(vec2 pos, float along) {
  float flick = pow(max(0., sin(T * .9 + 1.3)), 10.);
  float w = sin(T * 1.7) * .6 + sin(T * 9. - along * 3.) * flick * 1.6;
  float a = pow(along, 1.4);
  return vec2(a * 4.5 * w, -a * .8 * abs(w));
}
// the grass bends and springs back in the gusts, leaning with the wind (to the left)
vec2 grassOff(vec2 pos, float up) {
  float g = .5 + .5 * sin(T * .37 + pos.x * .002);
  float w = .6 * g + .4 * sin(T * 3.1 + pos.x * .05) * g;
  return vec2(-pow(up, 1.5) * 2.2 * w, 0.);
}
bool swings(vec4 I) { return (isMat(I, 9.) || isMat(I, 10.)) && I.g > .02; }
vec2 swingOff(vec4 I, vec2 pos, float g) { return isMat(I, 10.) ? grassOff(pos, g) : tailOff(pos, g); }

void main() {
  float cell = uDpr * 2.;
  vec2 fc0 = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cp = floor(fc0 / cell);
  vec2 fc = (cp + .5) * cell;
  vec2 uv = fc / uRes;
  T = uTime;
  // depth-aware parallax: the near dune and the oryx move, the far rows less and less, the sky not at all. Look for
  // the nearest layer whose own shift lands on this pixel (so the crest's edge never flickers between dune and sky),
  // then settle on it.
  vec2 s = uv;
  for (int i = 0; i <= 8; i++) {
    float w = 1. - float(i) / 8.;
    s = uv - uShift / uRes * w;
    if (shiftOf(depthN(s)) >= w - .07) break;
  }
  for (int i = 0; i < 3; i++) s = uv - uShift / uRes * shiftOf(depthN(s));
  s = clamp(s, vec2(0.), vec2(1.));
  vec2 fs = s * uRes / uDpr;                         // scene-fixed position in CSS px

  // ---------------- the tail ----------------
  vec2 k = uDpr / uRes;
  vec4 I0 = texture(uI, tc(s));
  bool moved = false;
  for (int m = 0; m < 2 && !moved; m++) {              // the tail's swing, then the grass's
    vec4 probe = vec4((m == 0 ? 9. : 10.) / 16., 1., 0., 0.);
    vec4 Iq = texture(uI, tc(s - swingOff(probe, fs, 1.) * k));
    if (swings(Iq) && abs(Iq.r - probe.r) < .02) {
      vec2 q2 = s - swingOff(Iq, fs, Iq.g) * k;
      if (swings(texture(uI, tc(q2)))) { s = q2; moved = true; }
    }
  }
  if (!moved && swings(I0)) s -= swingOff(I0, fs, I0.g) * k;   // it swung away: what was behind it

  // read unfiltered: a parallax shift of a fraction of a pixel would otherwise blend the crest into the sky
  vec2 szC = vec2(textureSize(uC, 0));
  ivec2 ip = ivec2(clamp(tc(s) * szC, vec2(0.), szC - 1.));
  vec4 C = texelFetch(uC, ip, 0);
  vec4 I = texelFetch(uI, ip, 0);
  vec3 col = C.rgb;
  float t = exp(C.a * LOGMAX);
  float sky = I.a;
  float dark = 1. - smoothstep(.3, .8, dot(col, vec3(.3, .55, .15)));   // stars show only on a dark sky

  // ---------------- stars ----------------
  // Fixed to the sky, a few bright and many faint, each twinkling at its own pace; fewer low down in the haze and
  // none in the moon's glare.
  vec2 sc = fc / uDpr;
  float mdist = length(fc - uSunPx) / uDpr;
  if (sky > .5) {
    float st = 0.;
    for (int l = 0; l < 2; l++) {
      float G = l == 0 ? 9. : 23.;
      vec2 g = floor(sc / G);
      vec2 r = h22(g + float(l) * 41.);
      if (r.x < (l == 0 ? .5 : .6)) continue;
      vec2 c = (g + .2 + .6 * h22(g + 7.3 + float(l))) * G;
      float b = pow(h21(g + 3.1 + float(l) * 9.), l == 0 ? 3. : 1.5);
      float tw = .55 + .45 * sin(T * (1.3 + 3. * r.y) + r.x * 40.);
      float rr = l == 0 ? .9 : 1.25;
      float dd = length(sc - c);
      float a = smoothstep(rr, rr * .2, dd) * b * tw;
      if (l == 1) a += smoothstep(4., 0., abs(sc.x - c.x)) * smoothstep(.6, 0., abs(sc.y - c.y)) * b * tw * .25 + smoothstep(4., 0., abs(sc.y - c.y)) * smoothstep(.6, 0., abs(sc.x - c.x)) * b * tw * .25;   // a glint on the bright ones
      st = max(st, a);
    }
    st *= smoothstep(.3, .7, 1. - uv.y) * smoothstep(60., 160., mdist) * dark;
    col = mix(col, vec3(.97, .95, 1.), st * .9);

    // a shooting star now and then, high up, falling to the left
    float per = 7.3, n = floor(T / per), ph = fract(T / per) * per;
    vec2 r = h22(vec2(n, 5.));
    if (ph < .7 && r.y > .25) {
      vec2 a0 = vec2((.35 + .55 * r.x) * uRes.x / uDpr, (.06 + .14 * r.y) * uRes.y / uDpr);
      vec2 dir = normalize(vec2(-1., .38));
      float f = ph / .7;
      vec2 head = a0 + dir * f * 260.;
      vec2 rel = sc - head;
      float along = -dot(rel, dir), across = abs(dot(rel, vec2(-dir.y, dir.x)));
      float tail = smoothstep(90. * (.4 + f), 0., along) * step(0., along + 1.) * smoothstep(1.8, 0., across);
      col = mix(col, vec3(.98, .96, 1.), clamp(tail * sin(f * 3.14) * (.5 + .5 * dark) * 1.2, 0., 1.));
    }
  }

  // ---------------- sand blowing off the near crest ----------------
  // Above the near crest the wind lifts a thin veil of sand and carries it to the left, lit from behind by the
  // moon: soft, streaming wisps, thickest right over the crest and gone a few pixels above it.
  {
    float lift = 0.;
    for (int j = 1; j <= 10; j++) {
      vec4 Ib = texture(uI, tc(s + vec2(float(j) * 2.6, float(j) * 2.2) * k));
      lift = max(lift, (isMat(Ib, 1.) && Ib.g > .3 ? Ib.g : 0.) * (1. - float(j) / 11.));
    }
    if (lift > 0. && (t > 40. || sky > .5)) {
      float gust = .35 + .65 * smoothstep(.2, .9, .5 + .5 * sin(T * .37 + fs.x * .002));
      vec2 wp = vec2(fs.x * .011 + T * .8, fs.y * .045);
      wp += (fbm3(wp * .6 - T * .1) - .5) * vec2(1.6, .9);
      float veil = smoothstep(.3, .8, fbm3(wp));
      col = mix(col, vec3(.8, .72, .82), lift * veil * gust * .22);
    }
  }

  // ---------------- haze drifting between the rows ----------------
  float band = smoothstep(40., 160., t) * (1. - smoothstep(2500., 9000., t)) * (1. - sky);
  float m = smoothstep(.45, .85, fbm3(vec2(fs.x * .003 + T * .015, fs.y * .012 + C.a * 4.)));
  col = mix(col, vec3(.6, .46, .6), band * m * .18);

  // the moon's glow, faintly breathing in the haze
  float md = length(fc - uSunPx) / uRes.y;
  col += vec3(.55, .48, .62) * exp(-md * 7.) * .05 * (1. - sky * .5);

  // vignette, the paper fade, brush marks
  vec2 v = uv - .5;
  col *= 1. - .22 * smoothstep(.4, .85, length(v * vec2(1., .9)));
  col *= mix(1., .86, uDusk);                                             // a dark page deepens the night a little
  col = mix(uPaper, col, uFade);
  if (sky < .5) {
    float bs = fbm3(fc / cell * vec2(.035, .14) + vec2(fbm3(fc / cell * .02) * 3., 0.));
    float fine = noise(fc / cell * vec2(.18, .5));
    float nS = clamp(60. / t, 0., 1.);
    col *= 1. + (.08 + .1 * nS) * (bs - .5) + (.05 + .04 * nS) * (fine - .5);
  }

  // onto a violet ink and a pale paper, then the ordered dither on the 2px grid
  col = mix(vec3(.035, .025, .055), vec3(.97, .95, .97), col);
  const float L = 9.;
  col = floor(clamp(col, 0., 1.) * L + bayer4(cp)) / L;
  o = vec4(col, 1.);
}
`
