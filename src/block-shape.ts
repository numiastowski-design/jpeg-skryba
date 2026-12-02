/** The shape of a block of coefficients: which of its rows and columns hold a value, so the transform
 *  (`inverse-dct-islow.ts`) takes its shortcuts without reading the 64 coefficients again.
 *  A shape is 16 bits. Bit r (0..7): row r may hold a non-zero coefficient other than the block's first. Bit 8 + c:
 *  column c may hold a non-zero coefficient under the first row. A set bit over zeros costs time, never a sample: the
 *  shortcuts give what the full lines give. A clear bit over a value is an error.
 *  Decides: the format, the shape of each zigzag index, and the shape read back from the coefficients.
 *  NOT here: who notes the shapes (`sequential-block.ts`), what they shorten (`inverse-dct-islow.ts`). */

import { ZIGZAG_TO_NATURAL } from "./zigzag";

/** The shape of a block nothing is known of: every row and column may hold a value. */
export const SHAPE_UNKNOWN = 0xffff;

/** Indexed by a zigzag index k: the natural position of coefficient k (6 low bits), and above them the shape of a
 *  block holding that coefficient alone. One read gives a scan both where a coefficient goes and what it marks. */
export const ZIGZAG_PLACE_AND_SHAPE: Readonly<Int32Array> = Int32Array.from(ZIGZAG_TO_NATURAL, (natural, k) => {
  if (k === 0) return 0;
  const row = natural >> 3;
  const shape = (1 << row) | (row > 0 ? 256 << (natural & 7) : 0);
  return (shape << 6) | natural;
});

/** Indexed by a zigzag index k: the lowest row of the block that holds one of the coefficients 0..k. */
const LAST_ROW = Uint8Array.from({ length: 64 }, (_, k) => {
  let row = 0;
  for (let i = 0; i <= k; i += 1) row = Math.max(row, ZIGZAG_TO_NATURAL[i]! >> 3);
  return row;
});

/** The shape of the block at `offset` of `coefficients` (natural order), read from its values; `last` bounds the
 *  zigzag index of its last non-zero coefficient: nothing past it is read. */
export function blockShape(coefficients: Int16Array, offset: number, last: number): number {
  if (last === 0) return 0;
  const c = coefficients;
  let shape = (c[offset + 1]! | c[offset + 2]! | c[offset + 3]! | c[offset + 4]!) === 0 ? 0 : 1;
  if ((c[offset + 5]! | c[offset + 6]! | c[offset + 7]!) !== 0) shape = 1;
  for (let row = LAST_ROW[last]!, at = offset + 8 * row; row > 0; row -= 1, at -= 8) {
    let columns = 0;
    for (let column = 0; column < 8; column += 1) if (c[at + column] !== 0) columns |= 256 << column;
    if (columns !== 0) shape |= columns | (1 << row);
  }
  return shape;
}
