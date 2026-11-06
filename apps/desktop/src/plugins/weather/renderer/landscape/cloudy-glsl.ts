// Copied from the owner's design system (design-system/code/src/atmosphere/weather-mood/, v3.5.0), unchanged.
// GLSL for the cloudy scene of landscape.ts (the coast), ported from the standalone footer (coast-footer/index.html). Generated
// once and kept by hand since; the numbers inside are the scene's own (the shelf, the sea, the overcast, the cold
// palette), not theme colours. The paint pass is shared with the terraces (PAINT_FS in sunny-glsl.ts).
//
// What the passes write is the same contract as the terraces: colour + log depth, and material / shore / glint / sky.
// Materials: 1 basalt, 3 sea, 4 cliff rock, 6 tide pool.

/** The bake: a shelf of basalt columns stepping into a cold sea, cliffs and a headland under a low overcast. */
export const COAST_BAKE_FS = `#version 300 es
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
const float COL = .46;            // basalt column width (m)

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 h22(vec2 p) { float n = h21(p); return vec2(n, h21(p + n + 17.3)); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
}
const mat2 ROT = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p, int o) { float s = 0., a = .5, w = 0.; for (int i = 0; i < 8; i++) { if (i >= o) break; s += a * noise(p); w += a; p = ROT * p + 3.1; a *= .5; } return s / w; }
float ridged(vec2 p, int o) { float s = 0., a = .5, w = 0.; for (int i = 0; i < 8; i++) { if (i >= o) break; float n = 1. - abs(2. * noise(p) - 1.); s += a * n * n; w += a; p = ROT * p + 1.7; a *= .5; } return s / w; }

// ---------------- the coast ----------------
// The shore line: land (the basalt platform) toward the camera, the sea beyond. Negative is sea.
float shoreZ(float x) { return -58. + 16. * sin(x * .021 + 1.3) + 9. * sin(x * .057) + (noise(vec2(x * .04, 3.)) - .5) * 14. - smoothstep(-40., -140., x) * 40.; }
// The macro height of the land the columns are cut from: a platform stepping down to the sea, rising into the cliffs on the left.
float macroLand(vec2 p) {
  float s = p.y - shoreZ(p.x);                     // metres inland of the shore
  float h = .3 + s * .045 + (fbm(p * .03, 3) - .5) * 1.6;
  h += 1.4 * smoothstep(-20., -70., p.x);          // the platform climbs toward the cliffs
  return h;
}
// The cliffs and headlands, in metres above the sea.
float cliffs(vec2 p) {
  // the near headland on the left: a grassy slope over a cliff of columns
  float e = p.x + 150. + 60. * sin(p.y * .004 + 1.) + (fbm(p * .01, 3) - .5) * 50.;
  float c = 48. * smoothstep(-4., -26., e) * smoothstep(-160., -330., p.y) * (1. - smoothstep(-1100., -1500., p.y));
  c *= .75 + .35 * fbm(p * .004 + 2., 3);
  c += 14. * smoothstep(-55., -160., e) * smoothstep(-80., -260., p.y) * ridged(p * .012, 3);
  // the far headland across the bay, and a low island off to the right, in the haze
  float far = 150. * exp(-pow((p.y + 2300. + 260. * sin(p.x * .0012)) / 420., 2.)) * smoothstep(250., -600., p.x) * (.55 + .6 * ridged(p * .0016, 4));
  float isl = 70. * exp(-length((p - vec2(1350., -3600.)) * vec2(1., 2.2)) / 380.);
  return max(c, max(far, isl));
}
// A hexagonal grid of columns: local position in the cell (column units), the cell's id, and the distance to its edge.
const vec2 HS = vec2(1., 1.7320508);
vec4 hexCell(vec2 p) {
  vec4 hC = floor(vec4(p, p - vec2(.5, 1.)) / HS.xyxy) + .5;
  vec4 h = vec4(p - hC.xy * HS, p - (hC.zw + .5) * HS);
  return dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, hC.xy) : vec4(h.zw, hC.zw + .5);
}
float hexEdge(vec2 l) { l = abs(l); return .5 - max(dot(l, HS * .5), l.x); }

// Tide pools: a few hollows in the shelf, placed across the view, with ragged edges.
float poolMask(vec2 c, float g) {
  vec2 w = c + (vec2(fbm(c * .35, 3), fbm(c * .35 + 4.7, 3)) - .5) * 3.;
  float m = 0.;
  m = max(m, smoothstep(1., .55, length((w - vec2(2.5, -4.5)) / (vec2(2.4, 1.6) * g))));
  m = max(m, smoothstep(1., .55, length((w - vec2(7.5, -14.)) / (vec2(4.6, 2.8) * g))));
  m = max(m, smoothstep(1., .55, length((w - vec2(-1.5, -19.)) / (vec2(3.6, 2.2) * g))));
  m = max(m, smoothstep(1., .55, length((w - vec2(-4.5, -9.5)) / (vec2(2.8, 1.7) * g))));
  m = max(m, smoothstep(1., .55, length((w - vec2(-8., -30.)) / (vec2(5.5, 2.8) * g))));
  return m;
}

// mat: 1 basalt (tops; walls are told apart by the normal), 3 sea, 4 cliff rock, 5 grass
float gShore, gTop;
float terrain(vec2 p, float t, out float mat, out float typ) {
  mat = 4.; typ = 0.; gShore = 0.;
  float cl = cliffs(p);
  float land = macroLand(p);
  float h = max(land, mix(land, cl, smoothstep(0., 6., cl)));
  // the platform dissolves into rough sea-worn rock beyond the shore, below the water
  h = mix(h, min(h, -.8 + .6 * noise(p * .3)), smoothstep(-.2, -6., p.y - shoreZ(p.x)) * (1. - smoothstep(4., 20., cl)));
  if (cl > 8.) {                                   // cliff faces: vertical jointing, grass on the gentle tops
    mat = 4.;
    float j = ridged(vec2(p.y * .22 + p.x * .05, p.x * .03), 3);   // vertical ribs of columns down the face
    h += j * 4. * smoothstep(8., 30., cl) * (1. - smoothstep(600., 1400., t));
    typ = cl;
    return h;
  }
  // columns, faded out with distance
  float lod = 1. - smoothstep(140., 360., t);
  if (lod <= 0.) { mat = 1.; return h; }
  vec2 q = p / COL;
  q += (vec2(noise(q * .21), noise(q * .21 + 5.3)) - .5) * .55;   // irregular hexes, some nearly pentagons
  vec4 hc = hexCell(q);
  vec2 id = hc.zw;
  float e = hexEdge(hc.xy);
  vec2 cc = (id * HS) * COL;                         // the cell's centre in metres (unwarped is close enough)
  float r = h21(id * 1.31 + 2.7), r2 = h21(id + 7.7);
  float lc = macroLand(cc);
  float base = max(lc, mix(lc, cl, smoothstep(0., 6., cl)));
  float inland = cc.y - shoreZ(cc.x);
  float pool = poolMask(cc, 1.) * smoothstep(5., 12., inland) * smoothstep(.2, .6, lod);
  float stack = smoothstep(.6, .8, fbm(cc * .07 + 9.3, 3)) * (1. - poolMask(cc, 2.2));   // the pools lie in open hollows, away from the stacks
  float top = base + (r - .5) * .6 + .35 * (r2 > .86 ? 1. : 0.) + stack * (.9 + 1.6 * r2) - pool * .45;
  top += dot(hc.xy, h22(id + 3.3) - .5) * .22;                 // tops tilt, each its own way
  top -= r2 > .93 ? .5 : 0.;                                   // a few broken short   // neighbours differ by a step; clusters stand up like stairs
  // worn tops: some domed, some cupped (they hold rain), a fine crack between columns
  float dome = r2 < .45 ? .06 : -.06;
  top += dome * (1. - pow(1. - min(e * 2., 1.), 2.));
  float crack = .18 * (1. - smoothstep(.0, .045, e));
  top -= crack;
  gTop = e;
  float hh = mix(h, top, lod);
  mat = 1.; typ = r;
  float W = lc - .22;                                // the pool's still surface
  if (pool > .02 && W > hh) { mat = 6.; typ = W - hh; gShore = 0.; return W; }
  gShore = 1. - smoothstep(.0, 1.3, hh);              // how close the rock is to the waterline
  return hh;
}

// ---------------- scene distance ----------------
float gMat, gTyp;
float mapD(vec3 p, float t) {
  float m, ty;
  float h = terrain(p.xz, t, m, ty);
  float k = (m < 1.5 || m > 5.5) && t < 360. ? .32 : .42;          // the columns' vertical walls need shorter steps
  float d = (p.y - h) * k;
  gMat = m; gTyp = ty;
  float ds = p.y;                                     // the sea, at y = 0
  if (ds < d) { d = ds; gMat = 3.; gTyp = h; }
  return d;
}
float march(vec3 ro, vec3 rd, float tmax, float t0) {
  float t = t0, tp = t0;
  for (int i = 0; i < 480; i++) {
    float d = mapD(ro + rd * t, t);
    if (d < .0006 * t) {
      if (d < 0.) {                                   // stepped into a column: find the face between the last two steps
        float a = tp, b = t;
        for (int j = 0; j < 6; j++) { float m = (a + b) * .5; if (mapD(ro + rd * m, m) > 0.) a = m; else b = m; }
        t = b;
      }
      break;
    }
    if (t > tmax) break;
    tp = t;
    t += clamp(d * mix(1., 1.9, smoothstep(160., 900., t)), .01, t < 120. ? .35 + t * .01 : 1e5);
  }
  return t;
}
vec3 calcNormal(vec3 p, float t) {
  float e = .006 + t * .0008; vec2 k = vec2(1, -1);
  return normalize(k.xyy * mapD(p + k.xyy * e, t) + k.yyx * mapD(p + k.yyx * e, t) + k.yxy * mapD(p + k.yxy * e, t) + k.xxx * mapD(p + k.xxx * e, t));
}
float softShadow(vec3 ro, vec3 rd, float tc) {
  float res = 1., t = .08;
  for (int i = 0; i < 80; i++) {
    vec3 p = ro + rd * t;
    float m, ty; float d = (p.y - terrain(p.xz, tc + t * .5, m, ty)) * .5;
    res = min(res, 6. * d / t);
    t += clamp(d, .06 + t * .02, 60.);
    if (res < .002 || t > 1800.) break;
  }
  res = clamp(res, 0., 1.);
  return res * res * (3. - 2. * res);
}
float calcAO(vec3 p, vec3 n, float t) {
  float occ = 0., sca = 1.;
  for (int i = 1; i <= 4; i++) { float hr = .07 * float(i) * float(i); float m, ty; occ += (hr - max(0., (p + n * hr).y - terrain((p + n * hr).xz, t, m, ty))) * sca; sca *= .6; }
  return clamp(1. - 1.6 * occ, 0., 1.);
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
  vec3 under = gSkyAmb * vec3(.8, .84, .9) * (1.25 - .75 * thick - .35 * lump) * (.75 + .55 * smoothstep(.22, .0, rd.y));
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
  float a = .00075, b = .02;                          // sea haze, thick and low
  float k = rd.y * b;
  float fo = abs(k) < 1e-5 ? a * exp(-ro.y * b) * t : a * exp(-ro.y * b) * (1. - exp(-t * k)) / k;
  float a2 = .0007, b2 = .09, k2 = rd.y * b2;         // spray mist on the water
  fo += (abs(k2) < 1e-5 ? a2 * exp(-ro.y * b2) * t : a2 * exp(-ro.y * b2) * (1. - exp(-t * k2)) / k2) * smoothstep(60., 400., t);
  return 1. - exp(-fo);
}

// ---------------- materials & lighting ----------------
vec3 albedo(float mat, float typ, vec3 p, vec3 n) {
  float v = noise(p.xz * 1.7), v2 = noise(p.xz * 7.3 + p.y * 3.);
  if (mat < 1.5) {                                    // basalt: near-black, cool, the tops a little lighter and wet
    vec3 b = mix(vec3(.03, .033, .037), vec3(.062, .065, .07), v * .7 + v2 * .3);
    float wall = 1. - smoothstep(.45, .8, n.y);
    b *= mix(1.15, .5, wall);
    b *= .85 + .3 * h21(floor(p.xz / COL * 1.1));     // each column its own shade
    // lichen: a few yellow-grey crusts on the higher, drier tops
    float li = smoothstep(.74, .86, noise(p.xz * .9 + 4.)) * smoothstep(1., 2., p.y) * (1. - wall);
    b = mix(b, vec3(.16, .155, .12), li * .3);
    return b;
  }
  if (mat < 3.5) return vec3(.02, .028, .034);        // the sea's body
  if (mat < 4.5) {                                    // cliffs: dark rock, grass where it lies back
    vec3 rock = mix(vec3(.028, .03, .032), vec3(.06, .06, .058), v);
    rock *= .8 + .4 * ridged(vec2(p.x * .4 + p.z * .1, p.y * .05), 2);
    vec3 grass = mix(vec3(.05, .075, .04), vec3(.09, .11, .06), v);
    float g = smoothstep(.62, .84, n.y + (v2 - .5) * .2);
    return mix(rock, grass, g * smoothstep(25., 45., p.y + 30. * (1. - n.y)));
  }
  return vec3(.1, .12, .08);
}
vec3 light(vec3 p, vec3 n, vec3 rd, float mat, float typ, float t, float sha, float ao) {
  vec3 alb = albedo(mat, typ, p, n);
  float dif = clamp(dot(n, uSun), 0., 1.) * sha;
  float sky = clamp(.55 + .45 * n.y, 0., 1.) * ao;
  vec3 c = alb * (gSunCol * dif * 1.6 + gSkyAmb * sky * 1.35 + vec3(.1, .11, .13) * clamp(-n.y + .3, 0., 1.) * ao);
  // wet basalt: a soft sheen of the overcast on the tops and a crisp one toward the light
  if (mat < 1.5) {
    vec3 rr = reflect(rd, n); rr.y = abs(rr.y);
    float fr = .04 + .5 * pow(1. - clamp(dot(-rd, n), 0., 1.), 5.);
    float wet = mix(.5, 1., smoothstep(2., 0., p.y));
    c += skyColor(rr, false) * fr * wet * ao * .35;
    vec3 hv = normalize(uSun - rd);
    c += gSunCol * pow(clamp(dot(n, hv), 0., 1.), 60.) * .5 * sha * wet;
  }
  return c;
}

// sea normal: long swells from the open sea plus chop, smoother with distance
vec3 seaNormal(vec2 p, float t) {
  float e = .05 + t * .002;
  float s = 1. / (1. + t * .004);
  #define SEA(q) (.16 * sin(dot(q, vec2(.08, .42)) + noise(q * .03) * 6.) + .08 * sin(dot(q, vec2(-.21, .55)) + noise(q * .05) * 4.) + (fbm(q * vec2(.3, .55), 5) - .5) * 1.1 * s)
  float h0 = SEA(p), hx = SEA(p + vec2(e, 0.)), hz = SEA(p + vec2(0., e));
  return normalize(vec3(h0 - hx, e * 3.2, h0 - hz));
}

vec3 shadeHit(vec3 ro, vec3 rd, float t, bool primary, out float mat, out float sunVis, out float glint, out float shore) {
  vec3 p = ro + rd * t;
  mapD(p, t); mat = gMat; float typ = gTyp;
  glint = 0.; shore = 0.;
  if (mat > 5.5) {                                    // a tide pool
    vec3 wn = normalize(vec3((noise(p.xz * 2.3) - .5) * .05, 1., (noise(p.xz * 2.3 + 7.1) - .5) * .05));
    vec3 rr = reflect(rd, wn);
    float fr = .12 + .88 * pow(1. - clamp(dot(-rd, wn), 0., 1.), 5.);
    vec3 refl = skyColor(rr, true);
    float tr = .03;                                   // a short march for the columns standing round the pool
    for (int i = 0; i < 48; i++) {
      vec3 q = p + wn * .01 + rr * tr; float m2, ty2;
      float d = (q.y - terrain(q.xz, t + tr, m2, ty2)) * .4;
      if (m2 > 5.5) d = max(d, .04);                  // the water itself is not an obstacle
      if (d < .002) { refl = mix(vec3(.03, .034, .038) * gSkyAmb * 1.6, refl, smoothstep(1., 3.5, tr) * .6); break; }
      tr += clamp(d, .02, .5); if (tr > 3.5) break;
    }
    float deep = smoothstep(0., .4, typ);
    vec3 body = mix(vec3(.03, .034, .036), vec3(.01, .014, .017), deep) * gSkyAmb * 2.;
    vec3 c = mix(body, refl * 1.25, fr);
    float ang = acos(clamp(dot(rr, uSun), -1., 1.));
    glint = exp(-ang * ang / (2. * .08 * .08));
    sunVis = 0.;
    return c;
  }
  if (mat > 2.5 && mat < 3.5) {                       // the sea
    float floorH = typ;                               // the rock below the surface
    float shallow = smoothstep(-3.5, 0., floorH);
    shore = shallow;
    vec3 wn = seaNormal(p.xz, t);
    vec3 rr = reflect(rd, wn); rr.y = abs(rr.y) + .01;
    float fr = .02 + .98 * pow(1. - clamp(dot(-rd, wn), 0., 1.), 5.);
    vec3 refl = skyColor(rr, true);
    vec3 body = vec3(.014, .02, .024) + vec3(.012, .026, .028) * shallow;
    vec3 c = mix(body * (gSkyAmb * 3.), refl * .46, fr);
    c += vec3(.03, .06, .06) * gSunCol * pow(clamp(dot(rd, uSun), 0., 1.), 4.) * .3;   // light through the swell crests
    float ang = acos(clamp(dot(rr, uSun), -1., 1.));
    glint = max(exp(-ang * ang / (2. * .05 * .05)), .5 * exp(-ang * ang / (2. * .22 * .22)));
    sunVis = 0.;
    return c;
  }
  vec3 n = calcNormal(p, t);
  float sha = softShadow(p + n * .03, uSun, t);
  if (!primary) sha = mix(sha, 1., .3);
  float ao = primary ? calcAO(p, n, t) : .8;
  vec3 c = light(p, n, rd, mat, typ, t, sha, ao);
  sunVis = clamp(dot(n, uSun), 0., 1.) * sha;
  if (mat < 1.5) shore = gShore;
  return c;
}

void main() {
  vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 sp = (fc - uOrigin) / uScale;                 // scene units 1600 x 940
  vec2 ndc = vec2((sp.x - 800.) / 470., (470. - sp.y) / 470.);
  vec3 rd = normalize(uFw + (ndc.x * uRt + ndc.y * uUp) * uTanH);
  vec3 ro = uCam;
  gSunCol = uSunCol;
  gSkyAmb = uSkyAmb;

  float t = march(ro, rd, 30000., .3);
  vec3 col; float mat = 0., sunVis = 0., glint = 0., shore = 0.;
  float isSky = 0.;
  if (t < 30000.) {
    col = shadeHit(ro, rd, t, true, mat, sunVis, glint, shore);
    float fo = fogAmount(ro, rd, t);
    vec3 fogc = skyColor(vec3(rd.x, max(rd.y, .002), rd.z), false);
    fogc = mix(fogc, vec3(dot(fogc, vec3(.3, .55, .15))) * vec3(.93, .98, 1.04), .8);   // cold grey haze
    col = mix(col, fogc, fo);
  } else {
    col = skyColor(rd, true); isSky = 1.; t = 30000.;
  }

  // exposure, filmic tone map (ACES fit), then a cold, quiet grade
  col *= 1.35 * (1. - .25 * pow(max(dot(rd, uSun), 0.), 24.));
  col = clamp((col * (2.51 * col + .03)) / (col * (2.43 * col + .59) + .14), 0., 1.);
  col = pow(col, vec3(1. / 2.2));
  float l = dot(col, vec3(.299, .587, .114));
  col = mix(vec3(l), col, isSky > .5 ? .35 : .65);                      // drained of colour
  col = mix(col, col * col * (3. - 2. * col), .35);                   // a little more weight in the darks
  col *= vec3(.95, .99, 1.04);                                        // toward slate and steel
  col = mix(col * vec3(.92, .97, 1.08) + vec3(.012, .018, .028), col, smoothstep(.1, .55, l));  // blue in the shadows
  if (isSky > .5) col = mix(col, uPaper, smoothstep(.17, .42, rd.y) * .85);

  outC = vec4(clamp(col, 0., 1.), log(max(t, 1.)) / LOGMAX);
  outI = vec4(isSky > .5 ? 0. : mat / 8., shore, glint, isSky);
}
`

/** The composite, every frame: swells, whitecaps, foam surging over the shelf, spray, wind on the tide pools,
 * drifting sea mist, brush marks and the ordered dither on the 2px grid. */
export const COAST_COMP_FS = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uC, uI;
uniform vec2 uRes;
uniform float uTime, uFade;
uniform vec2 uShift;
uniform vec2 uSunPx;
uniform float uDpr;
uniform vec3 uPaper;   // the ground the art melts into, read from CSS
uniform float uDusk;   // 0 on a light ground, 1 on a dark one: the grey day is dimmed into night
const float LOGMAX = 10.309;

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y); }
float fbm3(vec2 p) { return noise(p) * .57 + noise(p * 2.03 + 3.1) * .29 + noise(p * 4.1 + 7.7) * .14; }
vec2 tc(vec2 uv) { return vec2(uv.x, 1. - uv.y); }
float bayer4(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.));
  const float M[16] = float[16](0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
  return (M[q.x + q.y * 4] + .5) / 16.;
}
bool isMat(vec4 I, float m) { return abs(I.r * 8. - m) < .4 && I.a < .5; }
float depth(vec2 s) { return exp(texture(uC, tc(s)).a * LOGMAX); }

void main() {
  float cell = uDpr * 2.;
  vec2 fc0 = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 cp = floor(fc0 / cell);
  vec2 fc = (cp + .5) * cell;
  vec2 uv = fc / uRes;
  // depth-aware parallax: near things move more
  vec2 s = uv;
  for (int i = 0; i < 5; i++) s = uv - uShift / uRes * clamp(40. / depth(s), 0., 1.);
  s = clamp(s, vec2(0.), vec2(1.));
  vec4 C = texture(uC, tc(s));
  vec4 I = texture(uI, tc(s));
  vec3 col = C.rgb;
  vec3 fx = vec3(0.);
  float t = exp(C.a * LOGMAX);
  float mat = I.r * 8.;
  float near = clamp(60. / t, 0., 1.);
  vec2 fs = s * uRes / uDpr;                         // scene-fixed position in CSS px
  float T = uTime;

  // ---------------- the sea ----------------
  // Swells roll in toward the rocks. Their fronts are lines of equal distance, so the phase runs with the depth;
  // far off they thin into lines and fade into the haze.
  float swellK = 6.2832 / 11.;                      // an 11 m swell
  float warp = fbm3(fs * vec2(.004, .02)) * 5.;
  float ph = t * swellK + T * .9 + warp;
  float fadeW = 1. - smoothstep(90., 420., t);
  if (isMat(I, 3.)) {
    // the reflections ride the swell
    float sw = sin(ph);
    float rip = (fbm3(vec2(fs.x * .02, fs.y * .1 - T * .5)) - .5) * (2. + 7. * near) + sw * 2.5 * fadeW;
    vec2 s2 = s + vec2(rip * .4, rip) * uDpr / uRes;
    vec4 C2 = texture(uC, tc(s2)); vec4 I2 = texture(uI, tc(s2));
    if (isMat(I2, 3.)) col = C2.rgb;
    col *= 1. + (.12 * sw - .06) * fadeW;           // dark troughs, lighter faces
    // whitecaps: broken white along the crests, out where the wind has fetch
    float crest = pow(.5 + .5 * sin(ph + 1.2), 8.);
    float brk = smoothstep(.55, .85, fbm3(fs * vec2(.03, .09) + vec2(T * .05, -T * .3)));
    float wc = crest * brk * fadeW * (1. - I.g * .6);
    col = mix(col, vec3(.86, .9, .92), wc * .55);
    // foam on the shallows: each swell surges in over the rock shelf and drains back
    float surge = .5 + .5 * sin(T * .9 - (1. - I.g) * 7. + fbm3(fs * .012) * 4.);
    float lace = smoothstep(.35, .75, fbm3(fs * vec2(.05, .14) + vec2(0., T * .25)));
    float foam = I.g * smoothstep(.3, .9, surge) * (.45 + .55 * lace);
    foam += smoothstep(.85, 1., I.g) * .5 * lace;   // the white line where water meets rock
    col = mix(col, vec3(.84, .88, .9), clamp(foam, 0., 1.) * .7);
    // a cold, faint glitter where the low sun breaks through
    float sp = pow(noise(fs * vec2(.25, .9) / (.4 + near) + vec2(T * 1.6, -T * .5)), 22.);
    fx += vec3(.85, .9, .95) * sp * I.b * 1.4;
    fx += vec3(.8, .86, .9) * pow(I.b, 1.6) * .12;
  }
  // ---------------- tide pools ----------------
  // still water between the columns: the wind passes over it in small cat's-paws
  if (isMat(I, 6.)) {
    float gust = smoothstep(.45, .8, fbm3(fs * vec2(.01, .03) + vec2(T * .12, T * .03)));
    float rip = (fbm3(vec2(fs.x * .05, fs.y * .2 - T * .7)) - .5) * (3. + 6. * near) * (.35 + gust);
    vec2 s2 = s + vec2(rip * .3, rip) * uDpr / uRes;
    vec4 C2 = texture(uC, tc(s2)); vec4 I2 = texture(uI, tc(s2));
    if (isMat(I2, 6.)) col = C2.rgb;
    // cat's-paws: patches where the wind roughens the surface drift across, darker and finely textured
    float paw = smoothstep(.48, .72, fbm3(fs * vec2(.018, .055) + vec2(-T * .22, T * .05)));
    float grain = noise(fs * vec2(.35, 1.1) + vec2(T * 2., 0.));
    col *= 1. - paw * (.18 + .12 * grain) - .08 * gust;
    float sp = pow(noise(fs * vec2(.3, .9) / (.4 + near) + vec2(T * 1.1, -T * .4)), 20.);
    fx += vec3(.85, .9, .95) * sp * (.15 + I.b) * .8;
  }
  // ---------------- rock at the waterline ----------------
  // the swell washes over the lowest columns and leaves them wet and shining
  if (isMat(I, 1.) && I.g > .02) {
    float surge = .5 + .5 * sin(T * .9 - (1. - I.g) * 7. + fbm3(fs * .012) * 4. - .6);
    float wash = smoothstep(.7, 1., surge) * smoothstep(.5, .95, I.g) * smoothstep(.3, .7, fbm3(fs * vec2(.06, .15) + T * .1));
    col = mix(col, vec3(.8, .85, .88), wash * .55);
    col *= 1. + .15 * I.g * surge;                   // wet sheen
  }
  // ---------------- spray ----------------
  // now and then a wave breaks hard on the shelf and spray climbs into the air above it
  float spray = 0.;
  float zone = floor(fs.x / 110.);
  for (int k = -1; k <= 1; k++) {
    float z = zone + float(k);
    float r = h21(vec2(z, 3.1));
    float b = fract(T * (.07 + .04 * r) + r * 7.);      // each zone has its own slow rhythm
    float burst = smoothstep(0., .06, b) * (1. - smoothstep(.1, .55, b));
    float cx = (z + .5 + (r - .5) * .6) * 110.;
    float dx = (fs.x - cx) / (45. + 60. * b);
    if (abs(dx) > 1.5) continue;
    float base = 0.;
    for (int i = 1; i <= 10; i++) {
      vec4 Iq = texture(uI, tc(s + vec2(0., float(i) * 7. * cell / uRes.y)));
      base = max(base, abs(Iq.r * 8. - 3.) < .4 && Iq.a < .5 && Iq.g > .8 ? 1. - float(i) / 11. : 0.);
    }
    float puff = fbm3(fs * .03 + vec2(0., T * .6));
    spray += burst * base * exp(-dx * dx * 2.) * smoothstep(.3, .7, puff + b * .3);
  }
  col = mix(col, vec3(.88, .91, .93), clamp(spray, 0., 1.) * .6 * (1. - I.a));

  // ---------------- sea mist ----------------
  // low banks of mist drift in off the water and slowly wipe the far cliffs out
  float band = smoothstep(80., 300., t) * (1. - I.a * .7);
  float m = smoothstep(.35, .85, fbm3(vec2(fs.x * .0025 - T * .02, fs.y * .012 + C.a * 9.)));
  float low = 1. - smoothstep(.0, .25, (uSunPx.y / uRes.y) - uv.y + .1);  // hugging the horizon
  col = mix(col, vec3(.8, .84, .86), band * m * (.12 + .2 * low));
  // fine drifting veils over everything, like weather coming through
  float veil = smoothstep(.45, .9, fbm3(vec2(fs.x * .0012 - T * .035, fs.y * .004)));
  col = mix(col, vec3(.82, .86, .88), veil * .08);

  // ---------------- the light ----------------
  // a weak, white sun behind cloud: a few rays and a dim halo
  vec2 dir = (uSunPx - fc) / uRes;
  float rays = 0., w = 1.;
  for (int i = 0; i < 32; i++) {
    vec4 cs = texture(uC, tc(uv + dir * (float(i) / 32.) * .9));
    rays += step(.995, cs.a) * smoothstep(.8, 1., dot(cs.rgb, vec3(.33))) * w;
    w *= .95;
  }
  rays /= 18.;
  float sd = length(fc - uSunPx) / uRes.y;
  col += vec3(.9, .94, 1.) * rays * .06 * exp(-sd * 1.8);
  col += vec3(.92, .95, 1.) * (exp(-sd * 10.) * .035 + exp(-sd * 3.) * .015);
  // a long, thin streak of light off the water under the sun
  float flare = 0.;
  for (int i = -8; i <= 8; i++) {
    vec4 Iq = texture(uI, tc(s + vec2(float(i) * 7. * cell / uRes.x, 0.)));
    flare += (isMat(Iq, 3.) ? pow(Iq.b, 2.) : 0.) * exp(-abs(float(i)) * .25);
  }
  fx += vec3(.8, .86, .92) * flare * .08 * (.75 + .25 * sin(T * .8 + fc.x * .01));

  // vignette, the paper fade, brush marks
  vec2 v = uv - .5;
  col *= 1. - .22 * smoothstep(.4, .85, length(v * vec2(1., .9)));
  col = mix(col, col * vec3(.45, .52, .68), uDusk * .62);
  col = mix(uPaper, col, uFade);
  if (I.a < .5) {
    float bs = fbm3(fc / cell * vec2(.035, .14) + vec2(fbm3(fc / cell * .02) * 3., 0.));
    float fine = noise(fc / cell * vec2(.18, .5));
    float nS = clamp(120. / t, 0., 1.);
    col *= 1. + (.1 + .12 * nS) * (bs - .5) + (.05 + .05 * nS) * (fine - .5);
    col = mix(col, col * vec3(.97, 1., 1.04), smoothstep(.55, .75, bs) * .6);
  }
  // onto a cold ink and the paper, then the ordered dither on the 2px grid
  col = mix(vec3(.07, .085, .1), vec3(.95, .96, .96), col) + fx * uFade * (1. - uDusk * .5);
  const float L = 9.;
  col = floor(clamp(col, 0., 1.) * L + bayer4(cp)) / L;
  o = vec4(col, 1.);
}
`
