/** The shape of a block of coefficients: which of its rows and columns hold a value, so the transform
 *  (`inverse-dct-islow.ts`) takes its shortcuts without reading the 64 coefficients again.
 *  A shape is 16 bits of marks. Bit r (0..7): row r may hold a non-zero coefficient other than the block's first.
 *  Bit 8 + c: column c may hold a non-zero coefficient under the first row. A set bit over zeros costs time, never a
 *  sample: the shortcuts give what the full lines give. A clear bit over a value is an error.
 *  Above the marks, two bits a scan that dequantizes its values adds (`ShapeBit`): it saw each value, so it tells
 *  whether all of them stay within the bound of the transform's 32-bit lines, and the transform reads none to know.
 *  Decides: the format, the shape of each zigzag index, and the shape read back from the coefficients.
 *  NOT here: who notes the shapes (`sequential-block.ts`), what they shorten (`inverse-dct-islow.ts`). */

import { ZIGZAG_TO_NATURAL } from "./zigzag";

/** The shape of a block nothing is known of: every row and column may hold a value. */
export const SHAPE_UNKNOWN = 0xffff;

/** The parts of a shape, as a constant enumeration: each use is the number itself. */
export const enum ShapeBit {
  /** The marks of the rows and columns. */
  MARKS = 0xffff,
  /** The marks of the rows under the first. */
  ROWS_UNDER_FIRST = 0xfe,
  /** The scan checked every value of the block against the bound of the transform's 32-bit lines. */
  RANGE_TOLD = 1 << 16,
  /** With `RANGE_TOLD`: a value lies outside that bound. */
  WIDE = 1 << 17,
}

/** Indexed by a zigzag index k: the natural position of coefficient k (6 low bits), and above them the shape of a
 *  block holding that coefficient alone. One read gives a scan both where a coefficient goes and what it marks. */
export const ZIGZAG_PLACE_AND_SHAPE: Readonly<Int32Array> = Int32Array.from(ZIGZAG_TO_NATURAL, (natural, k) => {
  if (k === 0) return 0;
  const row = natural >> 3;
  const shape = (1 << row) | (row > 0 ? 256 << (natural & 7) : 0);
  return (shape << 6) | natural;
});

/** Indexed by a zigzag index k: the lowest row of the block that holds one of the coefficients 0..k. */
export const LAST_ROW = Uint8Array.from({ length: 64 }, (_, k) => {
  let row = 0;
  for (let i = 0; i <= k; i += 1) row = Math.max(row, ZIGZAG_TO_NATURAL[i]! >> 3);
  return row;
});

/** The shape of the block at `offset` of `coefficients` (natural order), read from its values; `last` bounds the
 *  zigzag index of its last non-zero coefficient: nothing past it is read. The values of each column are gathered
 *  without a test per value: one test per row, eight at the end. The plain reading, which the tests hold the
 *  others to: a progressive picture reads its shapes while it dequantizes (`progressive-picture.ts`). */
export function blockShape(coefficients: Int16Array, offset: number, last: number): number {
  if (last === 0) return 0;
  const c = coefficients;
  let shape = (c[offset + 1]! | c[offset + 2]! | c[offset + 3]! | c[offset + 4]!) === 0 ? 0 : 1;
  if ((c[offset + 5]! | c[offset + 6]! | c[offset + 7]!) !== 0) shape = 1;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let c4 = 0;
  let c5 = 0;
  let c6 = 0;
  let c7 = 0;
  for (let row = LAST_ROW[last]!, at = offset + 8 * row; row > 0; row -= 1, at -= 8) {
    const w0 = c[at]!;
    const w1 = c[at + 1]!;
    const w2 = c[at + 2]!;
    const w3 = c[at + 3]!;
    const w4 = c[at + 4]!;
    const w5 = c[at + 5]!;
    const w6 = c[at + 6]!;
    const w7 = c[at + 7]!;
    if ((w0 | w1 | w2 | w3 | w4 | w5 | w6 | w7) === 0) continue;
    shape |= 1 << row;
    c0 |= w0;
    c1 |= w1;
    c2 |= w2;
    c3 |= w3;
    c4 |= w4;
    c5 |= w5;
    c6 |= w6;
    c7 |= w7;
  }
  if (shape <= 1) return shape;
  const low = (c0 === 0 ? 0 : 0x100) | (c1 === 0 ? 0 : 0x200) | (c2 === 0 ? 0 : 0x400) | (c3 === 0 ? 0 : 0x800);
  const high = (c4 === 0 ? 0 : 0x1000) | (c5 === 0 ? 0 : 0x2000) | (c6 === 0 ? 0 : 0x4000) | (c7 === 0 ? 0 : 0x8000);
  return shape | low | high;
}
