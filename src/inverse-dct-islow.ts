/** The inverse DCT of our decoder, with libjpeg's "accurate integer" arithmetic, `jpeg_idct_islow` of jidctint.c
 *  (IJG libjpeg 6b, kept unchanged in libjpeg-turbo, whose x86 SIMD version gives the same bytes on real pictures but
 *  not on the extreme coefficients of the tests' built layouts, measured 01/12/2026,
 *  `libjpeg-reference.test.support.ts`): the Loeffler-Ligtenberg-Moschytz
 *  algorithm with 13-bit constants, columns first with 2 extra bits, then rows, then libjpeg's range-limit table
 *  (`prepare_range_limit_table`, jdmaster.c).
 *  Our sums are exact (JavaScript numbers up to 2^53) where libjpeg's are `JLONG`; they differ only on overflow, which
 *  a conforming stream does not reach.
 *  Speed: a pass whose inputs all lie within +-`INT_LIMIT` runs on 32-bit integers (`columnInt`, `rowInt`), where no sum can
 *  overflow, so the result is the exact one; any other pass takes the exact sums (`lineSums`). The lines whose seven
 *  inputs after the first are zero take libjpeg's shortcut, which gives what the full line gives; they are told from
 *  the columns of the block that hold a value, noted once while dequantizing. A coefficient is dequantized by
 *  `Math.imul`: 16 bits times a step of at most 16 bits (T.81 B.2.4.1) stays within 32, and the plain product, a floating-point
 *  number to V8, cost a conversion at every use (9 % of a decode, measured).
 *  Tried and dropped (02/12/2026, each measured over 260 real pictures, output unchanged): shorter lines for the
 *  blocks whose values lie in their first two or four rows or columns (two general blocks in three), 9 or 4
 *  multiplications instead of 12, no gain: the time of a line is in its eight stores and range-limit reads, not in
 *  its arithmetic; a row stored as two 32-bit words instead of eight bytes, 1 %, not worth a second byte order; the
 *  dequantized block kept apart from the output of pass 1, so that only the rows written are zeroed, under 1 %.
 *  NOT here: where the samples go (`component-lines.ts`). */

import { ZIGZAG_TO_NATURAL } from "./zigzag";

/** The transform of one block: `coefficients[offset .. offset + 63]` (natural order) times `quantization` (natural
 *  order), written as 64 samples into `out`: the sample of row r, column c at `outOffset + r * stride + c` (by default
 *  the 64 in a row from 0). `last`, when given, is a bound on the zigzag index of the last non-zero coefficient: the
 *  coefficients past it are not read. `step`, when given, is the distance between two samples of a row (the sample
 *  of row r, column c is then at `outOffset + r * stride + c * step`): the samples of one component among the
 *  interleaved ones of a picture. */
export type InverseDct = (
  coefficients: Int16Array,
  offset: number,
  quantization: Int32Array,
  out: Uint8Array,
  outOffset?: number,
  stride?: number,
  last?: number,
  step?: number,
) => void;

/** The numbers of the transform, as a constant enumeration: each use is the number itself. As constants of the
 *  module, which a bundle turns into variables, they were read at each use and never folded: a line of the transform
 *  took 21 ns where it takes 14 (measured 02/12/2026). */
const enum Islow {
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
  /** The bound of the 32-bit lines: with every input within +-2^13, the largest sum of a line is below
   *  178219 * 2^13 (the absolute sum of the constants along its longest path), under 2^31 with the rounding added. */
  INT_LIMIT = 1 << 13,
  /** A value plus `INT_LIMIT`, shifted right by this, is zero when the value is within +-`INT_LIMIT`. */
  INT_SHIFT = 14,
  // `DESCALE(x, n)` is x / 2^n rounded, an arithmetic shift of the sum: `Math.floor((x + 2^(n-1)) * 2^-n)`, exact
  // on a double, and `(x + 2^(n-1)) >> n` on a sum within 32 bits. Where only the ten bits `& 1023` of the result
  // are read (pass 2), the shift gives the same bits whatever the sum.
  PASS1_SHIFT = CONST_BITS - PASS1_BITS,
  PASS1_ROUND = 1 << (PASS1_SHIFT - 1),
  PASS1_GAIN = 1 << PASS1_BITS,
  PASS2_SHIFT = CONST_BITS + PASS1_BITS + 3,
  PASS2_ROUND = 1 << (PASS2_SHIFT - 1),
  FLAT_SHIFT = PASS1_BITS + 3,
  FLAT_ROUND = 1 << (FLAT_SHIFT - 1),
}

/** libjpeg's post-IDCT range limit, indexed by `value & 1023` where `value` is the sample less 128: 0..127 give
 *  128..255, 128..511 give 255, 512..895 give 0, 896..1023 give 0..127. */
const RANGE_LIMIT = Uint8Array.from({ length: 1024 }, (_, t) => {
  if (t < 128) return 128 + t;
  if (t < 512) return 255;
  if (t < 896) return 0;
  return t - 896;
});

/** One line of the transform, inputs `x0..x7` (natural frequency order), written as the eight sums before descaling
 *  into `sums` (positions 0..7), each `<< CONST_BITS` scaled. */
function lineSums(x: Float64Array, sums: Float64Array): void {
  // Even part.
  let z2 = x[2]!;
  let z3 = x[6]!;
  let z1 = (z2 + z3) * Islow.FIX_0_541196100;
  const tmp2e = z1 + z3 * -Islow.FIX_1_847759065;
  const tmp3e = z1 + z2 * Islow.FIX_0_765366865;
  z2 = x[0]!;
  z3 = x[4]!;
  const tmp0e = (z2 + z3) * 2 ** Islow.CONST_BITS;
  const tmp1e = (z2 - z3) * 2 ** Islow.CONST_BITS;
  const tmp10 = tmp0e + tmp3e;
  const tmp13 = tmp0e - tmp3e;
  const tmp11 = tmp1e + tmp2e;
  const tmp12 = tmp1e - tmp2e;
  // Odd part.
  let tmp0 = x[7]!;
  let tmp1 = x[5]!;
  let tmp2 = x[3]!;
  let tmp3 = x[1]!;
  z1 = tmp0 + tmp3;
  z2 = tmp1 + tmp2;
  z3 = tmp0 + tmp2;
  let z4 = tmp1 + tmp3;
  const z5 = (z3 + z4) * Islow.FIX_1_175875602;
  tmp0 *= Islow.FIX_0_298631336;
  tmp1 *= Islow.FIX_2_053119869;
  tmp2 *= Islow.FIX_3_072711026;
  tmp3 *= Islow.FIX_1_501321110;
  z1 *= -Islow.FIX_0_899976223;
  z2 *= -Islow.FIX_2_562915447;
  z3 = z3 * -Islow.FIX_1_961570560 + z5;
  z4 = z4 * -Islow.FIX_0_390180644 + z5;
  tmp0 += z1 + z3;
  tmp1 += z2 + z4;
  tmp2 += z2 + z3;
  tmp3 += z1 + z4;
  sums[0] = tmp10 + tmp3;
  sums[7] = tmp10 - tmp3;
  sums[1] = tmp11 + tmp2;
  sums[6] = tmp11 - tmp2;
  sums[2] = tmp12 + tmp1;
  sums[5] = tmp12 - tmp1;
  sums[3] = tmp13 + tmp0;
  sums[4] = tmp13 - tmp0;
}

/** Zero when `value` is within [-INT_LIMIT, INT_LIMIT), for any `value` within +-2^31. */
function outside(value: number): number {
  return (value + Islow.INT_LIMIT) >>> Islow.INT_SHIFT;
}

/** One column of pass 1 by 32-bit integer arithmetic, for inputs within +-`INT_LIMIT`: column `base` of the block
 *  `p`, transformed in place and descaled. Returns the values written, each plus `INT_LIMIT`, ORed together: its bits
 *  from `INT_SHIFT` up are clear when all of them are within +-`INT_LIMIT`.
 *  The same sums as `lineSums`, written twice (here and in `rowInt`) rather than once through an array of eight
 *  sums: stored then read back, the sums cost a quarter of the transform (measured). */
function columnInt(p: Int32Array, base: number): number {
  // Even part.
  let z2 = p[base + 16]!;
  let z3 = p[base + 48]!;
  let z1 = Math.imul(z2 + z3, Islow.FIX_0_541196100);
  const tmp2e = z1 - Math.imul(z3, Islow.FIX_1_847759065);
  const tmp3e = z1 + Math.imul(z2, Islow.FIX_0_765366865);
  z2 = p[base]!;
  z3 = p[base + 32]!;
  const tmp0e = (z2 + z3) << Islow.CONST_BITS;
  const tmp1e = (z2 - z3) << Islow.CONST_BITS;
  const tmp10 = tmp0e + tmp3e;
  const tmp13 = tmp0e - tmp3e;
  const tmp11 = tmp1e + tmp2e;
  const tmp12 = tmp1e - tmp2e;
  // Odd part.
  let tmp0 = p[base + 56]!;
  let tmp1 = p[base + 40]!;
  let tmp2 = p[base + 24]!;
  let tmp3 = p[base + 8]!;
  z1 = tmp0 + tmp3;
  z2 = tmp1 + tmp2;
  z3 = tmp0 + tmp2;
  let z4 = tmp1 + tmp3;
  const z5 = Math.imul(z3 + z4, Islow.FIX_1_175875602);
  tmp0 = Math.imul(tmp0, Islow.FIX_0_298631336);
  tmp1 = Math.imul(tmp1, Islow.FIX_2_053119869);
  tmp2 = Math.imul(tmp2, Islow.FIX_3_072711026);
  tmp3 = Math.imul(tmp3, Islow.FIX_1_501321110);
  z1 = Math.imul(z1, -Islow.FIX_0_899976223);
  z2 = Math.imul(z2, -Islow.FIX_2_562915447);
  z3 = (Math.imul(z3, -Islow.FIX_1_961570560) + z5) | 0;
  z4 = (Math.imul(z4, -Islow.FIX_0_390180644) + z5) | 0;
  tmp0 = (tmp0 + z1 + z3) | 0;
  tmp1 = (tmp1 + z2 + z4) | 0;
  tmp2 = (tmp2 + z2 + z3) | 0;
  tmp3 = (tmp3 + z1 + z4) | 0;
  const s0 = (tmp10 + tmp3 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  const s7 = (tmp10 - tmp3 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  const s1 = (tmp11 + tmp2 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  const s6 = (tmp11 - tmp2 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  const s2 = (tmp12 + tmp1 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  const s5 = (tmp12 - tmp1 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  const s3 = (tmp13 + tmp0 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  const s4 = (tmp13 - tmp0 + Islow.PASS1_ROUND) >> Islow.PASS1_SHIFT;
  p[base] = s0;
  p[base + 8] = s1;
  p[base + 16] = s2;
  p[base + 24] = s3;
  p[base + 32] = s4;
  p[base + 40] = s5;
  p[base + 48] = s6;
  p[base + 56] = s7;
  return (
    (s0 + Islow.INT_LIMIT) |
    (s1 + Islow.INT_LIMIT) |
    (s2 + Islow.INT_LIMIT) |
    (s3 + Islow.INT_LIMIT) |
    (s4 + Islow.INT_LIMIT) |
    (s5 + Islow.INT_LIMIT) |
    (s6 + Islow.INT_LIMIT) |
    (s7 + Islow.INT_LIMIT)
  );
}

/** One row of pass 2 by 32-bit integer arithmetic, for inputs within +-`INT_LIMIT`: the eight values of `p` from
 *  `base`, written as eight samples into `out` from `to`. */
function rowInt(p: Int32Array, base: number, out: Uint8Array, to: number, step: number): void {
  // Even part.
  let z2 = p[base + 2]!;
  let z3 = p[base + 6]!;
  let z1 = Math.imul(z2 + z3, Islow.FIX_0_541196100);
  const tmp2e = z1 - Math.imul(z3, Islow.FIX_1_847759065);
  const tmp3e = z1 + Math.imul(z2, Islow.FIX_0_765366865);
  z2 = p[base]!;
  z3 = p[base + 4]!;
  const tmp0e = (z2 + z3) << Islow.CONST_BITS;
  const tmp1e = (z2 - z3) << Islow.CONST_BITS;
  const tmp10 = tmp0e + tmp3e;
  const tmp13 = tmp0e - tmp3e;
  const tmp11 = tmp1e + tmp2e;
  const tmp12 = tmp1e - tmp2e;
  // Odd part.
  let tmp0 = p[base + 7]!;
  let tmp1 = p[base + 5]!;
  let tmp2 = p[base + 3]!;
  let tmp3 = p[base + 1]!;
  z1 = tmp0 + tmp3;
  z2 = tmp1 + tmp2;
  z3 = tmp0 + tmp2;
  let z4 = tmp1 + tmp3;
  const z5 = Math.imul(z3 + z4, Islow.FIX_1_175875602);
  tmp0 = Math.imul(tmp0, Islow.FIX_0_298631336);
  tmp1 = Math.imul(tmp1, Islow.FIX_2_053119869);
  tmp2 = Math.imul(tmp2, Islow.FIX_3_072711026);
  tmp3 = Math.imul(tmp3, Islow.FIX_1_501321110);
  z1 = Math.imul(z1, -Islow.FIX_0_899976223);
  z2 = Math.imul(z2, -Islow.FIX_2_562915447);
  z3 = (Math.imul(z3, -Islow.FIX_1_961570560) + z5) | 0;
  z4 = (Math.imul(z4, -Islow.FIX_0_390180644) + z5) | 0;
  tmp0 = (tmp0 + z1 + z3) | 0;
  tmp1 = (tmp1 + z2 + z4) | 0;
  tmp2 = (tmp2 + z2 + z3) | 0;
  tmp3 = (tmp3 + z1 + z4) | 0;
  out[to] = RANGE_LIMIT[((tmp10 + tmp3 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
  out[to + 7 * step] = RANGE_LIMIT[((tmp10 - tmp3 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
  out[to + step] = RANGE_LIMIT[((tmp11 + tmp2 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
  out[to + 6 * step] = RANGE_LIMIT[((tmp11 - tmp2 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
  out[to + 2 * step] = RANGE_LIMIT[((tmp12 + tmp1 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
  out[to + 5 * step] = RANGE_LIMIT[((tmp12 - tmp1 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
  out[to + 3 * step] = RANGE_LIMIT[((tmp13 + tmp0 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
  out[to + 4 * step] = RANGE_LIMIT[((tmp13 - tmp0 + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
}

/** The work arrays of a transform. */
interface Work {
  /** The dequantized block, then the output of pass 1. */
  readonly block: Int32Array;
  readonly inputs: Float64Array;
  readonly sums: Float64Array;
}

/** Pass 1 (columns) by 32-bit arithmetic, in place over the dequantized block; bit c of `below` is clear when column
 *  c holds no value under the first row. Returns zero when every value written is within +-`INT_LIMIT`. */
function columnsInt(block: Int32Array, below: number): number {
  let wide = 0;
  for (let column = 0; column < 8; column += 1) {
    if (((below >> column) & 1) === 0) {
      const dc = block[column]! << Islow.PASS1_BITS;
      for (let at = column; at < 64; at += 8) block[at] = dc;
      wide |= dc + Islow.INT_LIMIT;
    } else wide |= columnInt(block, column);
  }
  return wide >>> Islow.INT_SHIFT;
}

/** Pass 1 (columns) by exact sums, from the coefficients into the block; `below` as for `columnsInt`. */
function columnsExact(
  coefficients: Int16Array,
  offset: number,
  quantization: Int32Array,
  { block, inputs, sums }: Work,
  below: number,
): void {
  for (let column = 0; column < 8; column += 1) {
    for (let row = 0, at = column; row < 8; row += 1, at += 8)
      inputs[row] = coefficients[offset + at]! * quantization[at]!;
    if (((below >> column) & 1) === 0) {
      const dc = inputs[0]! * Islow.PASS1_GAIN;
      for (let at = column; at < 64; at += 8) block[at] = dc;
      continue;
    }
    lineSums(inputs, sums);
    for (let row = 0, at = column; row < 8; row += 1, at += 8)
      block[at] = Math.floor((sums[row]! + Islow.PASS1_ROUND) * 2 ** -Islow.PASS1_SHIFT);
  }
}

/** Pass 2 (rows), from the block into the samples: the first `count` rows are computed (8, or 1 when the eight are the
 *  same: it is then copied), as flat rows when `flat` (the seven values after the first of every row are zero), else
 *  by exact sums when `exact`, else by 32-bit arithmetic. */
function rows(
  work: Work,
  count: number,
  flat: boolean,
  exact: boolean,
  out: Uint8Array,
  outOffset: number,
  stride: number,
  step: number,
): void {
  const { block, inputs, sums } = work;
  const end = 8 * step;
  for (let row = 0, base = 0, to = outOffset; row < count; row += 1, base += 8, to += stride) {
    if (flat) {
      const sample = RANGE_LIMIT[((block[base]! + Islow.FLAT_ROUND) >> Islow.FLAT_SHIFT) & 1023]!;
      for (let at = 0; at < end; at += step) out[to + at] = sample;
    } else if (exact) {
      for (let column = 0; column < 8; column += 1) inputs[column] = block[base + column]!;
      lineSums(inputs, sums);
      for (let column = 0; column < 8; column += 1)
        out[to + column * step] = RANGE_LIMIT[((sums[column]! + Islow.PASS2_ROUND) >> Islow.PASS2_SHIFT) & 1023]!;
    } else rowInt(block, base, out, to, step);
  }
  for (let row = count, to = outOffset + row * stride; row < 8; row += 1, to += stride)
    for (let at = 0; at < end; at += step) out[to + at] = out[outOffset + at]!;
}

/** A block with no value under its first row: every column takes the shortcut, so pass 1 scales the first row, and
 *  the eight rows of pass 2 are the same. */
function firstRowBlock(
  coefficients: Int16Array,
  offset: number,
  quantization: Int32Array,
  work: Work,
  out: Uint8Array,
  outOffset: number,
  stride: number,
  step: number,
): void {
  const block = work.block;
  let wide = 0;
  let afterFirst = 0;
  for (let column = 0; column < 8; column += 1) {
    block[column] = Math.imul(coefficients[offset + column]!, quantization[column]!) << Islow.PASS1_BITS;
    wide |= outside(block[column]!);
    if (column > 0) afterFirst |= block[column]!;
  }
  if (afterFirst !== 0) {
    rows(work, 1, false, wide !== 0, out, outOffset, stride, step);
    return;
  }
  // Nothing but the first value: one sample for the whole block.
  firstValueBlock(Math.imul(coefficients[offset]!, quantization[0]!), out, outOffset, stride, step);
}

/** Indexed by a zigzag index k: the lowest row of the block that holds one of the coefficients 0..k. */
const LAST_ROW = Uint8Array.from({ length: 64 }, (_, k) => {
  let row = 0;
  for (let i = 0; i <= k; i += 1) row = Math.max(row, ZIGZAG_TO_NATURAL[i]! >> 3);
  return row;
});

/** A block holding its first coefficient only: one sample. */
function firstValueBlock(value: number, out: Uint8Array, outOffset: number, stride: number, step: number): void {
  const sample = RANGE_LIMIT[(((value << Islow.PASS1_BITS) + Islow.FLAT_ROUND) >> Islow.FLAT_SHIFT) & 1023]!;
  for (let row = 0, to = outOffset; row < 8; row += 1, to += stride) {
    out[to] = sample;
    out[to + step] = sample;
    out[to + 2 * step] = sample;
    out[to + 3 * step] = sample;
    out[to + 4 * step] = sample;
    out[to + 5 * step] = sample;
    out[to + 6 * step] = sample;
    out[to + 7 * step] = sample;
  }
}

/** Whether the eight coefficients from `at` are zero. */
function isZeroRow(c: Int16Array, at: number): boolean {
  return (c[at]! | c[at + 1]! | c[at + 2]! | c[at + 3]! | c[at + 4]! | c[at + 5]! | c[at + 6]! | c[at + 7]!) === 0;
}

/** A transform with its own work arrays (one per decode). */
export function createIslowInverseDct(): InverseDct {
  const work: Work = {
    block: new Int32Array(64),
    inputs: new Float64Array(8),
    sums: new Float64Array(8),
  };
  const block = work.block;
  return (coefficients, offset, quantization, out, outOffset = 0, stride = 8, last = 63, step = 1) => {
    // Many blocks of a real picture hold their first coefficient only, or nothing under their first row: told
    // first, from the bound when the scan gave one, then from the coefficients alone.
    if (last === 0) {
      firstValueBlock(Math.imul(coefficients[offset]!, quantization[0]!), out, outOffset, stride, step);
      return;
    }
    // Bit r of `filled` is set when row r (1..7) holds a coefficient.
    let filled = 0;
    for (let row = LAST_ROW[last]!; row > 0; row -= 1)
      if (!isZeroRow(coefficients, offset + 8 * row)) filled |= 1 << row;
    if (filled === 0) {
      firstRowBlock(coefficients, offset, quantization, work, out, outOffset, stride, step);
      return;
    }
    // The dequantized coefficients, a row at a time and without a test per value. `wide` stays zero while all of
    // them are within +-INT_LIMIT; `c0..c7` gather the values of each column under the first row.
    const v0 = Math.imul(coefficients[offset]!, quantization[0]!);
    const v1 = Math.imul(coefficients[offset + 1]!, quantization[1]!);
    const v2 = Math.imul(coefficients[offset + 2]!, quantization[2]!);
    const v3 = Math.imul(coefficients[offset + 3]!, quantization[3]!);
    const v4 = Math.imul(coefficients[offset + 4]!, quantization[4]!);
    const v5 = Math.imul(coefficients[offset + 5]!, quantization[5]!);
    const v6 = Math.imul(coefficients[offset + 6]!, quantization[6]!);
    const v7 = Math.imul(coefficients[offset + 7]!, quantization[7]!);
    block[0] = v0;
    block[1] = v1;
    block[2] = v2;
    block[3] = v3;
    block[4] = v4;
    block[5] = v5;
    block[6] = v6;
    block[7] = v7;
    // `wide` gathers the values, each plus INT_LIMIT: shifted once at the end, as `outside` shifts each.
    let wide = (v0 + Islow.INT_LIMIT) | (v1 + Islow.INT_LIMIT) | (v2 + Islow.INT_LIMIT) | (v3 + Islow.INT_LIMIT);
    wide |= (v4 + Islow.INT_LIMIT) | (v5 + Islow.INT_LIMIT) | (v6 + Islow.INT_LIMIT) | (v7 + Islow.INT_LIMIT);
    let c0 = 0;
    let c1 = 0;
    let c2 = 0;
    let c3 = 0;
    let c4 = 0;
    let c5 = 0;
    let c6 = 0;
    let c7 = 0;
    for (let row = 1, at = 8; row < 8; row += 1, at += 8) {
      if (((filled >> row) & 1) === 0) {
        for (let i = at; i < at + 8; i += 1) block[i] = 0;
        continue;
      }
      const from = offset + at;
      const w0 = Math.imul(coefficients[from]!, quantization[at]!);
      const w1 = Math.imul(coefficients[from + 1]!, quantization[at + 1]!);
      const w2 = Math.imul(coefficients[from + 2]!, quantization[at + 2]!);
      const w3 = Math.imul(coefficients[from + 3]!, quantization[at + 3]!);
      const w4 = Math.imul(coefficients[from + 4]!, quantization[at + 4]!);
      const w5 = Math.imul(coefficients[from + 5]!, quantization[at + 5]!);
      const w6 = Math.imul(coefficients[from + 6]!, quantization[at + 6]!);
      const w7 = Math.imul(coefficients[from + 7]!, quantization[at + 7]!);
      block[at] = w0;
      block[at + 1] = w1;
      block[at + 2] = w2;
      block[at + 3] = w3;
      block[at + 4] = w4;
      block[at + 5] = w5;
      block[at + 6] = w6;
      block[at + 7] = w7;
      c0 |= w0;
      c1 |= w1;
      c2 |= w2;
      c3 |= w3;
      c4 |= w4;
      c5 |= w5;
      c6 |= w6;
      c7 |= w7;
      wide |= (w0 + Islow.INT_LIMIT) | (w1 + Islow.INT_LIMIT) | (w2 + Islow.INT_LIMIT) | (w3 + Islow.INT_LIMIT);
      wide |= (w4 + Islow.INT_LIMIT) | (w5 + Islow.INT_LIMIT) | (w6 + Islow.INT_LIMIT) | (w7 + Islow.INT_LIMIT);
    }
    wide >>>= Islow.INT_SHIFT;
    // Bit c of `below` is set when column c holds a value under the first row.
    const below =
      (c0 === 0 ? 0 : 1) |
      (c1 === 0 ? 0 : 2) |
      (c2 === 0 ? 0 : 4) |
      (c3 === 0 ? 0 : 8) |
      (c4 === 0 ? 0 : 16) |
      (c5 === 0 ? 0 : 32) |
      (c6 === 0 ? 0 : 64) |
      (c7 === 0 ? 0 : 128);
    // Flat rows: no value outside the first column.
    const flat = below <= 1 && (v1 | v2 | v3 | v4 | v5 | v6 | v7) === 0;
    // A coefficient under the first row may still give no value (a zero quantization step).
    if (below === 0) firstRowBlock(coefficients, offset, quantization, work, out, outOffset, stride, step);
    else if (wide === 0) rows(work, 8, flat, columnsInt(block, below) !== 0, out, outOffset, stride, step);
    else {
      columnsExact(coefficients, offset, quantization, work, below);
      rows(work, 8, flat, true, out, outOffset, stride, step);
    }
  };
}
