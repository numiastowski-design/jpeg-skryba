/** libjpeg's smoothing of a progressive picture whose scans stopped early (jdcoefct.c, `smoothing_ok` and
 *  `decompress_smooth_data`, as libjpeg-turbo extends it to a window of 5 x 5 blocks): a block whose first AC
 *  coefficients are still unknown, or known to fewer bits than they will have, gets them estimated from the DC
 *  values of the blocks around it, so that a picture read from its DC scan alone is not a mosaic of flat blocks.
 *  Which coefficients are exact is told scan by scan (`ScanPrecision`, libjpeg's `coef_bits`): for each of the first
 *  ten coefficients in coded order, -1 while no scan has carried it, else the bit position `Al` of the last scan that
 *  did, 0 when it is exact.
 *  Only the tolerant reading smooths (`decode.ts`): it gives the picture libjpeg gives of a truncated stream.
 *  Decides: when a picture is smoothed, the estimate of each coefficient, and its bound.
 *  NOT here: which blocks surround a block (`progressive-picture.ts`), the scans (`lenient-scan.ts`). */

/** The first coefficients in coded order that libjpeg estimates: its `SAVED_COEFS`. */
export const SMOOTHED_COEFFICIENTS = 10;

/** One estimate: the natural position of the coefficient, and the weight of each DC value of the 5 x 5 window, row
 *  by row from the block two rows up and two columns left; when every AC coefficient of the block is unknown
 *  (`wide`), and otherwise (`narrow`; none: the coefficient is then left as it is). */
interface Estimate {
  readonly position: number;
  readonly wide: readonly number[];
  readonly narrow?: readonly number[];
}

/** The sums of `decompress_smooth_data`, in the order of the coefficients (index 1 to 9 of the coded order). */
const ESTIMATES: readonly Estimate[] = [
  {
    position: 1,
    wide: [-1, -1, 0, 1, 1, -3, 13, 0, -13, 3, -3, 38, 0, -38, 3, -3, 13, 0, -13, 3, -1, -1, 0, 1, 1],
    narrow: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -7, 50, 0, -50, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    position: 8,
    wide: [-1, -3, -3, -3, -1, -1, 13, 38, 13, -1, 0, 0, 0, 0, 0, 1, -13, -38, -13, 1, 1, 3, 3, 3, 1],
    narrow: [0, 0, -7, 0, 0, 0, 0, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, -50, 0, 0, 0, 0, 7, 0, 0],
  },
  {
    position: 16,
    wide: [0, 0, 1, 0, 0, 0, 2, 7, 2, 0, 0, -5, -14, -5, 0, 0, 2, 7, 2, 0, 0, 0, 1, 0, 0],
    narrow: [0, 0, -1, 0, 0, 0, 0, 13, 0, 0, 0, 0, -24, 0, 0, 0, 0, 13, 0, 0, 0, 0, -1, 0, 0],
  },
  {
    position: 9,
    wide: [-1, 0, 0, 0, 1, 0, 9, 0, -9, 0, 0, 0, 0, 0, 0, 0, -9, 0, 9, 0, 1, 0, 0, 0, -1],
    narrow: [0, -1, 0, 1, 0, -1, 10, 0, -10, 1, 0, 0, 0, 0, 0, 1, -10, 0, 10, -1, 0, 1, 0, -1, 0],
  },
  {
    position: 2,
    wide: [0, 0, 0, 0, 0, 0, 2, -5, 2, 0, 1, 7, -14, 7, 1, 0, 2, -5, 2, 0, 0, 0, 0, 0, 0],
    narrow: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 13, -24, 13, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { position: 3, wide: [0, 0, 0, 0, 0, 0, 1, 0, -1, 0, 0, 2, 0, -2, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0] },
  { position: 10, wide: [0, 0, 0, 0, 0, 0, 1, -3, 1, 0, 0, 0, 0, 0, 0, 0, -1, 3, -1, 0, 0, 0, 0, 0, 0] },
  { position: 17, wide: [0, 0, 0, 0, 0, 0, 1, 0, -1, 0, 0, -3, 0, 3, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0] },
  { position: 24, wide: [0, 0, 0, 0, 0, 0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, -1, -2, -1, 0, 0, 0, 0, 0, 0] },
];

/** The weights of the block's own first coefficient, replaced too when every AC coefficient is unknown. */
const FIRST_VALUE = [-2, -6, -8, -6, -2, -6, 6, 42, 6, -6, -8, 42, 152, 42, -8, -6, 6, 42, 6, -6, -2, -6, -8, -6, -2];

/** What the scans read so far give of the first coefficients of one component. */
export interface ScanPrecision {
  /** Per coefficient in coded order: -1 unknown, else the `Al` of the last scan that carried it. */
  readonly bits: Int32Array;
  /** The same before the last scan that carried the component: for the rows that scan did not reach. */
  readonly previous: Int32Array;
}

/** Whether libjpeg smooths a picture (`smoothing_ok`): the first value of every component is known, none of the
 *  steps it divides by is zero, and one of the nine coefficients after the first is not exact in some component.
 *  `steps` holds, per component, its quantization steps in natural order. */
export function smoothingApplies(precisions: readonly ScanPrecision[], steps: readonly Int32Array[]): boolean {
  let useful = false;
  for (const [index, precision] of precisions.entries()) {
    const table = steps[index]!;
    if (table[0] === 0 || ESTIMATES.some(({ position }) => table[position] === 0)) return false;
    if (precision.bits[0]! < 0) return false;
    for (let k = 1; k < SMOOTHED_COEFFICIENTS; k += 1) if (precision.bits[k] !== 0) useful = true;
  }
  return useful;
}

/** `sum` over 256 times `step`, rounded half away from zero as libjpeg rounds it, and kept under 2^`al` in magnitude
 *  when `al` is above zero: an estimate never says more than the bits still unknown could hold. */
function estimate(sum: number, step: number, al: number): number {
  let magnitude = Math.trunc((step * 128 + Math.abs(sum)) / (step * 256));
  if (al > 0 && magnitude >= 1 << al) magnitude = (1 << al) - 1;
  return sum >= 0 ? magnitude : -magnitude;
}

/** Estimates, in `block` (64 coefficients as coded, natural order, a copy: it is changed), those of its first
 *  coefficients that `bits` says are not exact and that are zero, from `window`, the first values of the 5 x 5
 *  blocks around it row by row. `steps`: the component's quantization steps, natural order. */
export function smoothBlock(block: Int16Array, window: Int32Array, bits: Int32Array, steps: Int32Array): void {
  const first = steps[0]!;
  let allUnknown = true;
  for (let k = 1; k < SMOOTHED_COEFFICIENTS; k += 1) if (bits[k] !== -1) allUnknown = false;
  for (const [index, { position, wide, narrow }] of ESTIMATES.entries()) {
    const weights = allUnknown ? wide : narrow;
    const al = bits[index + 1]!;
    if (weights === undefined || al === 0 || block[position] !== 0) continue;
    let sum = 0;
    for (let i = 0; i < 25; i += 1) sum += weights[i]! * window[i]!;
    block[position] = estimate(first * sum, steps[position]!, al);
  }
  if (!allUnknown) return;
  let sum = 0;
  for (let i = 0; i < 25; i += 1) sum += FIRST_VALUE[i]! * window[i]!;
  block[0] = estimate(first * sum, first, 0);
}
