// Copied from the owner's design system (design-system/code/src/atmosphere/weather-mood/, v3.5.0), unchanged.
// GLSL for the sunny scene of landscape.ts (the terraces), ported from the standalone footer (landscape-footer/index.html).
// Generated once and kept by hand since; the numbers inside are the scene's own (terrain, light, the painted palette), not theme colours.

/** The bake: the whole scene ray marched once into colour + depth and material info (two render targets). */
export const BAKE_FS = `#version 300 es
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
const float S = 1.1;              // terrace step height (m)
const vec2 HUT = vec2(96., -128.);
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

// ---------------- terrain ----------------
const vec2 BOWL = vec2(10., -150.);
// A terraced bowl right below the camera (its far side opens onto the valley),
// a jungle valley with palms, rolling hills, and a mountain range on the left.
float macroH(vec2 p) {
  vec2 d = (p - BOWL) * vec2(1., 1.2);
  float r = length(d);
  float open = smoothstep(.1, .85, -d.y / max(r, 1.));
  float rw = r + (fbm(p * .006, 3) - .5) * 60. + 10. * sin(atan(d.y, d.x) * 5. + 1.);
  float h = 34. * mix(1., .25, open) * smoothstep(-30., 200., rw) - 4.;
  h -= 16. * smoothstep(-260., -650., p.y);
  h += (fbm(p * .012, 3) - .5) * 5.;
  if (p.y > -700.) return h;
  float far = smoothstep(-700., -1600., p.y);
  float rg = smoothstep(-700., -850., p.y) * 40. * exp(-pow((p.y + 980. + 110. * sin(p.x * .0042 + 1.)) / 170., 2.)) * (.55 + .6 * noise(p * .004));
  rg = max(rg, 75. * exp(-pow((p.y + 1600. + 160. * sin(p.x * .0031 + 4.)) / 260., 2.)) * (.55 + .6 * noise(p * .003 + 2.)));
  rg = max(rg, 120. * exp(-pow((p.y + 2500. + 220. * sin(p.x * .0022 + 2.)) / 380., 2.)) * (.55 + .6 * noise(p * .002 + 5.)));
  h += rg;
  h += far * (10. + 65. * ridged(p * .0016, 4));
  if (p.y > -1800.) return h;
  h += smoothstep(-1800., -5000., p.y) * 150. * ridged(p * .0006 + 3., 4);
  if (p.y > -5000.) return h;
  float m = 1350. * exp(-length(p - vec2(-5600., -10500.)) / 2100.);
  m = max(m, 1180. * exp(-length(p - vec2(-2300., -12500.)) / 1900.));
  m = max(m, 720. * exp(-length(p - vec2(-3900., -11300.)) / 2600.));
  m = max(m, 430. * exp(-length(p - vec2(2600., -10500.)) / 2400.));
  m = max(m, 340. * exp(-length(p - vec2(5400., -12500.)) / 2600.));
  m *= (.8 + .32 * ridged(p * .00035 + 7., 4)) * .72;
  float r1 = smoothstep(-5000., -5800., p.y) * 520. * exp(-pow((p.y + 6900. + 700. * sin(p.x * .0005)) / 1400., 2.)) * (.4 + .75 * ridged(p * .0007 + 1., 4));
  float r2 = 1500. * exp(-pow((p.y + 15500. + 900. * sin(p.x * .00031 + 2.)) / 2800., 2.)) * (.45 + .65 * ridged(p * .00028 + 4., 4));
  return max(h, max(m, max(r1, r2)));
}
float jungleMask(vec2 p, float h) {
  float m = smoothstep(.58, .68, fbm(p * .008 + 4., 3)) * smoothstep(130., 210., length(p - vec2(0., -10.)));
  m = max(m, smoothstep(-300., -520., p.y));
  return m;
}
float crownF(vec2 p) {
  vec2 x = p / 5.2; vec2 n = floor(x), f = fract(x); float best = 0.;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(i, j); vec2 o = h22(n + g) * .8 + .1; vec2 r = g + o - f;
    float rad = .75 + .4 * h21(n + g + 5.);
    float d = length(r) / rad;
    float dm = max(0., 1. - d * d); best = max(best, pow(dm, .6) * (.7 + .3 * h21(n + g + 9.)));
  }
  return best;
}
// returns height; mat: 1 grass/soil, 2 rice, 3 water, 4 canopy/forest
float gLvl, gSeedl;
float terrain(vec2 p, float t, out float mat, out float typ) {
  float h = macroH(p);
  mat = 4.; typ = 0.; gSeedl = 0.;
  if (t > 2600.) return h + 3. * noise(p * .03);
  float jm = jungleMask(p, h);
  float tm = (1. - jm) * (1. - smoothstep(900., 1300., t));
  float H = h;
  float canopyAmp = 1. - smoothstep(1800., 2600., t);
  if (tm > 0.) {
    float hq = h / S; float k = floor(hq), f = fract(hq);
    float hT = S * (k + smoothstep(.85, 1., f));
    vec2 q = p + (vec2(noise(p * .04), noise(p * .04 + 7.)) - .5) * 12. + (vec2(noise(p * .013 + 3.), noise(p * .013 + 11.)) - .5) * mix(14., 34., smoothstep(160., 40., length(p)));
    vec2 csz = vec2(64., 24.);
    vec2 cell = floor(q / csz), cf = fract(q / csz);
    float r = h21(cell * 1.7 + k * 13.1);
    if (length(p - vec2(0., 6.)) < 36.) r *= .2;          // flooded, freshly planted paddy at your feet
    float flatA = 1. - smoothstep(.8, .86, f);
    float bund = .2 * smoothstep(0., .02, f) * (1. - smoothstep(.035, .085, f));
    float edge = min(min(cf.x, 1. - cf.x) * csz.x, min(cf.y, 1. - cf.y) * csz.y);
    float divb = .18 * (1. - smoothstep(.2, .5, edge)) * step(.7, h21(cell + 2.3));
    float plant = r < .13 ? .03 : (r < .76 ? .2 : (r < .94 ? .34 : .44));
    float rice = plant + (r < .13 ? 0. : .07 * noise(p * 2.2) * (1. - smoothstep(60., 260., t)));
    float bumps = max(bund, divb);
    H = mix(h, hT + flatA * max(rice, bumps), tm);
    typ = r;
    if (tm > .5) mat = (flatA < .5 || bumps > rice) ? 1. : (r < .13 ? 3. : 2.);
    gLvl = S * k + .03;
    gSeedl = (tm > .5 && r < .13 && flatA > .5 && h21(cell + 5.5) < .8) ? 1. : 0.;
  }
  if (jm > 0.) {
    float c = crownF(p) * mix(7., 13., smoothstep(-300., -500., p.y)) * canopyAmp;
    if (t < 500.) c += ((fbm(p * .6, 3) - .5) * 1.4 + (noise(p * 2.2) - .5) * .5) * smoothstep(1., 4., c);
    c *= smoothstep(.05, 1., jm);
    H += c;
    if (tm <= .5) mat = c > 1.2 * canopyAmp - .01 ? 4. : 1.;
  }
  return H;
}

// ---------------- palms ----------------
const float PC = 18.;
float palmSDF(vec3 q, float Hh, vec2 lean, float seed, float tc, out float part) {
  float s = clamp(q.y / Hh, 0., 1.);
  vec3 c = vec3(lean.x * s * s * Hh, s * Hh, lean.y * s * s * Hh);
  float dT = length(q - c) - (mix(.24, .16, s) + .14 * exp(-max(q.y, 0.) * 2.5));
  vec3 top = vec3(lean.x * Hh, Hh, lean.y * Hh);
  vec3 v = q - top;
  float bound = length(v) - 6.2;
  float dF = bound;
  float th = .035 + tc * .0006;                 // thicker far away so crowns don't vanish
  if (bound < .6) {
    dF = 1e9;
    for (int i = 0; i < 14; i++) {
      float fi = float(i);
      float az = fi * 2.39996 + seed * 6.28;
      float a0 = .02 + 1. * fract(fi * .618 + seed);          // launch angle: top fronds steep, lower ones flat
      float te = tan(a0);
      float L = 5.6 - 1.4 * fract(fi * .413 + seed);
      vec2 dir = vec2(cos(az), sin(az));
      float hl = L * mix(.9, .7, clamp(a0, 0., 1.));
      float X = dot(v.xz, dir), side = dot(v.xz, vec2(-dir.y, dir.x)), Y = v.y;
      float Xc = clamp(X, 0., hl), u = Xc / hl;
      float a0n = clamp(a0, 0., 1.);
      float tipY = hl * te * .62 * a0n * a0n - L * (.12 + .26 * (1. - a0n)) + hl * min(a0, 0.) * .9;        // every frond arches over and droops
      float kq = (hl * te - tipY) / (hl * hl);
      float yc = Xc * te - kq * Xc * Xc;
      float sl = te - 2. * kq * Xc;
      float width = .46 * pow(sin(PI * min(u * 1.05, 1.)), .9);
      if (tc < 170.) {
        // leaflets of random length give the frond a ragged, feathery edge
        float li = floor(X * 6.5 + abs(side) * 4.);
        float lr = h21(vec2(li, fi * 3. + (side > 0. ? 17. : 0.) + seed * 13.));
        width *= mix(1., .45 + .55 * lr, 1. - smoothstep(110., 170., tc));
      }
      float dv = (Y - yc + abs(side) * (.6 + .5 * u)) / sqrt(1. + sl * sl);
      float dd = (length(vec3(max(abs(side) - width, 0.), dv, X - Xc)) - th) * (tc < 170. ? .7 : 1.);
      dF = min(dF, dd);
    }
  }
  float dN = length(v - vec3(0., -.35, 0.)) - .5;
  part = dF < min(dT, dN) ? 1. : 0.;
  return min(min(dT, dF), dN);
}
float palmField(vec3 p, float hTerr, float tc, out float part) {
  part = -1.;
  if (p.y - hTerr > 26.) return p.y - hTerr - 24.;
  vec2 c = floor(p.xz / PC);
  vec2 lc = p.xz - (c + .5) * PC;
  float border = PC * .5 - max(abs(lc.x), abs(lc.y)) + .5 + tc * .004;
  float hs = h21(c * 3.17 + .5);
  vec2 cc = (c + .5) * PC;
  vec2 g2 = cc - vec2(105., -235.);
  float dens = .012 + .7 * exp(-dot(cc - BOWL, cc - BOWL) / (2. * 30. * 30.)) + .4 * exp(-dot(g2, g2) / (2. * 35. * 35.)) + .22 * smoothstep(-340., -520., cc.y) * smoothstep(.62, .8, noise(cc * .007 + 3.));
  if (hs > dens || c.y * PC < -640. || length(cc - vec2(0., -8.)) < 70.) return border;
  vec2 base2 = (c + .5) * PC + (h22(c + 4.1) - .5) * 3.;
  float hb = macroH(base2);
  float jm = jungleMask(base2, hb);
  if (jm > .5) { hb += 3.; }
  else hb = S * floor(hb / S);
  hb -= .5;
  float Hh = 10. + 8. * h21(c + 8.8) + (jm > .5 ? 6. : 0.);
  vec2 lean = (h22(c + 2.2) - .5) * min(.4, 4. / Hh);
  float dp = palmSDF(p - vec3(base2.x, hb, base2.y), Hh, lean, hs * 7.13, tc, part);
  if (border < dp) part = -1.;
  return min(dp, border);
}

// ---------------- bale (thatched pavilion) ----------------
float gHutY;
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }
float hutSDF(vec3 p, out float part) {
  vec3 q = p - vec3(HUT.x, gHutY, HUT.y);
  part = 0.;
  float bound = length(q - vec3(0., 2., 0.)) - 5.;
  if (bound > .5) return bound;
  float ca = cos(.55), sa = sin(.55); q.xz = mat2(ca, -sa, sa, ca) * q.xz;
  float d = sdBox(vec3(abs(q.x) - 1.6, q.y - 1.05, abs(q.z) - 1.2), vec3(.08, 1.05, .08));
  d = min(d, sdBox(q - vec3(0., .78, 0.), vec3(1.85, .07, 1.45)));
  vec3 r = q - vec3(0., 2.05, 0.);
  vec2 n = normalize(vec2(1., 1.25));
  float roof = max(dot(vec2(abs(r.x), r.y), n) - 2.6 * n.x, dot(vec2(abs(r.z), r.y), n) - 2.2 * n.x);
  roof = max(roof, max(-r.y, r.y - 1.75));
  if (roof < d) part = 1.;
  return min(d, roof);
}

// ---------------- scene distance ----------------
float gMat, gTyp;
float mapD(vec3 p, float t) {
  float m, ty;
  float h = terrain(p.xz, t, m, ty);
  float d = (p.y - h) * .42;
  gMat = m; gTyp = ty;
  if (t < 650.) { float part; float dp = palmField(p, h, t, part); if (dp < d) { d = dp; if (part > -.5) gMat = 5. + part; } }
  if (false) {
    float lvl = gLvl;
    vec3 q = p; q.y -= lvl; q.xz = mat2(.87, -.5, .5, .87) * q.xz;
    const float SP = .36;
    vec2 cell = floor(q.xz / SP + .5);
    vec2 lc = q.xz - cell * SP - (h22(cell) - .5) * .07;
    float hg = .1 + .06 * h21(cell + 3.);
    float yy = clamp(q.y, 0., hg);
    float ds = max(length(lc) - (.004 + .03 * pow(yy / hg, .7)), max(q.y - hg, -q.y)) * .75;
    float bd = SP * .5 - max(abs(q.x - cell.x * SP), abs(q.z - cell.y * SP)) + .03;
    if (ds < d) { d = ds; gMat = 2.; gTyp = .3; }
    d = min(d, bd);   // step limiter only, not a surface
  }
  float hp; float dh = hutSDF(p, hp); if (dh < d) { d = dh; gMat = 7. + hp; }
  return d;
}
float march(vec3 ro, vec3 rd, float tmax, float t0) {
  float t = t0;
  for (int i = 0; i < 420; i++) {
    float d = mapD(ro + rd * t, t);
    if (d < .0006 * t || t > tmax) break;
    t += max(d * mix(1., 1.9, smoothstep(120., 900., t)), .015);
  }
  return t;
}
vec3 calcNormal(vec3 p, float t) {
  float e = .012 + t * .0011; vec2 k = vec2(1, -1);
  return normalize(k.xyy * mapD(p + k.xyy * e, t) + k.yyx * mapD(p + k.yyx * e, t) + k.yxy * mapD(p + k.yxy * e, t) + k.xxx * mapD(p + k.xxx * e, t));
}
float softShadow(vec3 ro, vec3 rd, float tc) {
  float res = 1., t = .25;
  for (int i = 0; i < 96; i++) {
    float d = mapD(ro + rd * t, tc + t * .5);
    res = min(res, 9. * d / t);
    t += clamp(d, .25 + t * .012, 80.);
    if (res < .002 || t > 2600.) break;
  }
  res = clamp(res, 0., 1.);
  return res * res * (3. - 2. * res);
}
float calcAO(vec3 p, vec3 n, float t) {
  float occ = 0., sca = 1.;
  for (int i = 1; i <= 4; i++) { float hr = .35 * float(i) * float(i); occ += (hr - mapD(p + n * hr, t)) * sca; sca *= .6; }
  return clamp(1. - .55 * occ, 0., 1.);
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
vec3 sunTrans() { vec3 l = opticalSun(vec3(0., RE + 150., 0.)); return exp(-(BR * l.x + BO * l.x + BM * 1.1 * l.y)); }

vec3 gSunCol, gSkyAmb;
vec4 clouds(vec3 rd) {
  if (rd.y < .003) return vec4(0.);
  float t = 2600. / rd.y; vec2 pc = rd.xz * t;
  vec2 w = pc * .00016;
  w += vec2(fbm(w * .7 + 1.3, 3), fbm(w * .7 + 8.1, 3)) * 1.4 - .7;
  float n = fbm(w * vec2(.55, 1.6), 6);
  float dens = smoothstep(.43, .66, n) * smoothstep(.003, .03, rd.y);
  float mu = max(dot(rd, uSun), 0.);
  float thick = smoothstep(.48, .76, n);
  vec3 lit = gSunCol * (.55 + 1.6 * pow(mu, 6.) + 2.8 * pow(mu, 40.)) * vec3(1.1, .55, .32);
  vec3 shade = (gSkyAmb * .75 + gSunCol * .07) * vec3(.8, .72, .95);
  vec3 col = mix(lit, shade, thick * (.9 - .5 * mu));
  col += gSunCol * pow(mu, 28.) * (1. - thick) * 1.6;
  return vec4(col, dens * .95);
}
vec3 skyColor(vec3 rd, bool withSun) {
  vec3 c = atmosphere(vec3(rd.x, max(rd.y, .002), rd.z));
  if (withSun) {
    float mu = dot(rd, uSun);
    float disk = smoothstep(.99982, .99992, mu);
    c += gSunCol * disk * 9.;
    c += gSunCol * pow(max(mu, 0.), 900.) * 1.2;
  }
  vec4 cl = clouds(rd);
  return mix(c, cl.rgb, cl.a);
}
float fogAmount(vec3 ro, vec3 rd, float t) {
  float a = .00046, b = .015;
  float k = rd.y * b;
  float fo = abs(k) < 1e-5 ? a * exp(-ro.y * b) * t : a * exp(-ro.y * b) * (1. - exp(-t * k)) / k;
  // a second, denser layer that hugs the valley floor, so ridges and mountains stand in mist
  float a2 = .0011, b2 = .04, k2 = rd.y * b2;
  fo += (abs(k2) < 1e-5 ? a2 * exp(-ro.y * b2) * t : a2 * exp(-ro.y * b2) * (1. - exp(-t * k2)) / k2) * smoothstep(350., 1400., t);
  return 1. - exp(-fo);
}

// ---------------- materials & lighting ----------------
vec3 albedo(float mat, float typ, vec3 p, vec3 n) {
  float v = noise(p.xz * .35), v2 = noise(p.xz * 2.1);
  if (mat < 1.5) {                       // bunds, risers, ground
    vec3 grass = mix(vec3(.15, .25, .1), vec3(.22, .31, .14), v);
    return mix(vec3(.2, .19, .1), grass, .55 + .45 * smoothstep(.2, .7, n.y) * (.6 + .4 * v2));
  }
  if (mat < 2.5) {                       // rice by growth stage
    vec3 young = vec3(.27, .5, .15), mature = vec3(.17, .36, .11), ripe = vec3(.42, .43, .16);
    vec3 c = typ < .76 ? young : (typ < .94 ? mature : ripe);
    float rows = smoothstep(.25, .75, noise(vec2(p.x * .5 + p.z * .2, p.z * 2.6 - p.x * .4)));
    return c * (.85 + .3 * v) * (.9 + .2 * v2) * (.82 + .3 * rows);
  }
  if (mat < 3.5) return vec3(.16, .15, .1);   // water bed
  if (mat < 4.5) { vec3 f = mix(vec3(.04, .09, .05), vec3(.09, .16, .08), v) * (.8 + .4 * noise(p.xz * .12)); return mix(f, vec3(.05, .06, .075), smoothstep(250., 1000., p.y)); }
  if (mat < 5.5) return vec3(.1, .08, .06) * (.8 + .3 * noise(vec2(p.y * 6., p.x)));  // trunk
  if (mat < 6.5) return mix(vec3(.07, .13, .07), vec3(.13, .2, .1), v2);            // fronds
  if (mat < 7.5) return vec3(.22, .14, .08);                                         // posts
  return vec3(.42, .31, .16) * (.8 + .4 * noise(vec2(p.y * 9., p.x * 2. + p.z * 2.)));  // thatch
}
vec3 light(vec3 p, vec3 n, vec3 rd, float mat, float typ, float t, float sha, float ao) {
  vec3 alb = albedo(mat, typ, p, n);
  float dif = clamp(dot(n, uSun), 0., 1.) * sha;
  float sky = clamp(.55 + .45 * n.y, 0., 1.) * ao;
  if (mat > 5.5 && mat < 6.5) { dif = (.25 + .45 * abs(dot(n, uSun))) * sha; sky = .6 * ao; }  // thin leaves: lit from both sides
  float bou = clamp(.3 - .7 * dot(n, normalize(vec3(uSun.x, 0., uSun.z))), 0., 1.) * clamp(1. - n.y, 0., 1.) * ao;
  vec3 c = alb * (gSunCol * dif * 2.2 + gSkyAmb * sky * (mat < 2.5 ? 9.5 : 7.) + vec3(.3, .32, .2) * bou);
  // light glowing through leaves when looking toward the sun
  float foliage = (mat > 1.5 && mat < 2.5) || (mat > 3.5 && mat < 4.5) || (mat > 5.5 && mat < 6.5) ? 1. : 0.;
  float tr = pow(clamp(dot(rd, uSun), 0., 1.), 3.) * sha;
  c += foliage * gSunCol * alb * tr * vec3(.9, 1.3, .5) * (mat > 5.5 ? .45 : .15);
  if (mat > 1.5 && mat < 2.5) c += gSunCol * alb * sha * (.35 + .9 * pow(clamp(dot(rd, uSun), 0., 1.), 5.)) * vec3(1.1, 1.35, .45);
  // soft sheen on rice tips
  vec3 hv = normalize(uSun - rd);
  c += (mat > 1.5 && mat < 2.5 ? 1. : 0.) * gSunCol * pow(clamp(dot(n, hv), 0., 1.), 24.) * .12 * sha;
  return c;
}

vec3 shadeHit(vec3 ro, vec3 rd, float t, bool primary, out float mat, out float sunVis, out float glint) {
  vec3 p = ro + rd * t;
  mapD(p, t); mat = gMat; float typ = gTyp;
  vec3 n = calcNormal(p, t);
  // fine surface detail: rice plants, leaf clumps, grass
  if (t < 380. && mat < 4.5 && !(mat > 2.5 && mat < 3.5)) {
    float fs = mat < 1.5 ? 2.2 : (mat < 2.5 ? 4.5 : 1.1);
    float amp = (mat < 1.5 ? .35 : (mat < 2.5 ? .3 : .22)) * (1. - smoothstep(160., 380., t));
    vec2 q = p.xz * fs; float e = .08;
    float n0 = noise(q) + .5 * noise(q * 2.3), nx = noise(q + vec2(e, 0.)) + .5 * noise((q + vec2(e, 0.)) * 2.3), nz = noise(q + vec2(0., e)) + .5 * noise((q + vec2(0., e)) * 2.3);
    n = normalize(n + vec3(n0 - nx, 0., n0 - nz) / e * amp * .35);
  }
  float sha = (dot(n, uSun) > -.1 || mat > 4.5) ? softShadow(p + n * .08, uSun, t) : 0.;
  if (!primary) sha = mix(sha, 1., .2);
  float ao = primary ? calcAO(p, n, t) : .8;
  vec3 c = light(p, n, rd, mat, typ, t, sha, ao);
  sunVis = clamp(dot(n, uSun), 0., 1.) * sha;
  glint = 0.;
  if (primary && mat > 1.5 && mat < 2.5) {   // waxy rice leaves pick up the sky at grazing angles
    vec3 rr = reflect(rd, n); rr.y = abs(rr.y);
    float fr = .05 + .55 * pow(1. - clamp(dot(-rd, n), 0., 1.), 4.);
    c += skyColor(rr, false) * fr * .32 * ao;
  }
  if (mat > 2.5 && mat < 3.5) {          // flooded paddy: mirror + fresnel
    vec3 wn = n;
    if (wn.y > .9) wn = normalize(vec3((noise(p.xz * 1.5) - .5) * .012, 1., (noise(p.xz * 1.5 + 9.) - .5) * .012));
    vec3 rr = reflect(rd, wn);
    float fr = .16 + .84 * pow(1. - clamp(dot(-rd, wn), 0., 1.), 4.);
    vec3 refl;
    if (primary) {
      float tr = march(p + wn * .06, rr, 1500., .2);
      if (tr < 1500.) {
        vec3 rp = p + wn * .06 + rr * tr;
        mapD(rp, tr); float m2 = gMat, ty2 = gTyp;
        vec3 n2 = calcNormal(rp, tr);
        refl = light(rp, n2, rr, m2, ty2, tr, softShadow(rp + n2 * .1, uSun, tr) , .8);
        refl = mix(refl, skyColor(rr, false), fogAmount(p, rr, tr));
      } else refl = skyColor(rr, true);
    } else refl = skyColor(rr, false);
    c = mix(c * sha + c * .3, refl * vec3(1.06, 1.01, .9), fr);
    float ang = acos(clamp(dot(rr, uSun), -1., 1.));
    glint = max(exp(-ang * ang / (2. * .06 * .06)), .7 * exp(-ang * ang / (2. * .36 * .36)));
  }
  return c;
}

void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 sp = (fc - uOrigin) / uScale;                 // scene units 1600 x 940
  vec2 ndc = vec2((sp.x - 800.) / 470., (470. - sp.y) / 470.);
  vec3 rd = normalize(uFw + (ndc.x * uRt + ndc.y * uUp) * uTanH);
  vec3 ro = uCam;
  gHutY = S * floor(macroH(HUT) / S) - .04;
  gSunCol = uSunCol;
  gSkyAmb = uSkyAmb;

  float t = march(ro, rd, 30000., .5);
  vec3 col; float mat = 0., sunVis = 0., glint = 0.;
  float isSky = 0.;
  if (t < 30000.) {
    col = shadeHit(ro, rd, t, true, mat, sunVis, glint);
    float fo = fogAmount(ro, rd, t);
    vec3 fogc = skyColor(vec3(rd.x, max(rd.y, .002), rd.z), false);
    fogc = mix(fogc, vec3(dot(fogc, vec3(.3, .55, .15))) * vec3(.96, .99, .94), .55);   // soft cream-green haze
    col = mix(col, col * vec3(.95, 1.03, .98) + .015, smoothstep(60., 200., t) * (1. - smoothstep(700., 1500., t)));
    col = mix(col, fogc, fo);
  } else {
    col = skyColor(rd, true); isSky = 1.; t = 30000.;
  }

  // exposure, filmic tone map (ACES fit), gentle warm grade
  col *= 1.4 * (1. - .28 * pow(max(dot(rd, uSun), 0.), 24.));   // keep the sun area from burning out
  col = clamp((col * (2.51 * col + .03)) / (col * (2.43 * col + .59) + .14), 0., 1.);
  col = pow(col, vec3(1. / 2.2));
  col = col + (1. - col) * vec3(.05, .035, .03) * (1. - smoothstep(0., .35, col));
  col = mix(col, col * vec3(.99, 1.01, .98), .5);
  float l = dot(col, vec3(.299, .587, .114));
  col = mix(vec3(l), col, 1.04);
  col = mix(col * vec3(.94, .97, 1.06), col, smoothstep(.1, .5, l));  // cool the shadows a touch
  if (isSky < .5 && mat > 1.5 && mat < 2.5) { float l2 = dot(col, vec3(.299, .587, .114)); col = mix(vec3(l2), col, .92) * mix(1.04, 1., smoothstep(200., 800., t)); }
  if (isSky > .5) col = mix(col, uPaper, smoothstep(.15, .4, rd.y) * .88);

  outC = vec4(clamp(col, 0., 1.), log(max(t, 1.)) / LOGMAX);
  outI = vec4(isSky > .5 ? 0. : mat / 8., sunVis, glint, isSky);
}
`

/** The paint: a generalized Kuwahara filter run once over the bake, so hard lines melt into brush-like patches. */
export const PAINT_FS = `#version 300 es
precision highp float;
// One-time painterly pass over the baked image (generalized Kuwahara filter):
// each pixel takes the colour of its calmest neighbourhood, so thin hard lines
// melt into soft brush-like patches while big shapes keep their outline.
uniform sampler2D uC, uI;
uniform vec2 uRes;
uniform int uR;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 c0 = texelFetch(uC, p, 0);
  if (texelFetch(uI, p, 0).a > .5) { o = c0; return; }      // sky is already smooth
  ivec2 mx = ivec2(uRes) - 1;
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
  col = mix(col, (m0 + m1 + m2 + m3) * .25, .3);            // a touch of softness on top
  o = vec4(col, c0.a);
}
`

/** The composite, every frame: parallax, water, wind, mist, sun rays, flare, brush marks and the ordered dither. */
export const COMP_FS = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uC, uI;
uniform vec2 uRes;
uniform float uTime, uFade;
uniform vec2 uShift;
uniform vec2 uSunPx;
uniform float uDpr;
uniform vec3 uPaper;   // the ground the art melts into, read from CSS
uniform float uDusk;   // 0 on a light ground, 1 on a dark one: the day is dimmed into dusk
const float LOGMAX = 10.309;

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y); }
float fbm3(vec2 p) { return noise(p) * .57 + noise(p * 2.03 + 3.1) * .29 + noise(p * 4.1 + 7.7) * .14; }
vec2 tc(vec2 uv) { return vec2(uv.x, 1. - uv.y); }
// 4x4 Bayer threshold: a fixed, print-like dot pattern
float bayer4(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.));
  const float M[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
  return (M[q.x + q.y * 4] + .5) / 16.;
}
float bayer8(vec2 p) {   // 8x8 from nested 4x4 / 2x2
  vec2 a = mod(p, 2.), b = floor(mod(p, 8.) / 2.);
  float b2 = a.x == a.y ? (a.x < .5 ? 0. : 1.) : (a.x < .5 ? 3. : 2.);
  return (b2 * 16. + bayer4(b) * 16. - .5) / 64. + .5 / 64.;
}

void main() {
  float cell = uDpr * 2.;
  vec2 fc0 = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cp = floor(fc0 / cell);
  vec2 fc = (cp + .5) * cell;
  vec2 uv = fc / uRes;
  // depth-aware parallax: near things move more
  vec2 s = uv;
  for (int i = 0; i < 5; i++) {
    float t = exp(texture(uC, tc(s)).a * LOGMAX);
    s = uv - uShift / uRes * clamp(40. / t, 0., 1.);
  }
  s = clamp(s, vec2(0.), vec2(1.));
  vec4 C = texture(uC, tc(s));
  vec4 I = texture(uI, tc(s));
  vec3 col = C.rgb;
  vec3 fx = vec3(0.);   // light that may go brighter than the paper white
  float t = exp(C.a * LOGMAX);
  float mat = I.r * 8.;
  float near = clamp(60. / t, 0., 1.);

  // flooded paddies: ripple the reflection and sparkle along the sun path
  if (abs(mat - 3.) < .4) {
    float rip = (fbm3(vec2(fc.x * .012, fc.y * .09 - uTime * .9)) - .5) * (2. + 6. * near);
    vec2 s2 = s + vec2(rip, rip * .3) / uRes;
    vec4 C2 = texture(uC, tc(s2)); vec4 I2 = texture(uI, tc(s2));
    if (abs(I2.r * 8. - 3.) < .4) col = C2.rgb;
    float sp = pow(noise(fc * vec2(.22, .9) / (.4 + near) + vec2(uTime * 2.3, -uTime * .7)), 18.);
    fx += vec3(1., .9, .7) * sp * I.b * 2.5;
    fx += vec3(1., .84, .56) * pow(I.b, 1.4) * .32 * (.6 + .4 * sin(uTime * 1.7 + fc.x * .02));
  }
  // soft horizontal flare streaks off the brightest water
  float flare = 0.;
  for (int i = -9; i <= 9; i++) {
    vec4 Iq = texture(uI, tc(s + vec2(float(i) * 6. * cell / uRes.x, float(i * i) * .15 * cell / uRes.y)));
    flare += (abs(Iq.r * 8. - 3.) < .4 ? pow(Iq.b, 1.5) : 0.) * exp(-abs(float(i)) * .22);
  }
  float halo = 0.;   // soft round glow so lit pools bloom into the air above them
  for (int i = 1; i <= 6; i++) for (int j = -1; j <= 1; j++) {
    vec4 Iq = texture(uI, tc(s + vec2(float(j) * 7., float(i) * 5.) * cell / uRes));
    halo += (abs(Iq.r * 8. - 3.) < .4 ? Iq.b : 0.) * (1. - float(i) / 7.);
  }
  float tw = .7 + .3 * sin(uTime * 1.1 + fc.x * .009);
  fx += vec3(1., .74, .4) * halo * .07 * tw;
  fx += vec3(1., .72, .38) * flare * .3 * tw;
  // wind gusts rolling over the rice
  if (abs(mat - 2.) < .4) {
    float g = sin(fc.x * .006 - fc.y * .012 / (.2 + near) - uTime * 1.1 + fbm3(fc * .003) * 5.);
    float gust = smoothstep(.2, 1., g) * smoothstep(.35, .75, fbm3(fc * .0018 + vec2(uTime * .05, 0.)));
    col *= 1. + gust * (.06 + .12 * I.g);
    col += vec3(.05, .04, .0) * gust * I.g;
  }
  // drifting mist in the valley and between the hills
  float band = smoothstep(120., 300., t) * (1. - smoothstep(1200., 4000., t)) * (1. - I.a);
  float m = smoothstep(.42, .85, fbm3(vec2(uv.x * 5. + uTime * .012, uv.y * 26. + C.a * 9.)));
  vec3 mistC = mix(vec3(.95, .93, .86), vec3(1., .9, .72), exp(-length(fc - uSunPx) / (uRes.y * .5)));
  col = mix(col, mistC, band * m * .32);

  // sun rays: radial blur of the bright sky toward the sun
  vec2 dir = (uSunPx - fc) / uRes;
  float rays = 0., w = 1.;
  for (int i = 0; i < 40; i++) {
    vec2 q = uv + dir * (float(i) / 40.) * .9;
    vec4 cs = texture(uC, tc(q));
    float sky = step(.995, cs.a);
    rays += sky * smoothstep(.75, 1., dot(cs.rgb, vec3(.33))) * w;
    w *= .96;
  }
  rays /= 22.;
  float sd = length(fc - uSunPx) / uRes.y;
  col += vec3(1., .85, .6) * rays * .11 * (1. - I.a * .5) * exp(-sd * 1.6);
  // bloom around the sun
  col += vec3(1., .86, .62) * (exp(-sd * 9.) * .05 + exp(-sd * 2.6) * .02);

  // vignette and film grain
  vec2 v = uv - .5;
  col *= 1. - .2 * smoothstep(.4, .85, length(v * vec2(1., .9)));
  col = mix(col, col * vec3(.5, .56, .72), uDusk * .62);
  col = mix(uPaper, col, uFade);
  // brush marks on the land: soft, sideways-stretched value changes that the dither turns into texture
  if (I.a < .5) {
    float bs = fbm3(fc / cell * vec2(.035, .14) + vec2(fbm3(fc / cell * .02) * 3., 0.));
    float fine = noise(fc / cell * vec2(.18, .5));
    float nS = clamp(120. / t, 0., 1.);
    col *= .93 + (.1 + .12 * nS) * (bs - .5) + .07 + (.05 + .05 * nS) * (fine - .5) + .025;
    col = mix(col, col * vec3(.97, 1.02, .95), smoothstep(.55, .75, bs) * .6);
  }
  col = mix(vec3(.11, .13, .08), vec3(.965, .95, .91), col) + fx * uFade * (1. - uDusk * .5);
  // ordered dither onto a small palette of tones, on the 2px grid
  const float L = 9.;
  col = floor(clamp(col, 0., 1.) * L + bayer4(cp)) / L;
  o = vec4(col, 1.);
}
`
