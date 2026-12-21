// From raw pointer events to a line worth drawing.
//
// The pen point is towed by a critically damped spring. Unlike averaging, that gives a path with
// continuous curvature and no overshoot: tremor disappears, speed changes stay graceful, and the
// line always arrives where the pen is. Pressure and tilt ride the same spring, so thickness
// stays in step with position.

export interface Sample {
  x: number;
  y: number;
  /** 0..1 */
  p: number;
  /** 0 = upright, 1 = lying down */
  tilt: number;
  /** direction the pen leans, radians */
  azimuth: number;
  /** ms */
  t: number;
}

type Emit = (s: Sample) => void;

export class Towline {
  private s: Sample | null = null;
  private v = { x: 0, y: 0, p: 0, tilt: 0, azimuth: 0 };
  private goal: Sample | null = null;
  /** the pen position before `goal`, so the path between samples can bend the way the hand did */
  private prev: { x: number; y: number } | null = null;
  private rested = 0;
  private omega: number;
  private emit: Emit;

  /** steady: 0..1 */
  constructor(steady: number, emit: Emit) {
    const ms = steady <= 0.001 ? 0 : 1.5 + steady * steady * 90; // time constant
    this.omega = ms ? 1 / ms : 0;
    this.emit = emit;
  }

  push(g: Sample): void {
    if (!this.s) {
      this.s = { ...g };
      this.goal = g;
      this.emit({ ...g });
      return;
    }
    if (!this.omega) {
      this.s = { ...g };
      this.goal = g;
      this.emit({ ...g });
      return;
    }
    // Slide the goal along with the pen instead of jumping it. A quick stroke leaves big gaps
    // between samples, and straight lines across them would show as corners, so it follows the
    // parabola through the last three positions: nearly a true curve, and no waiting for the next.
    const from = this.goal!, span = Math.max(0.1, Math.min(60, g.t - from.t)), n = Math.ceil(span / 2);
    const gap = Math.hypot(g.x - from.x, g.y - from.y);
    let bx = 0, by = 0;
    if (this.prev && gap > 0.01) {
      // centripetal spacing keeps uneven samples from throwing the curve wide
      const a = Math.sqrt(Math.hypot(from.x - this.prev.x, from.y - this.prev.y)), b = Math.sqrt(gap), q = (b * b) / (a + b);
      bx = q * ((g.x - from.x) / b - (from.x - this.prev.x) / a);
      by = q * ((g.y - from.y) / b - (from.y - this.prev.y) / a);
    }
    for (let i = 1; i <= n; i++) {
      const k = i / n, bend = k * (k - 1);
      this.step(
        {
          x: from.x + (g.x - from.x) * k + bx * bend, y: from.y + (g.y - from.y) * k + by * bend, p: from.p + (g.p - from.p) * k,
          tilt: from.tilt + (g.tilt - from.tilt) * k, azimuth: g.azimuth, t: from.t + span * k,
        },
        span / n,
      );
      if (i === n || (i & 1) === 0) this.emit({ ...this.s });
    }
    if (gap > 0.01) this.prev = from;
    this.goal = g;
  }

  /** the pen is resting: let the line catch up */
  idle(now: number): boolean {
    if (!this.s || !this.goal || !this.omega) return false;
    const g = this.goal;
    if (Math.hypot(g.x - this.s.x, g.y - this.s.y) < 0.3) return false;
    const dt = Math.min(24, now - Math.max(g.t, this.rested)), n = Math.ceil(dt / 4);
    if (dt <= 0) return true;
    // keeps its own clock: a sample that was already on its way still gets its full, curved path
    this.rested = now;
    for (let i = 0; i < n; i++) {
      this.step(g, dt / n);
      this.emit({ ...this.s });
    }
    return true;
  }

  /** lift: run the spring out so the stroke ends under the pen, keeping the taper */
  finish(): void {
    if (!this.s || !this.goal || !this.omega) return;
    const g = this.goal;
    for (let i = 0; i < 400; i++) {
      if (Math.hypot(g.x - this.s.x, g.y - this.s.y) < 0.25) break;
      this.step(g, 2);
      if (i & 1) this.emit({ ...this.s });
    }
    this.emit({ ...this.s, x: g.x, y: g.y });
  }

  private step(g: Sample, dt: number): void {
    // closed form of a critically damped spring: exact for any dt, so it can't blow up
    const s = this.s!, v = this.v, w = this.omega * 2, e = Math.exp(-w * dt);
    for (const k of ['x', 'y', 'p', 'tilt'] as const) {
      const d = s[k] - g[k], c = v[k] + w * d;
      s[k] = g[k] + (d + c * dt) * e;
      v[k] = (v[k] - w * c * dt) * e;
    }
    let a = g.azimuth - s.azimuth;
    a -= Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
    s.azimuth += a * (1 - e);
    s.t = g.t;
  }
}

/** pressure for devices that have none: brisk = thin, and strokes swell in from a fine point */
export class MousePressure {
  private p = 0;
  private last: { x: number; y: number; t: number } | null = null;
  private travel = 0;

  at(x: number, y: number, t: number, zoom: number): number {
    if (this.last) {
      const d = Math.hypot(x - this.last.x, y - this.last.y) * zoom, dt = Math.max(1, t - this.last.t);
      this.travel += d;
      const speed = d / dt; // css px per ms
      const want = Math.max(0.28, 0.78 - speed * 0.14) * Math.min(1, 0.35 + this.travel / 40);
      this.p += (want - this.p) * Math.min(1, d / 18 + 0.04);
    } else this.p = 0.3;
    this.last = { x, y, t };
    return this.p;
  }
}

/** tilt as the engine wants it, from whichever pair of angles the browser reports */
export function tiltOf(e: PointerEvent): { tilt: number; azimuth: number } {
  if (e.pointerType !== 'pen') return { tilt: 0, azimuth: 0 };
  let alt = e.altitudeAngle, azi = e.azimuthAngle;
  if (alt === undefined || azi === undefined) {
    const tx = Math.tan((e.tiltX * Math.PI) / 180), ty = Math.tan((e.tiltY * Math.PI) / 180);
    azi = Math.atan2(ty, tx);
    alt = Math.atan(1 / Math.max(1e-4, Math.hypot(tx, ty)));
  }
  // pens are normally held around 55°; only a deliberate lean counts as shading
  const t = (0.8 - alt) / 0.42;
  return { tilt: Math.max(0, Math.min(1, t)), azimuth: azi };
}

/** what the hand was probably trying to draw, for hold-to-straighten */
export function guessShape(pts: readonly Sample[]): { kind: 'line' } | { kind: 'ellipse'; cx: number; cy: number; a: number; b: number; turn: number } | null {
  if (pts.length < 6) return null;
  const a = pts[0], z = pts[pts.length - 1];
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  const gap = Math.hypot(z.x - a.x, z.y - a.y);
  if (len < 24) return null;
  if (gap > len * 0.82) return { kind: 'line' };
  if (gap > len * 0.22) return null;
  // closed: principal axes of the outline give the ellipse
  let cx = 0, cy = 0, w = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cx += ((pts[i].x + pts[i - 1].x) / 2) * d;
    cy += ((pts[i].y + pts[i - 1].y) / 2) * d;
    w += d;
  }
  cx /= w;
  cy /= w;
  let xx = 0, yy = 0, xy = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y), x = pts[i].x - cx, y = pts[i].y - cy;
    xx += x * x * d;
    yy += y * y * d;
    xy += x * y * d;
  }
  let turn = 0.5 * Math.atan2(2 * xy, xx - yy);
  const c = Math.cos(turn), s = Math.sin(turn);
  let ra = 0, rb = 0;
  for (const p of pts) {
    ra = Math.max(ra, Math.abs((p.x - cx) * c + (p.y - cy) * s));
    rb = Math.max(rb, Math.abs((p.y - cy) * c - (p.x - cx) * s));
  }
  if (Math.min(ra, rb) / Math.max(ra, rb) > 0.86) {
    ra = rb = (ra + rb) / 2;
    turn = 0;
  }
  return { kind: 'ellipse', cx, cy, a: ra, b: rb, turn };
}
