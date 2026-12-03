/** The inverse DCT of our decoder, with libjpeg's "accurate integer" arithmetic, `jpeg_idct_islow` of jidctint.c
 *  (IJG libjpeg 6b, kept unchanged in libjpeg-turbo, whose x86 SIMD version gives the same bytes on real pictures but
 *  not on the extreme coefficients of the tests' built layouts, measured 01/12/2026,
 *  `libjpeg-reference.test.support.ts`): the Loeffler-Ligtenberg-Moschytz
 *  algorithm with 13-bit constants, columns first with 2 extra bits, then rows, then libjpeg's range-limit table
 *  (`prepare_range_limit_table`, jdmaster.c).
 *  Our sums are exact (JavaScript numbers up to 2^53) where libjpeg's are `JLONG`; they differ only on overflow, which
 *  a conforming stream does not reach.
 *  Speed: a pass whose inputs all lie within +-`IntLines.LIMIT` runs on 32-bit integers (`columnInt`, `rowInt`), where no sum can
 *  overflow, so the result is the exact one; any other pass takes the exact sums (`lineSums`). The lines whose seven
 *  inputs after the first are zero take libjpeg's shortcut, which gives what the full line gives; they are told from
 *  the shape of the block (`block-shape.ts`), which the scan notes as it writes each coefficient: reading the block
 *  again for its zero rows, and gathering its columns while dequantizing, took 4 to 7 % of a decode (measured over
 *  260 real pictures). The transform takes dequantized values, and pass 1 runs in place over them: the scan of a
 *  sequential picture dequantizes each value as it decodes it (`sequential-block.ts`) and tells in the shape whether
 *  all of them stay within the 32-bit lines, so a block is neither copied nor read before its first pass (3 % of a
 *  decode, measured over the same pictures).
 *  Tried and dropped (02/12/2026, each measured over 260 real pictures, output unchanged): shorter lines for the
 *  blocks whose values lie in their first two or four rows or columns (two general blocks in three), 9 or 4
 *  multiplications instead of 12, no gain: the time of a line is in its eight stores and range-limit reads, not in
 *  its arithmetic; a row stored as two 32-bit words instead of eight bytes, 1 %, not worth a second byte order; the
 *  dequantized block kept apart from the output of pass 1, so that only the rows written are zeroed, under 1 %; a
 *  flat block and a flat row written as 32-bit words (the sample times 0x01010101, the same word in either byte
 *  order) where their samples follow one another from a word boundary, bytes otherwise: 1 to 3 % slower over the
 *  set in three runs, never faster. One block in thirteen is a flat one with samples side by side (7.8 % of 4.7
 *  million blocks, counted); six times as many flat blocks (48.9 %) are written a step apart, among the interleaved
 *  samples of the output, where no word holds them; and every block paid for the view and its tests; each block
 *  cleared by the transform once written (one value for a flat block), in place of the band cleared whole after
 *  each unit: 1.6 to 3 % slower over the set, at the picture's size and at half of it.
 *  NOT here: where the samples go (`component-lines.ts`). */

import { SHAPE_UNKNOWN, ShapeBit } from "./block-shape";

/** The transform of one block: the dequantized values `values[offset .. offset + 63]` (natural order), written as 64
 *  samples into `out`: the sample of row r, column c at `outOffset + r * stride + c` (by default the 64 in a row from
 *  0). The values are left changed: pass 1 runs in place. `shape`, when given, is the shape of the block
 *  (`block-shape.ts`): the rows it does not mark are not read. `step`, when given, is the distance between two
 *  samples of a row (the sample of row r, column c is then at `outOffset + r * stride + c * step`): the samples of
 *  one component among the interleaved ones of a picture. */
export type InverseDct = (
  values: Int32Array,
  offset: number,
  out: Uint8Array,
  outOffset?: number,
  stride?: number,
  shape?: number,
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

/** The bound of the 32-bit lines, open to the scan that tells whether the values of a block stay within it
 *  (`ShapeBit.RANGE_TOLD`). */
export const enum IntLines {
  /** With every input within +-2^13, the largest sum of a line is below 178219 * 2^13 (the absolute sum of the
   *  constants along its longest path), under 2^31 with the rounding added. */
  LIMIT = 1 << 13,
  /** A value plus `LIMIT`, shifted right by this, is zero when the value is within +-`LIMIT`. */
  SHIFT = 14,
}

/** libjpeg's post-IDCT range limit, indexed by `value & 1023` where `value` is the sample less 128: 0..127 give
 *  128..255, 128..511 give 255, 512..895 give 0, 896..1023 give 0..127. */
export const RANGE_LIMIT = Uint8Array.from({ length: 1024 }, (_, t) => {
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

/** Zero when `value` is within [-`IntLines.LIMIT`, `IntLines.LIMIT`), for any `value` within +-2^31. */
function outside(value: number): number {
  return (value + IntLines.LIMIT) >>> IntLines.SHIFT;
}

/** One column of pass 1 by 32-bit integer arithmetic, for inputs within +-`IntLines.LIMIT`: column `base` of the block
 *  `p`, transformed in place and descaled. Returns the values written, each plus `IntLines.LIMIT`, ORed together: its bits
 *  from `IntLines.SHIFT` up are clear when all of them are within +-`IntLines.LIMIT`.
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
    (s0 + IntLines.LIMIT) |
    (s1 + IntLines.LIMIT) |
    (s2 + IntLines.LIMIT) |
    (s3 + IntLines.LIMIT) |
    (s4 + IntLines.LIMIT) |
    (s5 + IntLines.LIMIT) |
    (s6 + IntLines.LIMIT) |
    (s7 + IntLines.LIMIT)
  );
}

/** One row of pass 2 by 32-bit integer arithmetic, for inputs within +-`IntLines.LIMIT`: the eight values of `p` from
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

/** The work arrays of the exact sums. */
interface Work {
  readonly inputs: Float64Array;
  readonly sums: Float64Array;
}

/** Pass 1 (columns) by 32-bit arithmetic, in place over the block of values at `offset`; bit c of `below` is clear
 *  when column c holds no value under the first row. Returns zero when every value written is within
 *  +-`IntLines.LIMIT`. */
function columnsInt(block: Int32Array, offset: number, below: number): number {
  let wide = 0;
  for (let column = 0, top = offset; column < 8; column += 1, top += 1) {
    if (((below >> column) & 1) === 0) {
      const dc = block[top]! << Islow.PASS1_BITS;
      for (let at = top; at < top + 64; at += 8) block[at] = dc;
      wide |= dc + IntLines.LIMIT;
    } else wide |= columnInt(block, top);
  }
  return wide >>> IntLines.SHIFT;
}

/** Pass 1 (columns) by exact sums, in place over the block of values at `offset`; `below` as for `columnsInt`. */
function columnsExact(block: Int32Array, offset: number, { inputs, sums }: Work, below: number): void {
  for (let column = 0, top = offset; column < 8; column += 1, top += 1) {
    for (let row = 0, at = top; row < 8; row += 1, at += 8) inputs[row] = block[at]!;
    if (((below >> column) & 1) === 0) {
      const dc = inputs[0]! * Islow.PASS1_GAIN;
      for (let at = top; at < top + 64; at += 8) block[at] = dc;
      continue;
    }
    lineSums(inputs, sums);
    for (let row = 0, at = top; row < 8; row += 1, at += 8)
      block[at] = Math.floor((sums[row]! + Islow.PASS1_ROUND) * 2 ** -Islow.PASS1_SHIFT);
  }
}

/** Pass 2 (rows), from the block at `offset` into the samples: the first `count` rows are computed (8, or 1 when the eight are the
 *  same: it is then copied), as flat rows when `flat` (the seven values after the first of every row are zero), else
 *  by exact sums when `exact`, else by 32-bit arithmetic. */
function rows(
  block: Int32Array,
  offset: number,
  { inputs, sums }: Work,
  count: number,
  flat: boolean,
  exact: boolean,
  out: Uint8Array,
  outOffset: number,
  stride: number,
  step: number,
): void {
  const end = 8 * step;
  for (let row = 0, base = offset, to = outOffset; row < count; row += 1, base += 8, to += stride) {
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
  block: Int32Array,
  offset: number,
  work: Work,
  out: Uint8Array,
  outOffset: number,
  stride: number,
  step: number,
): void {
  const first = block[offset]!;
  let wide = 0;
  let afterFirst = 0;
  for (let at = offset; at < offset + 8; at += 1) {
    const scaled = block[at]! << Islow.PASS1_BITS;
    block[at] = scaled;
    wide |= outside(scaled);
    if (at > offset) afterFirst |= scaled;
  }
  if (afterFirst !== 0) {
    rows(block, offset, work, 1, false, wide !== 0, out, outOffset, stride, step);
    return;
  }
  // Nothing but the first value: one sample for the whole block.
  firstValueBlock(first, out, outOffset, stride, step);
}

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

/** Whether a value of the block at `offset` lies outside +-`IntLines.LIMIT`, read from the first row and the rows
 *  `shape` marks: zero when none does. The values are gathered, each plus the limit, and shifted once at the end, as
 *  `outside` shifts each. */
function wideOf(values: Int32Array, offset: number, shape: number): number {
  let wide = 0;
  for (let row = 0, at = offset; row < 8; row += 1, at += 8) {
    if (row > 0 && ((shape >> row) & 1) === 0) continue;
    const w0 = values[at]!;
    const w1 = values[at + 1]!;
    const w2 = values[at + 2]!;
    const w3 = values[at + 3]!;
    const w4 = values[at + 4]!;
    const w5 = values[at + 5]!;
    const w6 = values[at + 6]!;
    const w7 = values[at + 7]!;
    wide |= (w0 + IntLines.LIMIT) | (w1 + IntLines.LIMIT) | (w2 + IntLines.LIMIT) | (w3 + IntLines.LIMIT);
    wide |= (w4 + IntLines.LIMIT) | (w5 + IntLines.LIMIT) | (w6 + IntLines.LIMIT) | (w7 + IntLines.LIMIT);
  }
  return wide >>> IntLines.SHIFT;
}

/** A transform with its own work arrays (one per decode). */
export function createIslowInverseDct(): InverseDct {
  const work: Work = { inputs: new Float64Array(8), sums: new Float64Array(8) };
  return (values, offset, out, outOffset = 0, stride = 8, shape = SHAPE_UNKNOWN, step = 1) => {
    // Many blocks of a real picture hold their first coefficient only, or nothing under their first row: told
    // first, from the shape.
    if ((shape & ShapeBit.MARKS) === 0) {
      firstValueBlock(values[offset]!, out, outOffset, stride, step);
      return;
    }
    if ((shape & ShapeBit.ROWS_UNDER_FIRST) === 0) {
      firstRowBlock(values, offset, work, out, outOffset, stride, step);
      return;
    }
    // Whether a value lies outside the 32-bit lines: as the scan told it, or read from the values.
    const wide = (shape & ShapeBit.RANGE_TOLD) === 0 ? wideOf(values, offset, shape) : shape & ShapeBit.WIDE;
    // Bit c of `below` is set when column c may hold a value under the first row.
    const below = (shape >> 8) & 0xff;
    // Flat rows: no value outside the first column.
    const flat = below <= 1 && (shape & 1) === 0;
    if (wide === 0) {
      rows(values, offset, work, 8, flat, columnsInt(values, offset, below) !== 0, out, outOffset, stride, step);
      return;
    }
    columnsExact(values, offset, work, below);
    rows(values, offset, work, 8, flat, true, out, outOffset, stride, step);
  };
}
