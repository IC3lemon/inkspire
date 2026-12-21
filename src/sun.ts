// Where the light comes from at an hour, for everything that throws a shadow: how far a shadow falls
// from something lying on the desk (CSS px), how soft it is, and which side things are lit from. All of
// it moves smoothly with the clock: the sun comes round from the left in the morning to the right by
// evening, and as the room gets dark the lamp, low on the left, takes over.

export interface Light { x: number; y: number; blur: number; side: number }

const clamp = (v: number, a = -1, b = 1) => Math.max(a, Math.min(b, v));
const ease = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** how dark the room is at an hour: 0 in daylight, 1 at night. Dusk and dawn take the best part of two hours */
export function darkness(hour: number): number {
  return hour > 12 ? ease(18.8, 20.7, hour) : 1 - ease(4.7, 6.5, hour);
}

/** dark: how far the lamp has taken over from the sun, 0 to 1 */
export function lightAt(hour: number, dark: number): Light {
  // the lower the sun, the longer and softer the shadows
  const turn = clamp((hour - 12.5) / 7), low = Math.abs(turn), mix = (d: number, n: number) => d + (n - d) * dark;
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    x: r(mix(-turn * 8, 4)), y: r(mix(3.5 + 4 * low, 6)), blur: r(mix(3 + 5 * low, 7)),
    // things on the desk are lit from a side; drawn again only when it has moved an eighth of the way
    side: Math.round(mix(clamp(turn / 0.55), -1) * 8) / 8,
  };
}
