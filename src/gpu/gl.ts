// The little bit of WebGL2 everything else stands on.

export interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

const VERT = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;

type Uniform = number | boolean | readonly number[];

export class Program {
  readonly gl: WebGL2RenderingContext;
  private p: WebGLProgram;
  private loc = new Map<string, WebGLUniformLocation | null>();
  private ints = new Set<string>();

  constructor(gl: WebGL2RenderingContext, frag: string) {
    this.gl = gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const full = `#version 300 es\nprecision highp float; precision highp int;\nout vec4 o;\n${frag}`;
    const v = sh(gl.VERTEX_SHADER, VERT), f = sh(gl.FRAGMENT_SHADER, full);
    const p = (this.p = gl.createProgram()!);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error('shader: ' + (gl.getShaderInfoLog(f) || gl.getProgramInfoLog(p)) + '\n' + full);
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const u = gl.getActiveUniform(p, i)!;
      this.loc.set(u.name, gl.getUniformLocation(p, u.name));
      if (u.type === gl.INT || u.type === gl.BOOL) this.ints.add(u.name);
    }
  }

  /** draws one full-target triangle; textures go to units in the order given */
  draw(to: Target | null, tex: Record<string, WebGLTexture | null>, u: Record<string, Uniform> = {}): void {
    const gl = this.gl;
    gl.useProgram(this.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.fbo ?? null);
    gl.viewport(0, 0, to?.w ?? gl.drawingBufferWidth, to?.h ?? gl.drawingBufferHeight);
    let unit = 0;
    for (const k in tex) {
      const l = this.loc.get(k);
      if (!l) continue;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex[k]);
      gl.uniform1i(l, unit++);
    }
    for (const k in u) {
      const l = this.loc.get(k);
      if (!l) continue;
      const v = u[k];
      if (typeof v === 'number' || typeof v === 'boolean') this.ints.has(k) ? gl.uniform1i(l, +v) : gl.uniform1f(l, +v);
      else if (v.length === 2) gl.uniform2fv(l, v as number[]);
      else if (v.length === 3) gl.uniform3fv(l, v as number[]);
      else if (v.length === 4) gl.uniform4fv(l, v as number[]);
      else gl.uniformMatrix3fv(l, true, v as number[]); // row-major in, like the rest of the app
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

export function makeTexture(gl: WebGL2RenderingContext, w: number, h: number, format: number, levels = 1, wrap: number = gl.CLAMP_TO_EDGE): WebGLTexture {
  const t = gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return t;
}

export function makeTarget(gl: WebGL2RenderingContext, w: number, h: number, format: number = gl.RGBA8, levels = 1): Target {
  const tex = makeTexture(gl, w, h, format, levels);
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  return { tex, fbo, w, h };
}

export function freeTarget(gl: WebGL2RenderingContext, t: Target): void {
  gl.deleteFramebuffer(t.fbo);
  gl.deleteTexture(t.tex);
}
