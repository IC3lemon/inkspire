/// <reference types="vite/client" />
declare module 'gifenc' {
  export function GIFEncoder(o?: object): {
    writeFrame(index: Uint8Array, w: number, h: number, o: { palette?: number[][]; delay?: number; repeat?: number; transparent?: boolean; transparentIndex?: number; dispose?: number }): void;
    finish(): void;
    bytes(): Uint8Array<ArrayBuffer>;
  };
  export function quantize(rgba: Uint8Array | Uint8ClampedArray, n: number, o?: object): number[][];
  export function applyPalette(rgba: Uint8Array | Uint8ClampedArray, p: number[][], format?: string): Uint8Array;
}
