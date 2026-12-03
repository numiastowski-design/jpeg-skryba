/** The Huffman tables of the encoder: the example tables of T.81 annex K.3 to K.6, the table built from an image's
 *  own symbol counts (annex K.2), and the code of each symbol of a table (annex C).
 *  NOT here: which symbols a block codes, and the writing of the stream (`encode.ts`). */

/** A Huffman table as a DHT segment carries it (T.81 B.2.4.2): the count of codes of each length 1..16, then the
 *  symbols in code order. */
export interface HuffmanSpec {
  readonly counts: Uint8Array;
  readonly values: Uint8Array;
}

/** Tables K.3 to K.6 of annex K, as T.81 annex C specifies a table: BITS (`counts`, codes of each length 1..16) and HUFFVAL (`values`). */
const specOf = (counts: readonly number[], values: readonly number[]): HuffmanSpec => ({
  counts: Uint8Array.from(counts),
  values: Uint8Array.from(values),
});

const DC_LUMINANCE = specOf([0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
const DC_CHROMINANCE = specOf([0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
const AC_LUMINANCE = specOf(
  [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14,
    0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09,
    0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a,
    0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65,
    0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88,
    0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
    0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca,
    0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea,
    0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
  ],
);
const AC_CHROMINANCE = specOf(
  [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32,
    0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16,
    0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39,
    0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64,
    0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86,
    0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8,
    0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9,
    0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
  ],
);

/** The longest code size counted before the adjustment (libjpeg's `MAX_CLEN`, `jchuff.c`). Counts that grow like
 *  Fibonacci numbers over 33 symbols make a deeper tree (`encode-huffman.test.ts`): such counts get no table
 *  (`optimalHuffmanSpec`), where libjpeg stops with `JERR_HUFF_CLEN_OVERFLOW`. */
const CODE_SIZE_SLOTS = 32;

/**
 * Optimal table for symbol counts `frequencies[symbol]` (256 entries): T.81 annex K.2 as libjpeg's
 * `jpeg_gen_optimal_table` (jchuff.c) writes it.
 * 1. A dummy symbol 256 of frequency 1 takes the all-1 code, which T.81 C.2 forbids: it is the rarest, so the longest.
 * 2. Figure K.1 (code size): merge the two least frequent trees again and again (on a tie, the larger symbol), every symbol of
 *    the merged trees gains a bit.
 * 3. Figure K.2 (count BITS): how many symbols have each code size, up to 32 bits.
 * 4. Figure K.3 (adjust BITS): move pairs from the sizes over 16 to shorter ones until none is left.
 * 5. The dummy's code is released: one code is taken off the longest size.
 * 6. Figure K.4 (sort HUFFVAL): by code size, then by symbol.
 * No symbol used: symbol 0 is declared, a table must hold a value (our own reader refuses an empty one, B.2.4.2).
 * A code size above `CODE_SIZE_SLOTS` at step 3: `undefined`, no table. Counted anyway, the symbol would be left out
 * of the table and the stream written with it would be corrupt.
 */
export const optimalHuffmanSpec = (frequencies: ArrayLike<number>): HuffmanSpec | undefined => {
  const freq = new Float64Array(257);
  let used = false;
  for (let i = 0; i < 256; i++) {
    freq[i] = frequencies[i]!;
    if (freq[i]! > 0) used = true;
  }
  if (!used) freq[0] = 1;
  freq[256] = 1;
  const codeSize = new Uint8Array(257);
  const others = new Int16Array(257).fill(-1);
  for (;;) {
    // The least frequent tree c1, then the next one c2 (frequencies above 0 only; the later index wins a tie).
    let c1 = -1;
    let least = Infinity;
    for (let i = 0; i <= 256; i++) {
      if (freq[i]! > 0 && freq[i]! <= least) {
        least = freq[i]!;
        c1 = i;
      }
    }
    let c2 = -1;
    least = Infinity;
    for (let i = 0; i <= 256; i++) {
      if (i !== c1 && freq[i]! > 0 && freq[i]! <= least) {
        least = freq[i]!;
        c2 = i;
      }
    }
    if (c2 < 0) break;
    freq[c1] = freq[c1]! + freq[c2]!;
    freq[c2] = 0;
    // Both trees are chains linked by `others`: every member is one bit deeper; c2's chain is appended to c1's.
    let i = c1;
    codeSize[i]!++;
    while (others[i]! >= 0) {
      i = others[i]!;
      codeSize[i]!++;
    }
    others[i] = c2;
    for (let j = c2; j >= 0; j = others[j]!) codeSize[j]!++;
  }
  const bits = new Int32Array(CODE_SIZE_SLOTS + 1);
  for (let i = 0; i <= 256; i++) {
    if (codeSize[i]! > CODE_SIZE_SLOTS) return undefined;
    if (codeSize[i]! > 0) bits[codeSize[i]!]!++;
  }
  for (let i = CODE_SIZE_SLOTS; i > 16; i--) {
    while (bits[i]! > 0) {
      let j = i - 2;
      while (bits[j] === 0) j--;
      bits[i]! -= 2;
      bits[i - 1]!++;
      bits[j + 1]! += 2;
      bits[j]!--;
    }
  }
  let longest = 16;
  while (bits[longest] === 0) longest--;
  bits[longest]!--;
  const values: number[] = [];
  for (let size = 1; size <= CODE_SIZE_SLOTS; size++) {
    for (let symbol = 0; symbol < 256; symbol++) if (codeSize[symbol] === size) values.push(symbol);
  }
  return { counts: Uint8Array.from(bits.subarray(1, 17)), values: Uint8Array.from(values) };
};

/** Code and length of each symbol, indexed by symbol (T.81 annex C:
 *  codes assigned in order of length, then of HUFFVAL). */
export interface HuffmanCodes {
  readonly code: Uint16Array;
  readonly length: Uint8Array;
}

const huffmanCodes = (spec: HuffmanSpec): HuffmanCodes => {
  const code = new Uint16Array(256);
  const length = new Uint8Array(256);
  let next = 0;
  let k = 0;
  for (let size = 1; size <= 16; size++) {
    for (let i = 0; i < spec.counts[size - 1]!; i++) {
      const symbol = spec.values[k++]!;
      code[symbol] = next++;
      length[symbol] = size;
    }
    next <<= 1;
  }
  return { code, length };
};

/** The four tables of a scan: DC and AC, luminance (id 0) and chrominance (id 1). */
export interface TableSet {
  readonly specs: readonly [HuffmanSpec, HuffmanSpec, HuffmanSpec, HuffmanSpec];
  readonly dcLuminance: HuffmanCodes;
  readonly acLuminance: HuffmanCodes;
  readonly dcChrominance: HuffmanCodes;
  readonly acChrominance: HuffmanCodes;
}

const tableSet = (specs: readonly [HuffmanSpec, HuffmanSpec, HuffmanSpec, HuffmanSpec]): TableSet => ({
  specs,
  dcLuminance: huffmanCodes(specs[0]),
  acLuminance: huffmanCodes(specs[1]),
  dcChrominance: huffmanCodes(specs[2]),
  acChrominance: huffmanCodes(specs[3]),
});

export const FIXED_TABLES = tableSet([DC_LUMINANCE, AC_LUMINANCE, DC_CHROMINANCE, AC_CHROMINANCE]);

/** The tables built from an image's own symbol counts (DC then AC, luminance then chrominance), or the example tables
 *  for the whole image when one of the four cannot be built (`optimalHuffmanSpec`): a larger file, the same pixels. */
export const optimalTableSet = (
  frequencies: readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>, ArrayLike<number>],
): TableSet => {
  const dcLuminance = optimalHuffmanSpec(frequencies[0]);
  const acLuminance = optimalHuffmanSpec(frequencies[1]);
  const dcChrominance = optimalHuffmanSpec(frequencies[2]);
  const acChrominance = optimalHuffmanSpec(frequencies[3]);
  if (
    dcLuminance === undefined ||
    acLuminance === undefined ||
    dcChrominance === undefined ||
    acChrominance === undefined
  )
    return FIXED_TABLES;
  return tableSet([dcLuminance, acLuminance, dcChrominance, acChrominance]);
};
