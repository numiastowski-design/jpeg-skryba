/** The inverse DCT of a block at a reduced size, as libjpeg computes it when it scales a picture while decoding
 *  (jidctred.c: `jpeg_idct_4x4`, `jpeg_idct_2x2`, `jpeg_idct_1x1`): 4 x 4, 2 x 2 or one sample straight from the 64
 *  coefficients, in place of the 64 samples then a reduction. The same 13-bit constants and two passes as the full
 *  transform (`inverse-dct-islow.ts`), columns first with 2 extra bits, then rows, then libjpeg's range limit.
 *  Like the full transform, a block whose values all lie within +-`IntLines.LIMIT` runs on 32-bit integers, where no
 *  sum can overflow (the largest, a row of the 4 x 4 transform over values within +-2^14, stays under 2^14 * 75347);
 *  any other block takes exact sums (`exactBlock`), which differ from libjpeg's only where its own 32-bit sums
 *  overflow. The rows of a block that its shape does not mark are not read (`block-shape.ts`): they may hold the
 *  values of another block.
 *  NOT here: which component is decoded at which size (`scaled-picture.ts`), where the samples go
 *  (`component-lines.ts`, `picture-output.ts`). */

import { SHAPE_UNKNOWN, ShapeBit } from "./block-shape";
import { IntLines, RANGE_LIMIT, type InverseDct } from "./inverse-dct-islow";

/** The numbers of jidctred.c, as a constant enumeration: each use is the number itself. */
const enum Reduced {
  FIX_0_211164243 = 1730,
  FIX_0_509795579 = 4176,
  FIX_0_601344887 = 4926,
  FIX_0_720959822 = 5906,
  FIX_0_765366865 = 6270,
  FIX_0_850430095 = 6967,
  FIX_0_899976223 = 7373,
  FIX_1_061594337 = 8697,
  FIX_1_272758580 = 10426,
  FIX_1_451774981 = 11893,
  FIX_1_847759065 = 15137,
  FIX_2_172734803 = 17799,
  FIX_2_562915447 = 20995,
  FIX_3_624509785 = 29692,
  /** The first value of a line, scaled as the constants are: `CONST_BITS + 1` bits for 4 x 4, `+ 2` for 2 x 2. */
  FIRST_4 = 1 << 14,
  FIRST_2 = 1 << 15,
  /** `DESCALE` of pass 1 (`CONST_BITS - PASS1_BITS + 1`, `+ 2`) and of pass 2 (`CONST_BITS + PASS1_BITS + 3 + 1`,
   *  `+ 2`): the shift, and half of its divisor. */
  COLUMN_SHIFT_4 = 12,
  COLUMN_ROUND_4 = 1 << 11,
  ROW_SHIFT_4 = 19,
  ROW_ROUND_4 = 1 << 18,
  COLUMN_SHIFT_2 = 13,
  COLUMN_ROUND_2 = 1 << 12,
  ROW_SHIFT_2 = 20,
  ROW_ROUND_2 = 1 << 19,
  /** The bound of the values a 32-bit pass 2 takes, and the shift that tells a value outside it. */
  ROW_LIMIT = 1 << 14,
  ROW_LIMIT_SHIFT = 15,
}

/** Per output line of a pass, the factor of each of the eight inputs of the line: the sums of jidctred.c written as
 *  one product per input. Read by the exact sums only. */
const FACTORS_4: readonly (readonly number[])[] = [
  [16384, 20995, 15137, 7373, 0, -4926, -6270, -4176],
  [16384, 8697, -15137, -17799, 0, 11893, 6270, -1730],
  [16384, -8697, -15137, 17799, 0, -11893, 6270, 1730],
  [16384, -20995, 15137, -7373, 0, 4926, -6270, 4176],
];
const FACTORS_2: readonly (readonly number[])[] = [
  [32768, 29692, 0, -10426, 0, 6967, 0, -5906],
  [32768, -29692, 0, 10426, 0, -6967, 0, 5906],
];

/** The block transformed with sums no size of value can overflow: every product and sum is an exact integer in a
 *  double (a value holds at most 32 bits, a factor 16). `firstRowOnly`: the rows under the first count as zeros. */
function exactBlock(
  size: 2 | 4,
  values: Int32Array,
  offset: number,
  firstRowOnly: boolean,
  work: Float64Array,
  out: Uint8Array,
  outOffset: number,
  stride: number,
  step: number,
): void {
  const factors = size === 4 ? FACTORS_4 : FACTORS_2;
  const columnDivisor = size === 4 ? 2 ** Reduced.COLUMN_SHIFT_4 : 2 ** Reduced.COLUMN_SHIFT_2;
  const rowDivisor = size === 4 ? 2 ** Reduced.ROW_SHIFT_4 : 2 ** Reduced.ROW_SHIFT_2;
  const inputs = firstRowOnly ? 1 : 8;
  for (let column = 0; column < 8; column += 1) {
    for (let line = 0; line < size; line += 1) {
      let sum = 0;
      for (let k = 0; k < inputs; k += 1) sum += factors[line]![k]! * values[offset + 8 * k + column]!;
      work[8 * line + column] = Math.floor((sum + columnDivisor / 2) / columnDivisor);
    }
  }
  for (let row = 0; row < size; row += 1) {
    for (let line = 0; line < size; line += 1) {
      let sum = 0;
      for (let k = 0; k < 8; k += 1) sum += factors[line]![k]! * work[8 * row + k]!;
      // The ten low bits are read: the same whatever the size of the sum.
      const sample = Math.floor((sum + rowDivisor / 2) / rowDivisor) & 1023;
      out[outOffset + row * stride + line * step] = RANGE_LIMIT[sample]!;
    }
  }
}

/** Pass 1 of the 4 x 4 transform on 32-bit integers: the columns of the block at `offset` (the fifth is not read by
 *  pass 2) into `work`, four values each. Returns zero when every value written lies within +-`ROW_LIMIT`. */
function columns4(v: Int32Array, offset: number, work: Int32Array): number {
  let wide = 0;
  for (let c = 0, o = offset; c < 8; c += 1, o += 1) {
    if (c === 4) continue;
    const first = v[o]! * Reduced.FIRST_4;
    const even = v[o + 16]! * Reduced.FIX_1_847759065 - v[o + 48]! * Reduced.FIX_0_765366865;
    const z1 = v[o + 56]!;
    const z2 = v[o + 40]!;
    const z3 = v[o + 24]!;
    const z4 = v[o + 8]!;
    const odd0 =
      z2 * Reduced.FIX_1_451774981 +
      z4 * Reduced.FIX_1_061594337 -
      z1 * Reduced.FIX_0_211164243 -
      z3 * Reduced.FIX_2_172734803;
    const odd2 =
      z3 * Reduced.FIX_0_899976223 +
      z4 * Reduced.FIX_2_562915447 -
      z1 * Reduced.FIX_0_509795579 -
      z2 * Reduced.FIX_0_601344887;
    const w0 = (first + even + odd2 + Reduced.COLUMN_ROUND_4) >> Reduced.COLUMN_SHIFT_4;
    const w1 = (first - even + odd0 + Reduced.COLUMN_ROUND_4) >> Reduced.COLUMN_SHIFT_4;
    const w2 = (first - even - odd0 + Reduced.COLUMN_ROUND_4) >> Reduced.COLUMN_SHIFT_4;
    const w3 = (first + even - odd2 + Reduced.COLUMN_ROUND_4) >> Reduced.COLUMN_SHIFT_4;
    work[c] = w0;
    work[8 + c] = w1;
    work[16 + c] = w2;
    work[24 + c] = w3;
    wide |= (w0 + Reduced.ROW_LIMIT) | (w1 + Reduced.ROW_LIMIT) | (w2 + Reduced.ROW_LIMIT) | (w3 + Reduced.ROW_LIMIT);
  }
  return wide >>> Reduced.ROW_LIMIT_SHIFT;
}

/** Pass 2 of the 4 x 4 transform on 32-bit integers: the four rows of `work` into samples. */
function rows4(work: Int32Array, out: Uint8Array, outOffset: number, stride: number, step: number): void {
  for (let row = 0, o = 0, to = outOffset; row < 4; row += 1, o += 8, to += stride) {
    const first = work[o]! * Reduced.FIRST_4;
    const even = work[o + 2]! * Reduced.FIX_1_847759065 - work[o + 6]! * Reduced.FIX_0_765366865;
    const z1 = work[o + 7]!;
    const z2 = work[o + 5]!;
    const z3 = work[o + 3]!;
    const z4 = work[o + 1]!;
    const odd0 =
      z2 * Reduced.FIX_1_451774981 +
      z4 * Reduced.FIX_1_061594337 -
      z1 * Reduced.FIX_0_211164243 -
      z3 * Reduced.FIX_2_172734803;
    const odd2 =
      z3 * Reduced.FIX_0_899976223 +
      z4 * Reduced.FIX_2_562915447 -
      z1 * Reduced.FIX_0_509795579 -
      z2 * Reduced.FIX_0_601344887;
    out[to] = RANGE_LIMIT[((first + even + odd2 + Reduced.ROW_ROUND_4) >> Reduced.ROW_SHIFT_4) & 1023]!;
    out[to + step] = RANGE_LIMIT[((first - even + odd0 + Reduced.ROW_ROUND_4) >> Reduced.ROW_SHIFT_4) & 1023]!;
    out[to + 2 * step] = RANGE_LIMIT[((first - even - odd0 + Reduced.ROW_ROUND_4) >> Reduced.ROW_SHIFT_4) & 1023]!;
    out[to + 3 * step] = RANGE_LIMIT[((first + even - odd2 + Reduced.ROW_ROUND_4) >> Reduced.ROW_SHIFT_4) & 1023]!;
  }
}

/** Pass 1 of the 2 x 2 transform on 32-bit integers: the first column and the odd ones (the only ones pass 2
 *  reads), two values each. Returns zero when every value written lies within +-`ROW_LIMIT`. */
function columns2(v: Int32Array, offset: number, work: Int32Array): number {
  let wide = 0;
  for (let c = 0, o = offset; c < 8; c += c === 0 ? 1 : 2, o = offset + c) {
    const first = v[o]! * Reduced.FIRST_2;
    const odd =
      v[o + 40]! * Reduced.FIX_0_850430095 +
      v[o + 8]! * Reduced.FIX_3_624509785 -
      v[o + 56]! * Reduced.FIX_0_720959822 -
      v[o + 24]! * Reduced.FIX_1_272758580;
    const w0 = (first + odd + Reduced.COLUMN_ROUND_2) >> Reduced.COLUMN_SHIFT_2;
    const w1 = (first - odd + Reduced.COLUMN_ROUND_2) >> Reduced.COLUMN_SHIFT_2;
    work[c] = w0;
    work[8 + c] = w1;
    wide |= (w0 + Reduced.ROW_LIMIT) | (w1 + Reduced.ROW_LIMIT);
  }
  return wide >>> Reduced.ROW_LIMIT_SHIFT;
}

/** Pass 2 of the 2 x 2 transform on 32-bit integers: the two rows of `work` into samples. */
function rows2(work: Int32Array, out: Uint8Array, outOffset: number, stride: number, step: number): void {
  for (let row = 0, o = 0, to = outOffset; row < 2; row += 1, o += 8, to += stride) {
    const first = work[o]! * Reduced.FIRST_2;
    const odd =
      work[o + 5]! * Reduced.FIX_0_850430095 +
      work[o + 1]! * Reduced.FIX_3_624509785 -
      work[o + 7]! * Reduced.FIX_0_720959822 -
      work[o + 3]! * Reduced.FIX_1_272758580;
    out[to] = RANGE_LIMIT[((first + odd + Reduced.ROW_ROUND_2) >> Reduced.ROW_SHIFT_2) & 1023]!;
    out[to + step] = RANGE_LIMIT[((first - odd + Reduced.ROW_ROUND_2) >> Reduced.ROW_SHIFT_2) & 1023]!;
  }
}

/** Pass 1 of a block whose columns each hold their first value only: that value four times over (`PASS1_BITS`), on
 *  every row of `work`. Returns zero when every value written lies within +-`ROW_LIMIT`. */
function firstRow(values: Int32Array, offset: number, work: Int32Array): number {
  let wide = 0;
  for (let c = 0; c < 8; c += 1) {
    const value = values[offset + c]! << 2;
    work[c] = work[8 + c] = work[16 + c] = work[24 + c] = value;
    wide |= value + Reduced.ROW_LIMIT;
  }
  return wide >>> Reduced.ROW_LIMIT_SHIFT;
}

/** Whether a value of the block at `offset` lies outside +-`IntLines.LIMIT`: zero when none does. The first row
 *  alone is read when `firstRowOnly`. */
function wideOf(values: Int32Array, offset: number, firstRowOnly: boolean): number {
  let wide = 0;
  for (let i = offset, end = offset + (firstRowOnly ? 8 : 64); i < end; i += 1) wide |= values[i]! + IntLines.LIMIT;
  return wide >>> IntLines.SHIFT;
}

/** The sample of a block that holds its first value only: an eighth of it, rounded (`jpeg_idct_1x1`; the two passes
 *  of the larger transforms give the same). The division is exact whatever the value. */
function flatSample(first: number): number {
  return RANGE_LIMIT[Math.floor((first + 4) / 8) & 1023]!;
}

/** A transform to `size` x `size` samples, with its own work arrays (one per decode). Same contract as the full
 *  transform's (`InverseDct`), its default `stride` being `size`; the values are left as they are. */
export function createReducedInverseDct(size: 1 | 2 | 4): InverseDct {
  const work = new Int32Array(32);
  const exact = new Float64Array(32);
  const columns = size === 4 ? columns4 : columns2;
  const rows = size === 4 ? rows4 : rows2;
  return (values, offset, out, outOffset = 0, stride = size, shape = SHAPE_UNKNOWN, step = 1) => {
    if (size === 1) {
      out[outOffset] = flatSample(values[offset]!);
      return;
    }
    if ((shape & ShapeBit.MARKS) === 0) {
      const sample = flatSample(values[offset]!);
      for (let row = 0, to = outOffset; row < size; row += 1, to += stride)
        for (let column = 0; column < size; column += 1) out[to + column * step] = sample;
      return;
    }
    const firstRowOnly = (shape & ShapeBit.ROWS_UNDER_FIRST) === 0;
    const told = !firstRowOnly && (shape & ShapeBit.RANGE_TOLD) !== 0;
    const wide = told ? shape & ShapeBit.WIDE : wideOf(values, offset, firstRowOnly);
    if (wide === 0 && (firstRowOnly ? firstRow(values, offset, work) : columns(values, offset, work)) === 0) {
      rows(work, out, outOffset, stride, step);
      return;
    }
    exactBlock(size, values, offset, firstRowOnly, exact, out, outOffset, stride, step);
  };
}
