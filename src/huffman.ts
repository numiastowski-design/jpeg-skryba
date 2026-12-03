/** The Huffman decoding tables of a JPEG (T.81 Annex C, and F.2.2.3 DECODE with MAXCODE, VALPTR, MINCODE).
 *  Decides: the canonical codes a DHT table defines, and the refusal of a table whose codes fill the whole code space.
 *  T.81 C forbids the all-ones codes, so a conforming table never fills it; jpeg-js throws on such a table
 *  ("Could not recreate Huffman Table": its tree builder runs out of nodes exactly when the code space is full), and so
 *  do we, for the same verdict.
 *  NOT here: reading the DHT segment (`segments.ts`), the bits (`entropy-reader.ts`). */

import type { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";

export interface HuffmanTable {
  /** Index 1..16: the largest code of that length, or -1 when the table has none of that length. */
  readonly maxCode: Int32Array;
  /** Index 1..16: the position in `values` of the first code of that length, less that code. */
  readonly valueOffset: Int32Array;
  readonly values: Uint8Array;
  /** Indexed by the next `Lookup.BITS` bits: the code they start with, as its length times 256 plus its symbol; 0 when
   *  that code is longer than `Lookup.BITS` bits (or there is none). */
  readonly lookup: Uint16Array;
  /** Indexed by the next `Lookup.BITS` bits, for a table of AC symbols (run, size): when they hold a whole code and
   *  the `size` bits of its value, the value (extended, T.81 F.2.2.1) times 256, plus the run times 16, plus the bits
   *  to pass (code and value); 0 otherwise. One lookup then gives a coefficient, or, the value being 0, a symbol of
   *  size 0 (an end of block or of band, a run of 16 zeros). */
  readonly coefficient: Int16Array;
}

/** The bits one lookup resolves: most codes of a real picture are shorter. A constant enumeration: each use is the
 *  number itself, where a constant of the module, a variable once bundled, is read at each symbol. */
export const enum Lookup {
  BITS = 9,
  /** What 16 bits looked ahead are shifted by to index a table of `BITS` bits. */
  PEEK_SHIFT = 16 - BITS,
}

/** The decoding table of the codes `counts` (the number of codes of each length 1..16) give to `values`. */
export function buildHuffmanTable(counts: Uint8Array, values: Uint8Array): HuffmanTable {
  const maxCode = new Int32Array(18).fill(-1);
  const valueOffset = new Int32Array(18);
  // The code space used, in units of 2^-16 (Kraft's sum); full at 2^16.
  let used = 0;
  let code = 0;
  let index = 0;
  for (let length = 1; length <= 16; length += 1) {
    const count = counts[length - 1] ?? 0;
    used += count * 2 ** (16 - length);
    if (count > 0) {
      valueOffset[length] = index - code;
      code += count;
      maxCode[length] = code - 1;
      index += count;
    }
    code <<= 1;
  }
  if (used >= 2 ** 16) throw new JpegDataError("huffman-table-full");
  const lookup = lookupOf(maxCode, valueOffset, values);
  return { maxCode, valueOffset, values, lookup, coefficient: coefficientsOf(lookup) };
}

/** For every run of `Lookup.BITS` bits, the coefficient it holds whole (`HuffmanTable.coefficient`). */
function coefficientsOf(lookup: Uint16Array): Int16Array {
  const coefficient = new Int16Array(lookup.length);
  for (let bits = 0; bits < lookup.length; bits += 1) {
    const entry = lookup[bits]!;
    const length = entry >> 8;
    const size = entry & 15;
    const total = length + size;
    if (length === 0 || Lookup.BITS - total < 0) continue;
    if (size === 0) {
      coefficient[bits] = (entry & 0xf0) | length;
      continue;
    }
    const received = (bits >> (Lookup.BITS - total)) & ((1 << size) - 1);
    const value = received >= 1 << (size - 1) ? received : received + (-1 << size) + 1;
    // The value keeps eight bits of the entry: a size of 8 can pass them.
    if (value >= -128 && value <= 127) coefficient[bits] = (value << 8) | (entry & 0xf0) | total;
  }
  return coefficient;
}

/** For every run of `Lookup.BITS` bits, the code it starts with, found length by length as `decodeLongCode` does. */
function lookupOf(maxCode: Int32Array, valueOffset: Int32Array, values: Uint8Array): Uint16Array {
  const lookup = new Uint16Array(1 << Lookup.BITS);
  for (let bits = 0; bits < lookup.length; bits += 1) {
    for (let unread = Lookup.BITS - 1; unread >= 0; unread -= 1) {
      const length = Lookup.BITS - unread;
      const code = bits >> unread;
      if (code > maxCode[length]!) continue;
      lookup[bits] = (length << 8) | (values[valueOffset[length]! + code] ?? 0);
      break;
    }
  }
  return lookup;
}

/** The coefficient the next bits hold whole (`HuffmanTable.coefficient`), not read yet; 0 when they hold none. */
export function peekCoefficient(reader: EntropyReader, table: HuffmanTable): number {
  return table.coefficient[reader.peek16() >> Lookup.PEEK_SHIFT]!;
}

/** The next symbol of the coded data. Refused when no code of the table matches within 16 bits; or, when
 *  `onBadCode` is given, read as libjpeg reads it (`jpeg_huff_decode`, jdhuff.c): `onBadCode` is called, 17 bits are
 *  passed, and the symbol is 0. */
export function decodeHuffmanSymbol(reader: EntropyReader, table: HuffmanTable, onBadCode?: () => void): number {
  const bits = reader.peek16();
  const entry = table.lookup[bits >> Lookup.PEEK_SHIFT]!;
  if (entry === 0) return decodeLongCode(reader, table, bits, onBadCode);
  reader.skip(entry >> 8);
  return entry & 0xff;
}

/** The bits libjpeg has read when it finds that they are no code of a table: one more than the longest code. */
export const BAD_CODE_BITS = 17;

/** The symbol of a code longer than `Lookup.BITS` bits, `bits` being the next 16 bits of the coded data. */
function decodeLongCode(reader: EntropyReader, table: HuffmanTable, bits: number, onBadCode?: () => void): number {
  const entry = longCodeOf(table, bits);
  if (entry === 0 && onBadCode !== undefined) {
    onBadCode();
    reader.receive(BAD_CODE_BITS);
    return 0;
  }
  // No code: a marker within the 16 bits is refused first, one of its bits was needed to tell the code invalid.
  reader.skip(entry === 0 ? 16 : entry >> 8);
  if (entry === 0) throw new JpegDataError("invalid-huffman-code");
  return entry & 0xff;
}

/** The code longer than `Lookup.BITS` bits that `bits`, the next 16 bits of the coded data, start with: its length
 *  times 256 plus its symbol, as in `HuffmanTable.lookup`; 0 when no code of the table matches within 16 bits. */
export function longCodeOf(table: HuffmanTable, bits: number): number {
  for (let length = Lookup.BITS + 1; length <= 16; length += 1) {
    const code = bits >> (16 - length);
    if (code <= table.maxCode[length]!) return (length << 8) | (table.values[table.valueOffset[length]! + code] ?? 0);
  }
  return 0;
}
