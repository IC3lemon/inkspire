// The desk the paper lies on, the light on it, and how a sheet of paper behaves there. The desk is
// drawn once every five minutes and kept; only the paper is drawn again while you work.

const NOISE = `
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
`;

/** the colour of the light at each hour, and of the shade beside it. While the lamp is off it's the sun's:
    cool at dawn, white at noon, gold and then rose towards evening. Once it's on it's the moon's, bluer
    in the hour after sunset and the hour before dawn, and deepest in the middle of the night */
const LIGHT = `
vec3 sky(vec3 deep, vec3 blue, vec3 dawn, vec3 morning, vec3 noon, vec3 gold, vec3 dusk){
  vec3 c = mix(dawn, morning, smoothstep(6.4, 8.6, hour)); c = mix(c, noon, smoothstep(9., 12., hour));
  c = mix(c, gold, smoothstep(14.5, 17.3, hour)); c = mix(c, dusk, smoothstep(17.8, 19.2, hour));
  float b = hour > 12. ? 1. - smoothstep(19.4, 21.4, hour) : smoothstep(3.6, 5.6, hour);
  return mix(c, mix(deep, blue, b), night);
}
vec3 shadeCol(){ return sky(vec3(.105, .128, .190), vec3(.160, .182, .272), vec3(.735, .745, .830), vec3(.800, .835, .880), vec3(.838, .862, .888), vec3(.765, .752, .812), vec3(.540, .525, .650)); }
vec3 sunCol(){ return sky(vec3(.215, .275, .400), vec3(.300, .345, .500), vec3(.985, .865, .800), vec3(.990, .965, .905), vec3(.985, .985, .965), vec3(.995, .890, .715), vec3(.880, .660, .600)); }
`;

export const TABLE = {
  // The desk by a window, and a tree outside it. Its leaves are between the sun and the desk, so
  // what lands is their shadow, soft for the far ones and sharper for the near, and where they part
  // the sun makes small round pictures of itself. After dark, the moon through the same leaves.
  // All of it is soft, so it's worked out on a coarse grid, one point every couple of CSS px (k device
  // px apart), which is what lets the leaves move in a breeze. r = how much direct light falls there.
  leaflight: `uniform vec2 full, wind; uniform float dpr, hour, night, k;
${NOISE}
/** how much light gets past a layer of leaves. The further off they are the softer their shadow. In a
    breeze each leaf swings and twists a little on its stalk, out of step with its neighbours */
float canopy(vec2 w, float cells, float blur, float seed, float dens, float sway){
  vec2 g = w * cells, i = floor(g); float t = 1.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 c = i + vec2(x, y);
    float bough = smoothstep(.40, .60, vnoise(c / cells * vec2(2.6, 3.4) + seed * 3.));
    if (hash(c + seed) > dens * bough) continue;
    float a = .75 + (hash(c + seed + 7.) - .5) * 2.1, len = .46 + .26 * hash(c + seed + 3.);
    vec2 q = g - c - .5 - (vec2(hash(c + seed + 11.), hash(c + seed + 19.)) - .5) * .8;
    float ph = wind.x * (1.6 + hash(c + seed + 23.)) + hash(c + seed + 29.) * 6.2832, give = wind.y * sway;
    a += give * 3. * sin(ph);
    q -= give * vec2(sin(ph * .9 + 1.3), cos(ph * 1.13));
    q = vec2(q.x * cos(a) + q.y * sin(a), q.y * cos(a) - q.x * sin(a));
    float u = clamp(q.x / len, -1., 1.), h = len * .30 * (1. - u * u) * (1. - .35 * u);
    t *= 1. - .9 * smoothstep(blur, -blur, max(abs(q.y) - h, abs(q.x) - len));
  }
  return t;
}
/** where the leaves part: little round suns, all the same size */
float flecks(vec2 w, float cells, float seed){
  vec2 g = w * cells, i = floor(g); float f = 0.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 c = i + vec2(x, y);
    if (hash(c + seed) > .42) continue;
    vec2 q = g - c - .5 - (vec2(hash(c + seed + 3.), hash(c + seed + 8.)) - .5) * .6;
    f = max(f, smoothstep(.27, .17, length(q * vec2(1., 1.18))) * (.45 + .55 * hash(c + seed + 1.)));
  }
  return f;
}
void main(){
  vec2 s = gl_FragCoord.xy * k / dpr, r = full / dpr; float u = max(r.x, r.y * 1.4);
  // the sun comes round through the day; as it gets dark the moon, high on the left, takes over
  float day = clamp((hour - 12.5) / 7., -1., 1.), turn = mix(day, -.35, night), low = mix(abs(day), .4, night);
  vec2 p = (s - r * vec2(.40 + .10 * turn, .36)) / u;
  // a low sun throws the window further across the desk, and leans it
  vec2 w = vec2(p.x + p.y * (turn * .85 + .12), p.y + p.x * .05);
  float b = .010 + .020 * low + .020 * length(p);
  vec2 e = vec2(.42 + .06 * low, .34) - abs(w);
  float win = smoothstep(-b, b, e.x) * smoothstep(-b, b, e.y);
  win *= 1. - .93 * smoothstep(.0085 + b * .55, .0085 - b * .55, abs(w.x + .02));
  win *= 1. - .93 * smoothstep(.0075 + b * .55, .0075 - b * .55, abs(w.y - .02));
  // the boughs move a little as a whole, the near ones most
  vec2 bough = wind.y * vec2(sin(wind.x * .9) + .4 * sin(wind.x * 2.3 + 1.), .6 * sin(wind.x * .7 + 2.));
  float leaves = canopy(w + 3. + bough * .007, 5.2, .20, 1., .85, .045) * canopy(w * 1.02 + 7. + bough * .005, 9., .13, 2., .75, .06) * canopy(w + 11. + bough * .003, 13.5, .17, 3., .45, .07);
  o = vec4(win * max(leaves, (1. - leaves) * flecks(w + 5. + bough * .006, 24., 4.) * .5), 0., 0., 1.);
}`,

  // The desk itself, every device pixel: the light from leaflight in the colour of the hour (cool in
  // the morning, white at noon, gold and then rose towards evening, moonlight after), a lamp as it
  // gets dark, and the grain of the wood. alpha = how much direct light falls there, for the shadows
  // drawn later.
  desk: `uniform sampler2D lit; uniform vec2 size, lsize; uniform float dpr, hour, night, k;
${NOISE}
${LIGHT}
float fbm(vec2 p){ return .5*vnoise(p) + .26*vnoise(p*2.1+17.3) + .14*vnoise(p*4.3+41.9) + .07*vnoise(p*8.7+3.1) + .03*vnoise(p*17.+9.); }
void main(){
  vec2 s = gl_FragCoord.xy / dpr, r = size / dpr; float u = max(r.x, r.y * 1.4);
  float l = texture(lit, gl_FragCoord.xy / (k * lsize)).r;
  vec3 shade = shadeCol(), sun = sunCol();
  // the room gets dimmer away from the window
  float away = smoothstep(.1, 1.1, length((s - r * vec2(.35, .2)) / r));
  vec3 c = mix(shade * (1. - .07 * away), sun, l);
  c += (sun - shade) * vec3(.20, .06, -.10) * l * (1. - l) * 1.6;        // light frays warm at its edges
  // the lamp, low on the left, coming up as the room gets dark: warm, and gone before the far side of the desk
  vec2 q = (s - r * vec2(.06, .34)) / u;
  c += vec3(.19, .14, .06) * exp(-dot(q, q) * 9.) * (1. - .4 * l) * smoothstep(.15, .85, night);
  float tooth = (vnoise(s * vec2(.85, .8)) - .5) * .6 + (vnoise(s * .31) - .5) * .4 + (fbm(s * .006) - .5) * .5;
  c *= 1. + tooth * .020 + (hash(gl_FragCoord.xy) - .5) * .008;
  o = vec4(c, l);
}`,

  // The sheet on its pegs, the sheets under it, and one being turned. All one pass.
  // edge = how far the paper runs on past the picture: left, top, right, bottom, in page pixels
  // cam takes the sheet to the page, through the camera when it's being looked through (lens)
  present: `uniform sampler2D src, prev, sel, table; uniform mat3 inv, cam; uniform vec2 size; uniform vec4 edge; uniform vec3 paper;
uniform float scale, height, time, night, roll, dpr, hour, cs; uniform vec3 sh; uniform int under; uniform bool ants, guides, bare, rollNew, lens;
${NOISE}
${LIGHT}
float rect(vec2 p, vec2 a, vec2 b){ vec2 d = max(a - p, p - b); return (length(max(d, 0.)) + min(max(d.x, d.y), 0.)) * scale; }
float slot(vec2 p, vec2 h, float r){ vec2 d = abs(p) - h + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
float cover(float d){ return clamp(.5 - d, 0., 1.); }
vec3 ink(){ return mix(vec3(.25, .29, .36), vec3(.03, .04, .07), night); }
/** a pencilled outline on the edge d = 0 */
vec3 outline(vec3 c, float d, float w){ return mix(c, ink(), cover(abs(d) - w * dpr) * .62); }
vec3 picture(vec2 p, bool old){
  if (lens) {
    p = (cam * vec3(p, 1.)).xy;
    if (any(lessThan(p, vec2(0.))) || any(greaterThan(p, size))) return paper;                // past the page
  }
  vec2 q = p;
  float z = scale / cs;
  if (z >= 3.) { vec2 f = fract(p); q = floor(p) + clamp(f * z, 0., .5) + clamp((f - 1.) * z + .5, 0., .5); }
  vec4 t = old ? texture(prev, p / size) : texture(src, q / size, -.35);
  if (t.a > .997) return t.rgb;
  vec2 k = floor(p / 12.);
  return t.rgb + vec3(mod(k.x + k.y, 2.) < 1. ? .93 : .99) * (1. - t.a);
}
/** one sheet, lying flat: the picture, the line round it, and the pegs through the margin */
vec3 face(vec2 p, bool old, bool pegs){
  float d = rect(p, vec2(0.), size), dark = step(dot(paper, vec3(.3, .6, .1)), .45);
  vec3 c = paper, mark = mix(vec3(.28, .33, .32), vec3(.82), dark);
  if (d < 1.) c = mix(c, picture(p, old), cover(d));
  c = mix(c, mark, .45 * smoothstep(1.15, .15, abs(d - .75)));
  if (p.y > size.y && d > 1.) {
    float u = edge.w, r = u * .155; vec2 m = vec2(size.x * .5, size.y + u * .52);
    vec2 a = p - m, b = vec2(abs(a.x) - min(size.x * .3, u * 4.2), a.y), q = abs(a.x) < abs(b.x) ? a : b;
    bool mid = abs(a.x) < abs(b.x);
    vec2 q2 = q - vec2(r * .26, r * .36), q3 = q + vec2(r * .22, r * .26);
    float h = mid ? length(q) - r : slot(q, vec2(r * 2.1, r * .62), r * .5), k = mid ? length(q2) - r : slot(q2, vec2(r * 2.1, r * .62), r * .5), g = mid ? length(q3) - r : slot(q3, vec2(r * 2.1, r * .62), r * .5);
    h *= scale; k *= scale; g *= scale;
    if (pegs) {
      c = mix(c, c * vec3(.80, .83, .84), cover(k));
      vec3 steel = mix(vec3(.62, .68, .69), vec3(.86, .89, .88), cover(g)) * mix(1., .72, night);
      c = mix(c, steel, cover(h));
    } else c = mix(c, c * .25, cover(h));
    c = outline(c, h, min(.55, r * scale / dpr * .09));
  }
  return c;
}
vec3 back(vec2 p, bool old){
  vec3 c = paper * vec3(.955, .960, .950);
  if (rect(p, vec2(0.), size) < 0.) c = mix(c, picture(p, old), .12);                 // what's on the front shows through
  return c;
}
void main(){
  vec2 s = vec2(gl_FragCoord.x, height - gl_FragCoord.y);
  vec4 T = texelFetch(table, ivec2(s), 0);
  vec3 c = T.rgb, fold = mix(vec3(.82, .845, .87), vec3(.70, .72, .78), night);
  if (bare) { o = vec4(c, 1.); return; }
  vec2 p = (inv * vec3(s, 1.)).xy, A = -edge.xy, B = size + edge.zw;
  float d = rect(p, A, B), glow = mix(1., .965, night);
  if (d > -2.) {
    // a shadow takes away the direct light where there is some, and a little of the rest
    vec3 dusk = mix(vec3(.90, .91, .95) - .22 * night, shadeCol() / max(sunCol(), vec3(.05)), T.a);
    // its shadow, soft, falling away from the light
    vec2 p1 = (inv * vec3(s - sh.xy, 1.)).xy;
    c = mix(c, c * dusk, (1. - smoothstep(-sh.z, sh.z, rect(p1, A, B) - float(under) * .7 * dpr)) * .9);
    // the drawings underneath, never squared up perfectly
    vec2 peg = vec2(size.x * .5, size.y + edge.w * .5);
    for (int i = under; i > 0; i--) {
      float f = float(i), a = (hash(vec2(f, 7.)) - .5) * .0075, e;
      vec2 q = p - peg; q = vec2(q.x + a * q.y, q.y - a * q.x) + peg - vec2(hash(vec2(f, 2.)) - .3, .35 + hash(vec2(f, 9.)) * .8) * f * 1.5 * dpr / scale;
      e = rect(q, A, B);
      c = mix(c, paper * (.95 - .02 * f) * glow, cover(e));
      c = outline(c, e, .4);
    }
  }
  bool turning = roll > 0.;
  if (d < .5) c = mix(c, face(p, turning && rollNew, true) * glow, cover(d));
  c = outline(c, d, .55);

  if (turning) {
    // the top edge lifts, rolls down over itself and lies over on the pegs
    float tall = B.y - A.y, tilt = .07 * (1. - roll);
    vec2 mid = vec2(size.x * .5, B.y);
    mat2 turn = mat2(cos(tilt), sin(tilt), -sin(tilt), cos(tilt));
    vec2 q = turn * (p - mid) + mid;
    float R = tall * mix(.15, .055, roll), line = mix(A.y - R * .2, B.y - edge.w * .62, roll), u = line - q.y, px = 1. / scale;
    float fade = smoothstep(1., .72, roll);
    // the shadow the roll throws on what it uncovers
    if (u > 0. && d < 0.) c = mix(c, c * fold, fade * (1. - smoothstep(-sh.z, sh.z, (u - R * 1.42) * scale)));
    float lip = (u - R) * scale;                                                        // px past the fold, < 0 on the paper
    if (lip < 2. * dpr) {
      float around = asin(clamp(u / R, 0., 1.)), far = u <= 0. ? 3.14159 * R - u : R * (3.14159 - around);
      vec2 o2 = transpose(turn) * (vec2(q.x, line - far) - mid) + mid, o1 = transpose(turn) * (vec2(q.x, line - (u <= 0. ? u : R * around)) - mid) + mid;
      float e2 = rect(o2, A, B), e1 = rect(o1, A, B), bend = u <= 0. ? 1. : sqrt(max(0., 1. - u * u / (R * R)));
      // two tones are enough to make it round
      float band = smoothstep(.54, .54 + 2. * px / R * 1.6, bend);
      if (e1 < .5) {
        vec3 f = face(o1, !rollNew, true) * glow * mix(vec3(.80, .83, .84), vec3(1.), band);
        c = mix(c, f, cover(e1) * cover(lip) * (u > 0. ? fade : 1.));
        if (u <= 0.) c = mix(c, face(p, rollNew, true) * glow, smoothstep(.86, 1., roll));
      }
      if (e2 < .5) {
        vec3 f = back(o2, !rollNew) * glow * mix(vec3(.84, .865, .87), vec3(1.), band);
        c = mix(c, f, cover(e2) * cover(lip) * fade);
      }
      if (lip < 0.) c = mix(c, outline(c, e2, .55), fade);
      if (e2 < .5) c = mix(c, ink(), cover(abs(lip) - .55 * dpr) * .86 * fade);
    }
  }

  if (guides || ants) {
    vec2 g = p / size, ga = lens ? (cam * vec3(p, 1.)).xy / size : g;
    if (all(greaterThan(g, vec2(0.))) && all(lessThan(g, vec2(1.)))) {
      if (guides) {
        vec2 w = 1. / (size * scale);
        vec2 a = min(abs(g - 1./3.), abs(g - 2./3.)) / w, m = abs(g - .5) / w, e = abs(abs(g - .5) - .45) / w;
        float l = max(step(min(a.x, a.y), .6) * .35, step(min(m.x, m.y), .6) * .18);
        if (max(abs(g.x - .5), abs(g.y - .5)) < .4505) l = max(l, step(min(e.x, e.y), .6) * .3);
        c = mix(c, vec3(.16, .45, .72), l);
      }
      if (ants) {
        vec2 w = vec2(1.1) * cs / (size * scale); float lo = 1., hi = 0.;
        for (int i = 0; i < 4; i++) { vec2 e = vec2(i == 0 ? 1 : i == 1 ? -1 : 0, i == 2 ? 1 : i == 3 ? -1 : 0);
          vec2 v = ga + e * w; float x = (any(lessThan(v, vec2(0.))) || any(greaterThan(v, vec2(1.)))) ? 0. : texture(sel, v).r; lo = min(lo, x); hi = max(hi, x); }
        if (lo < .5 && hi >= .5) c = vec3(step(.5, fract((s.x + s.y) / 9. - time)));
      }
    }
  }
  o = vec4(c, 1.);
}`,
} as const;
