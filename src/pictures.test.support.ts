/** The RGBA pictures the encoder's tests encode, built here, and the cases whose bytes are pinned
 *  (`fixtures/encoder-reference.json`, read by `encode.test.ts`). */

import type { JpegRgbaImage } from "./encode";

/** Deterministic pseudo-random bytes (a linear congruential generator). */
export const noise = (length: number, seed = 1): Uint8Array => {
  const out = new Uint8Array(length);
  let s = seed >>> 0;
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
};

export const rgbaNoise = (width: number, height: number, seed = 1): JpegRgbaImage => {
  const data = noise(width * height * 4, seed);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width, height, data };
};

export const rgbaUniform = (width: number, height: number, [r, g, b]: [number, number, number]): JpegRgbaImage => {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
  return { width, height, data };
};

/** A smooth picture: what a photograph's blocks look like, unlike noise. */
export const rgbaGradient = (width: number, height: number): JpegRgbaImage => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(
        [
          (x * 255) / Math.max(1, width - 1),
          (y * 255) / Math.max(1, height - 1),
          ((x + y) * 255) / Math.max(1, width + height - 2),
          255,
        ],
        (y * width + x) * 4,
      );
    }
  }
  return { width, height, data };
};

export interface EncoderCase {
  readonly name: string;
  readonly image: JpegRgbaImage;
  readonly quality: number;
  readonly fixedTables: boolean;
}

const SIZES = [
  [1, 1],
  [15, 17],
  [16, 16],
  [17, 9],
  [257, 131],
] as const;

/** Sizes on and off the 16-pixel MCU grid, smooth, noisy and flat pictures, the qualities the scale's two branches
 *  and its two ends give, per-image and example tables. */
export const ENCODER_CASES: readonly EncoderCase[] = [
  ...SIZES.flatMap(([width, height]) => [
    { name: `gradient ${width}x${height} q90`, image: rgbaGradient(width, height), quality: 90, fixedTables: false },
    {
      name: `noise ${width}x${height} q80`,
      image: rgbaNoise(width, height, width + height),
      quality: 80,
      fixedTables: false,
    },
    {
      name: `noise ${width}x${height} q80 example tables`,
      image: rgbaNoise(width, height, width + height),
      quality: 80,
      fixedTables: true,
    },
  ]),
  { name: "gradient 64x48 q100", image: rgbaGradient(64, 48), quality: 100, fixedTables: false },
  { name: "gradient 64x48 q50", image: rgbaGradient(64, 48), quality: 50, fixedTables: false },
  { name: "gradient 64x48 q25 example tables", image: rgbaGradient(64, 48), quality: 25, fixedTables: true },
  { name: "noise 33x31 q1", image: rgbaNoise(33, 31, 7), quality: 1, fixedTables: false },
  { name: "flat 16x16 q80", image: rgbaUniform(16, 16, [200, 30, 90]), quality: 80, fixedTables: false },
  { name: "flat 40x24 q80", image: rgbaUniform(40, 24, [10, 200, 10]), quality: 80, fixedTables: false },
];
