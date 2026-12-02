/** The forward DCT and the quantisation of the encoder, as libjpeg does them by default: the quantisation tables of
 *  a quality, and one 8×8 block transformed and quantised.
 *  WHY THIS ARITHMETIC. T.81 defines the forward DCT in real numbers (A.3.3) and leaves the arithmetic to the encoder;
 *  the bytes depend on it. This file follows libjpeg's accurate integer method, its default (`jpeg_fdct_islow`,
 *  jfdctint.c: the Loeffler-Ligtenberg-Moschytz algorithm with 13-bit constants, rows first with 2 extra bits, then
 *  columns), and libjpeg-turbo's quantisation (`quantize` and `compute_reciprocal`, jcdctmgr.c: each coefficient
 *  divided by 8 times its step, rounded half away from zero, by a 16-bit reciprocal), so that the encoder's bytes are
 *  libjpeg-turbo's for the same pixels (`encode.test.ts`). Changing any of these changes every picture's bytes.
 *  Until 0.4.0 this was jpeg-js's arithmetic (the AAN float DCT of `jfdctflt.c`, a float reciprocal table).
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

/** The numbers of jfdctint.c, as a constant enumeration: each use is the number itself (`inverse-dct-islow.ts` says
 *  why). */
const enum Fdct {
  CONST_BITS = 13,
  PASS1_BITS = 2,
  FIX_0_298631336 = 2446,
  FIX_0_390180644 = 3196,
  FIX_0_541196100 = 4433,
  FIX_0_765366865 = 6270,
  FIX_0_899976223 = 7373,
  FIX_1_175875602 = 9633,
  FIX_1_501321110 = 12299,
  FIX_1_847759065 = 15137,
  FIX_1_961570560 = 16069,
  FIX_2_053119869 = 16819,
  FIX_2_562915447 = 20995,
  FIX_3_072711026 = 25172,
  ROW_SHIFT = CONST_BITS - PASS1_BITS,
  ROW_ROUND = 1 << (ROW_SHIFT - 1),
  COLUMN_SHIFT = CONST_BITS + PASS1_BITS,
  COLUMN_ROUND = 1 << (COLUMN_SHIFT - 1),
  DC_ROUND = 1 << (PASS1_BITS - 1),
  /** The bits of a `DCTELEM` in a libjpeg-turbo built with its SIMD code, which `compute_reciprocal` counts with. */
  WORD = 16,
}

/** The division of a coefficient by 8 times a step, as `compute_reciprocal` prepares it: per coefficient (natural
 *  order) the reciprocal, then the correction added before the product, then the shift. Tried and
 *  dropped (measured, same bytes): the least magnitude whose quotient is not zero kept beside them, so that a
 *  coefficient under it takes no product, no gain. */
export type Divisors = Int32Array;

/** Quantisation tables of one quality: the bytes of the DQT segments (zig-zag order) and the divisors (natural
 *  order). The quality scale is IJG's (`jpeg_quality_scaling` and `jpeg_add_quant_table`, jcparam.c, values kept
 *  within 1..255): it is no part of T.81, which only gives example tables (annex K). */
export interface QuantTables {
  readonly luminance: Uint8Array;
  readonly chrominance: Uint8Array;
  readonly luminanceDivisors: Divisors;
  readonly chrominanceDivisors: Divisors;
}

/** `compute_reciprocal` of jcdctmgr.c for each step of `table` (zig-zag order) times 8, the scale `jpeg_fdct_islow`
 *  leaves on its output. */
const divisorsOf = (table: Uint8Array): Divisors => {
  const out = new Int32Array(192);
  for (let k = 0; k < 64; k++) {
    const divisor = table[NATURAL_TO_ZIGZAG[k]!]! << 3;
    const b = 31 - Math.clz32(divisor);
    let r = Fdct.WORD + b;
    let reciprocal = Math.floor(2 ** r / divisor);
    const remainder = 2 ** r % divisor;
    let correction = divisor >> 1;
    if (remainder === 0) {
      // A power of two: the reciprocal is one bit too wide for a word.
      reciprocal >>= 1;
      r -= 1;
    } else if (remainder <= divisor >> 1) correction += 1;
    else reciprocal += 1;
    out[k] = reciprocal;
    out[64 + k] = correction;
    out[128 + k] = r;
  }
  return out;
};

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
  return {
    luminance,
    chrominance,
    luminanceDivisors: divisorsOf(luminance),
    chrominanceDivisors: divisorsOf(chrominance),
  };
};

/** The transform of one 8×8 block of samples less 128 (`jpeg_fdct_islow`, in place: the rows, which gain `PASS1_BITS`
 *  bits, then the columns, which lose them), then its quantisation into `out`, natural order (`quantize`). Every sum
 *  stays within 32 bits: a sample holds 8 bits. The two passes are written out: one function for both, told its step
 *  and its shifts, cost a tenth of an encode (measured). */
export const forwardDctQuantise = (data: Int32Array, divisors: Divisors, out: Int32Array): void => {
  for (let o = 0; o < 64; o += 8) {
    const d0 = data[o]!;
    const d1 = data[o + 1]!;
    const d2 = data[o + 2]!;
    const d3 = data[o + 3]!;
    const d4 = data[o + 4]!;
    const d5 = data[o + 5]!;
    const d6 = data[o + 6]!;
    const d7 = data[o + 7]!;
    const tmp0 = d0 + d7;
    let tmp7 = d0 - d7;
    const tmp1 = d1 + d6;
    let tmp6 = d1 - d6;
    const tmp2 = d2 + d5;
    let tmp5 = d2 - d5;
    const tmp3 = d3 + d4;
    let tmp4 = d3 - d4;
    // Even part.
    const tmp10 = tmp0 + tmp3;
    const tmp13 = tmp0 - tmp3;
    const tmp11 = tmp1 + tmp2;
    const tmp12 = tmp1 - tmp2;
    data[o] = (tmp10 + tmp11) << Fdct.PASS1_BITS;
    data[o + 4] = (tmp10 - tmp11) << Fdct.PASS1_BITS;
    let z1 = (tmp12 + tmp13) * Fdct.FIX_0_541196100;
    data[o + 2] = (z1 + tmp13 * Fdct.FIX_0_765366865 + Fdct.ROW_ROUND) >> Fdct.ROW_SHIFT;
    data[o + 6] = (z1 - tmp12 * Fdct.FIX_1_847759065 + Fdct.ROW_ROUND) >> Fdct.ROW_SHIFT;
    // Odd part.
    z1 = tmp4 + tmp7;
    let z2 = tmp5 + tmp6;
    let z3 = tmp4 + tmp6;
    let z4 = tmp5 + tmp7;
    const z5 = (z3 + z4) * Fdct.FIX_1_175875602;
    tmp4 *= Fdct.FIX_0_298631336;
    tmp5 *= Fdct.FIX_2_053119869;
    tmp6 *= Fdct.FIX_3_072711026;
    tmp7 *= Fdct.FIX_1_501321110;
    z1 *= -Fdct.FIX_0_899976223;
    z2 *= -Fdct.FIX_2_562915447;
    z3 = z3 * -Fdct.FIX_1_961570560 + z5;
    z4 = z4 * -Fdct.FIX_0_390180644 + z5;
    data[o + 7] = (tmp4 + z1 + z3 + Fdct.ROW_ROUND) >> Fdct.ROW_SHIFT;
    data[o + 5] = (tmp5 + z2 + z4 + Fdct.ROW_ROUND) >> Fdct.ROW_SHIFT;
    data[o + 3] = (tmp6 + z2 + z3 + Fdct.ROW_ROUND) >> Fdct.ROW_SHIFT;
    data[o + 1] = (tmp7 + z1 + z4 + Fdct.ROW_ROUND) >> Fdct.ROW_SHIFT;
  }
  for (let o = 0; o < 8; o++) {
    const d0 = data[o]!;
    const d1 = data[o + 8]!;
    const d2 = data[o + 16]!;
    const d3 = data[o + 24]!;
    const d4 = data[o + 32]!;
    const d5 = data[o + 40]!;
    const d6 = data[o + 48]!;
    const d7 = data[o + 56]!;
    const tmp0 = d0 + d7;
    let tmp7 = d0 - d7;
    const tmp1 = d1 + d6;
    let tmp6 = d1 - d6;
    const tmp2 = d2 + d5;
    let tmp5 = d2 - d5;
    const tmp3 = d3 + d4;
    let tmp4 = d3 - d4;
    // Even part.
    const tmp10 = tmp0 + tmp3;
    const tmp13 = tmp0 - tmp3;
    const tmp11 = tmp1 + tmp2;
    const tmp12 = tmp1 - tmp2;
    data[o] = (tmp10 + tmp11 + Fdct.DC_ROUND) >> Fdct.PASS1_BITS;
    data[o + 32] = (tmp10 - tmp11 + Fdct.DC_ROUND) >> Fdct.PASS1_BITS;
    let z1 = (tmp12 + tmp13) * Fdct.FIX_0_541196100;
    data[o + 16] = (z1 + tmp13 * Fdct.FIX_0_765366865 + Fdct.COLUMN_ROUND) >> Fdct.COLUMN_SHIFT;
    data[o + 48] = (z1 - tmp12 * Fdct.FIX_1_847759065 + Fdct.COLUMN_ROUND) >> Fdct.COLUMN_SHIFT;
    // Odd part.
    z1 = tmp4 + tmp7;
    let z2 = tmp5 + tmp6;
    let z3 = tmp4 + tmp6;
    let z4 = tmp5 + tmp7;
    const z5 = (z3 + z4) * Fdct.FIX_1_175875602;
    tmp4 *= Fdct.FIX_0_298631336;
    tmp5 *= Fdct.FIX_2_053119869;
    tmp6 *= Fdct.FIX_3_072711026;
    tmp7 *= Fdct.FIX_1_501321110;
    z1 *= -Fdct.FIX_0_899976223;
    z2 *= -Fdct.FIX_2_562915447;
    z3 = z3 * -Fdct.FIX_1_961570560 + z5;
    z4 = z4 * -Fdct.FIX_0_390180644 + z5;
    data[o + 56] = (tmp4 + z1 + z3 + Fdct.COLUMN_ROUND) >> Fdct.COLUMN_SHIFT;
    data[o + 40] = (tmp5 + z2 + z4 + Fdct.COLUMN_ROUND) >> Fdct.COLUMN_SHIFT;
    data[o + 24] = (tmp6 + z2 + z3 + Fdct.COLUMN_ROUND) >> Fdct.COLUMN_SHIFT;
    data[o + 8] = (tmp7 + z1 + z4 + Fdct.COLUMN_ROUND) >> Fdct.COLUMN_SHIFT;
  }
  for (let i = 0; i < 64; i++) {
    const value = data[i]!;
    // The product is libjpeg-turbo's unsigned 32-bit one: `>>>` reads it so.
    const quotient = (((value < 0 ? -value : value) + divisors[64 + i]!) * divisors[i]!) >>> divisors[128 + i]!;
    out[i] = value < 0 ? -quotient : quotient;
  }
};
