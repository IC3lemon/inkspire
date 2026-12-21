// All fragment shaders. Colours are premultiplied sRGB throughout, like every paint program.
// Texture row 0 is the top of the page, so gl_FragCoord.y counts downwards in page space.

import { TABLE } from './table.ts';

const UV = `uniform sampler2D src; uniform vec2 size;
#define UV (gl_FragCoord.xy / size)
`;
const HASH = `
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
`;

export const SHADERS = {
  paper: `uniform sampler2D grain; uniform vec3 colour; uniform float amount;
void main(){
  vec2 p = gl_FragCoord.xy / 512.;
  float a = texture(grain, p).r, b = texture(grain, p + vec2(1.2, 1.2) / 512.).r;
  float lum = dot(colour, vec3(.3, .6, .1));
  // light rakes in from the top left; dark paper shows its tooth as faint highlights
  float shade = ((a - b) * .085 + (a - .5) * .035) * amount * mix(1.5, 1., lum);
  o = vec4(clamp(colour + shade - .012 * amount, 0., 1.), 1.);
}`,

  // straight "over", with optional onion tint and clipping to the layer below
  over: `${UV}uniform float opacity; uniform vec4 tint; uniform sampler2D clipTex; uniform bool clip;
void main(){
  vec4 c = texture(src, UV);
  c.rgb = mix(c.rgb, tint.rgb * c.a, tint.a);
  if (clip) c *= texture(clipTex, UV).a;
  o = c * opacity;
}`,

  blend: `${UV}uniform sampler2D back; uniform float opacity; uniform int mode; uniform sampler2D clipTex; uniform bool clip;
vec3 soft(vec3 b, vec3 s){ vec3 d = mix(sqrt(b), ((16.*b-12.)*b+4.)*b, step(b, vec3(.25)));
  return mix(b + (2.*s-1.)*(d-b), b - (1.-2.*s)*b*(1.-b), step(s, vec3(.5))); }
void main(){
  vec4 s = texture(src, UV) * opacity, b = texture(back, UV);
  if (clip) s *= texture(clipTex, UV).a;
  vec3 S = s.a > 0. ? s.rgb / s.a : vec3(0.), B = b.a > 0. ? b.rgb / b.a : vec3(0.), r;
  if (mode == 1) r = S * B;
  else if (mode == 2) r = S + B - S * B;
  else if (mode == 3) r = mix(2.*S*B, 1.-2.*(1.-S)*(1.-B), step(.5, B));
  else if (mode == 5) r = min(S, B);
  else if (mode == 6) r = max(S, B);
  else if (mode == 7) r = mix(min(vec3(1.), B / max(1. - S, 1e-4)), vec3(0.), step(B, vec3(0.)));
  else if (mode == 8) r = mix(1. - min(vec3(1.), (1. - B) / max(S, 1e-4)), vec3(1.), step(vec3(1.), B));
  else if (mode == 9) r = soft(B, S);
  else if (mode == 10) r = mix(2.*S*B, 1.-2.*(1.-S)*(1.-B), step(.5, S));
  else r = abs(S - B);
  o = vec4((1.-b.a)*s.rgb + (1.-s.a)*b.rgb + s.a*b.a*r, s.a + b.a - s.a*b.a);
}`,

  // pixels being moved, seen through a homography (page → float)
  float: `${UV}uniform sampler2D flo; uniform mat3 inv; uniform vec2 fsize;
void main(){
  vec4 base = texture(src, UV);
  vec3 q = inv * vec3(gl_FragCoord.xy, 1.);
  vec2 p = q.xy / q.z;
  vec2 e = min(p, fsize - p);
  float inside = clamp(min(e.x, e.y) / max(max(fwidth(p.x), fwidth(p.y)), 1e-4) + .5, 0., 1.);
  vec4 f = q.z > 0. ? texture(flo, clamp(p, vec2(.5), fsize - .5) / fsize) * inside : vec4(0.);
  o = f + base * (1. - f.a);
}`,

  copy: `${UV}void main(){ o = texture(src, UV); }`,

  down: `${UV}uniform vec2 px;
void main(){ vec2 d = px * .5; o = .25 * (texture(src, UV+vec2(-d.x,-d.y)) + texture(src, UV+vec2(d.x,-d.y)) + texture(src, UV+vec2(-d.x,d.y)) + texture(src, UV+d)); }`,

  gauss: `${UV}uniform vec2 dir; uniform float sigma;
void main(){
  vec4 c = texture(src, UV); float w = 1.;
  for (int i = 1; i <= 10; i++) {
    float x = float(i), k = exp(-x*x/(2.*sigma*sigma));
    if (k < .004) break;
    c += k * (texture(src, UV + dir*x) + texture(src, UV - dir*x)); w += 2.*k;
  }
  o = c / w;
}`,

  motion: `${UV}uniform vec2 dir;
void main(){ vec4 c = vec4(0.); float w = 0.;
  for (int i = -20; i <= 20; i++) { float t = float(i)/20., k = 1. - .7*abs(t); c += k*texture(src, UV + dir*t); w += k; }
  o = c / w; }`,

  bright: `${UV}uniform float cut;
void main(){ vec4 c = texture(src, UV); float l = c.a > 0. ? max(c.r, max(c.g, c.b)) / c.a : 0.; o = c * smoothstep(cut - .08, cut + .08, l + (cut <= 0. ? 1. : 0.)); }`,

  // halo sits behind the paint and is only partly opaque, so it adds light on dark paper
  // and still reads as colour on white
  glow: `${UV}uniform sampler2D halo; uniform float k; uniform vec4 tint;
void main(){
  vec4 c = texture(src, UV), h = texture(halo, UV);
  h.rgb = mix(h.rgb, tint.rgb * h.a, tint.a);
  h *= k; float a = min(1., h.a);
  vec3 g = min(h.rgb, vec3(1.));
  o = vec4(min(c.rgb + g * (1. - c.a * .72), vec3(1.)), min(1., c.a + a * .7 * (1. - c.a)));
}`,

  outline: `${UV}uniform float r; uniform vec3 colour;
void main(){
  vec4 c = texture(src, UV); float m = c.a;
  for (int i = 0; i < 32; i++) { float a = float(i) * 6.2831853 / 32.; vec2 d = vec2(cos(a), sin(a)) / size;
    m = max(m, max(texture(src, UV + d*r).a, texture(src, UV + d*r*.5).a)); }
  o = c + vec4(colour * m, m) * (1. - c.a);
}`,

  colour: `${UV}uniform float hue, sat, lum, con;
void main(){
  vec4 c = texture(src, UV); if (c.a <= 0.) { o = vec4(0.); return; }
  vec3 v = c.rgb / c.a; float h = radians(hue), s = sin(h), k = cos(h);
  v = mat3(.299+.701*k+.168*s, .299-.299*k-.328*s, .299-.3*k+1.25*s,
           .587-.587*k+.330*s, .587+.413*k+.035*s, .587-.588*k-1.05*s,
           .114-.114*k-.497*s, .114-.114*k+.292*s, .114+.886*k-.203*s) * v;
  v = mix(vec3(dot(v, vec3(.299,.587,.114))), v, sat);
  v = (v - .5) * con + .5;
  v = lum > 0. ? mix(v, vec3(1.), lum) : v * (1. + lum);
  o = vec4(clamp(v, 0., 1.) * c.a, c.a);
}`,

  split: `${UV}uniform vec2 dir;
void main(){ vec4 a = texture(src, UV - dir), b = texture(src, UV), c = texture(src, UV + dir);
  // where one channel's copy covers and another's doesn't, the paper shows through in the difference
  float m = max(b.a, max(a.a, c.a));
  o = vec4(a.r + m - a.a, b.g + m - b.a, c.b + m - c.a, m); }`,

  boil: `${UV}${HASH}uniform float r, scale, seed;
void main(){ vec2 p = gl_FragCoord.xy / scale + seed * 17.31;
  vec2 d = vec2(vnoise(p) + .5*vnoise(p*2.3+9.), vnoise(p + 41.7) + .5*vnoise(p*2.3+77.)) / 1.5 - .5;
  o = texture(src, UV + d * 2. * r / size); }`,

  tone: `${UV}uniform float cell, angle, keep;
void main(){
  float a = radians(angle); mat2 m = mat2(cos(a), -sin(a), sin(a), cos(a));
  vec2 p = m * gl_FragCoord.xy / cell, mid = floor(p) + .5;
  vec4 c = texture(src, (transpose(m) * (mid * cell)) / size), here = texture(src, UV);
  float l = c.a > 0. ? dot(c.rgb / c.a, vec3(.3,.59,.11)) : 1.;
  float cover = c.a * (1. - l * (1. - .35 * keep));
  float d = length(p - mid) - sqrt(cover * .5) * 1.13;
  float ink = clamp(.5 - d * cell, 0., 1.) * step(.01, cover);
  vec3 col = mix(vec3(.07), c.a > 0. ? c.rgb / c.a : vec3(0.), keep);
  float sheet = step(.99, here.a);
  o = vec4(mix(vec3(sheet), col, ink), max(sheet, ink));
}`,

  pixel: `${UV}uniform float cell;
void main(){ vec2 p = (floor(gl_FragCoord.xy / cell) + .5) * cell; o = textureLod(src, p / size, 0.); }`,

  grain: `${UV}${HASH}uniform float k, scale, seed;
void main(){ vec4 c = texture(src, UV); float n = vnoise(gl_FragCoord.xy / scale + seed * 91.7) - .5 + .5*(hash(gl_FragCoord.xy + seed * 13.) - .5);
  o = vec4(clamp(c.rgb + n * k * .5 * c.a, 0., c.a), c.a); }`,

  vignette: `${UV}uniform float k, soft;
void main(){ vec4 c = texture(src, UV); vec2 d = (UV - .5) * vec2(1., size.y / size.x) * 2.; float v = smoothstep(1.15 - soft, 1.15 + soft * .3, length(d));
  o = vec4(c.rgb * (1. - v * k), c.a); }`,

  ...TABLE,
} as const;
