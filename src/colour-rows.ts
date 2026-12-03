/** libjpeg's YCbCr to RGB tables (`jdcolor.c`, `build_ycc_rgb_table`), and the conversion of output rows where they
 *  lie: libjpeg converts each group of rows as it leaves the upsampling, never a whole picture of components, and the
 *  decoder does the same when it is asked for RGB or RGBA (`decode-pixels.ts`), in the buffer it returns.
 *  NOT here: the conversion of components a caller already holds (`colour.ts`), which rows are complete
 *  (`picture-output.ts`). */

/** The numbers of `jdcolor.c`, as a constant enumeration: each use is the number itself (`inverse-dct-islow.ts` says
 *  why). `FIX(x)` is `(int)(x * 65536 + 0.5)`. */
export const enum Ycc {
  SCALEBITS = 16,
  ONE_HALF = 32768,
  CENTRE = 128,
  FIX_1_40200 = 91881,
  FIX_1_77200 = 116130,
  FIX_0_71414 = 46802,
  FIX_0_34414 = 22554,
}

/** The four tables of `build_ycc_rgb_table`, indexed by the 8-bit Cb or Cr: the red and blue terms rounded, the green
 *  terms left scaled, their half carried by the Cb one. */
export const CR_R = new Int32Array(256);
export const CB_B = new Int32Array(256);
export const CR_G = new Int32Array(256);
export const CB_G = new Int32Array(256);
for (let i = 0; i < 256; i += 1) {
  const x = i - Ycc.CENTRE;
  CR_R[i] = (Ycc.FIX_1_40200 * x + Ycc.ONE_HALF) >> Ycc.SCALEBITS;
  CB_B[i] = (Ycc.FIX_1_77200 * x + Ycc.ONE_HALF) >> Ycc.SCALEBITS;
  CR_G[i] = -Ycc.FIX_0_71414 * x;
  CB_G[i] = -Ycc.FIX_0_34414 * x + Ycc.ONE_HALF;
}

/** Converts, where they lie, the pixels of `data` from byte `from` to byte `to`. */
export type RowConverter = (data: Uint8Array, from: number, to: number) => void;

/** The conversion of rows of `step` bytes per pixel (3: RGB, 4: RGBA) whose first bytes hold the decoded components:
 *  one grey sample, or three components, YCbCr when `transform`. `undefined` when the rows are already what is asked:
 *  untransformed RGB, three bytes per pixel. */
export function rowConverterOf(components: 1 | 3, transform: boolean, step: 3 | 4): RowConverter | undefined {
  if (components === 1) return step === 3 ? greyToRgb : greyToRgba;
  if (transform) return step === 3 ? yccToRgb : yccToRgba;
  return step === 3 ? undefined : opaque;
}

function greyToRgb(data: Uint8Array, from: number, to: number): void {
  for (let at = from; at < to; at += 3) {
    const grey = data[at]!;
    data[at + 1] = grey;
    data[at + 2] = grey;
  }
}

function greyToRgba(data: Uint8Array, from: number, to: number): void {
  for (let at = from; at < to; at += 4) {
    const grey = data[at]!;
    data[at + 1] = grey;
    data[at + 2] = grey;
    data[at + 3] = 255;
  }
}

function opaque(data: Uint8Array, from: number, to: number): void {
  for (let at = from + 3; at < to; at += 4) data[at] = 255;
}

function yccToRgb(data: Uint8Array, from: number, to: number): void {
  for (let at = from; at < to; at += 3) {
    const y = data[at]!;
    const cb = data[at + 1]!;
    const cr = data[at + 2]!;
    const red = y + CR_R[cr]!;
    const green = y + ((CB_G[cb]! + CR_G[cr]!) >> Ycc.SCALEBITS);
    const blue = y + CB_B[cb]!;
    data[at] = red < 0 ? 0 : red > 255 ? 255 : red;
    data[at + 1] = green < 0 ? 0 : green > 255 ? 255 : green;
    data[at + 2] = blue < 0 ? 0 : blue > 255 ? 255 : blue;
  }
}

function yccToRgba(data: Uint8Array, from: number, to: number): void {
  for (let at = from; at < to; at += 4) {
    const y = data[at]!;
    const cb = data[at + 1]!;
    const cr = data[at + 2]!;
    const red = y + CR_R[cr]!;
    const green = y + ((CB_G[cb]! + CR_G[cr]!) >> Ycc.SCALEBITS);
    const blue = y + CB_B[cb]!;
    data[at] = red < 0 ? 0 : red > 255 ? 255 : red;
    data[at + 1] = green < 0 ? 0 : green > 255 ? 255 : green;
    data[at + 2] = blue < 0 ? 0 : blue > 255 ? 255 : blue;
    data[at + 3] = 255;
  }
}
