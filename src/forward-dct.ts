/** The forward DCT and the quantisation of the encoder: the quantisation tables of a quality, and one 8×8 block
 *  transformed and quantised.
 *  WHY THIS ARITHMETIC. T.81 defines the forward DCT in real numbers (A.3.3) and leaves the arithmetic to the encoder;
 *  the bytes depend on it. This file keeps jpeg-js's (itself Adobe's AS3 encoder, after IJG's `jfdctflt.c`): the AAN
 *  float DCT, and quantisation by a reciprocal table rounded half away from zero. Changing any of these changes every
 *  picture's bytes.
 *  NOT here: the colour conversion and the sampling of the blocks, the entropy coding (`encode.ts`). */

import { NATURAL_TO_ZIGZAG } from "./zigzag";

/** T.81 table K.1 (luminance) and K.2 (chrominance), natural order. */
const LUMINANCE_QUANT = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51,
  87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMINANCE_QUANT = [
  17,
  18,
  24,
  47,
  99,
  99,
  99,
  99,
  18,
  21,
  26,
  66,
  99,
  99,
  99,
  99,
  24,
  26,
  56,
  99,
  99,
  99,
  99,
  99,
  47,
  66,
  99,
  99,
  99,
  99,
  99,
  99,
  ...new Array<number>(32).fill(99),
];

/** AAN scale factors of IJG's `jfdctflt.c`, as jpeg-js writes them. */
const AAN_SCALE = [1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.5411961, 0.275899379];

/** Quantisation tables of one quality: the bytes of the DQT segment
 *  (zig-zag order) and the reciprocal divisors of the float DCT (natural
 *  order). The quality scale is IJG's (`jcparam.c`), which jpeg-js copies:
 *  it is no part of T.81, which only gives example tables (annex K). */
export interface QuantTables {
  readonly luminance: Uint8Array;
  readonly chrominance: Uint8Array;
  readonly luminanceDivisors: Float64Array;
  readonly chrominanceDivisors: Float64Array;
}

export const quantTables = (quality: number): QuantTables => {
  const scale = quality < 50 ? Math.floor(5000 / quality) : Math.floor(200 - quality * 2);
  const scaled = (base: readonly number[]): Uint8Array => {
    const out = new Uint8Array(64);
    for (let i = 0; i < 64; i++)
      out[NATURAL_TO_ZIGZAG[i]!] = Math.min(255, Math.max(1, Math.floor((base[i]! * scale + 50) / 100)));
    return out;
  };
  const luminance = scaled(LUMINANCE_QUANT);
  const chrominance = scaled(CHROMINANCE_QUANT);
  const luminanceDivisors = new Float64Array(64);
  const chrominanceDivisors = new Float64Array(64);
  for (let row = 0, k = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++, k++) {
      // Same product order as jpeg-js. Reassociating it gave the same bytes on
      // every test case (mutation tried 06/10/2026): kept anyway, unproven elsewhere.
      luminanceDivisors[k] = 1.0 / (luminance[NATURAL_TO_ZIGZAG[k]!]! * AAN_SCALE[row]! * AAN_SCALE[col]! * 8.0);
      chrominanceDivisors[k] = 1.0 / (chrominance[NATURAL_TO_ZIGZAG[k]!]! * AAN_SCALE[row]! * AAN_SCALE[col]! * 8.0);
    }
  }
  return { luminance, chrominance, luminanceDivisors, chrominanceDivisors };
};

/** In-place AAN forward DCT of one 8×8 block (rows, then columns), then
 *  quantisation into `out`, natural order. Operation for operation as in
 *  jpeg-js's `fDCTQuant`. */
export const forwardDctQuantise = (data: Float64Array, divisors: Float64Array, out: Int32Array): void => {
  for (let pass = 0; pass < 2; pass++) {
    // Pass 0 walks rows (step 1 inside a line, 8 between lines), pass 1 columns.
    const step = pass === 0 ? 1 : 8;
    const stride = pass === 0 ? 8 : 1;
    for (let line = 0, o = 0; line < 8; line++, o += stride) {
      const d0 = data[o]!;
      const d1 = data[o + step]!;
      const d2 = data[o + 2 * step]!;
      const d3 = data[o + 3 * step]!;
      const d4 = data[o + 4 * step]!;
      const d5 = data[o + 5 * step]!;
      const d6 = data[o + 6 * step]!;
      const d7 = data[o + 7 * step]!;
      const tmp0 = d0 + d7;
      const tmp7 = d0 - d7;
      const tmp1 = d1 + d6;
      const tmp6 = d1 - d6;
      const tmp2 = d2 + d5;
      const tmp5 = d2 - d5;
      const tmp3 = d3 + d4;
      const tmp4 = d3 - d4;
      // Even part.
      let tmp10 = tmp0 + tmp3;
      const tmp13 = tmp0 - tmp3;
      let tmp11 = tmp1 + tmp2;
      let tmp12 = tmp1 - tmp2;
      data[o] = tmp10 + tmp11;
      data[o + 4 * step] = tmp10 - tmp11;
      const z1 = (tmp12 + tmp13) * 0.707106781;
      data[o + 2 * step] = tmp13 + z1;
      data[o + 6 * step] = tmp13 - z1;
      // Odd part.
      tmp10 = tmp4 + tmp5;
      tmp11 = tmp5 + tmp6;
      tmp12 = tmp6 + tmp7;
      const z5 = (tmp10 - tmp12) * 0.382683433;
      const z2 = 0.5411961 * tmp10 + z5;
      const z4 = 1.306562965 * tmp12 + z5;
      const z3 = tmp11 * 0.707106781;
      const z11 = tmp7 + z3;
      const z13 = tmp7 - z3;
      data[o + 5 * step] = z13 + z2;
      data[o + 3 * step] = z13 - z2;
      data[o + step] = z11 + z4;
      data[o + 7 * step] = z11 - z4;
    }
  }
  for (let i = 0; i < 64; i++) {
    const q = data[i]! * divisors[i]!;
    out[i] = q > 0.0 ? (q + 0.5) | 0 : (q - 0.5) | 0;
  }
};
