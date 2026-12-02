/** The Huffman decoding tables (T.81 C.2 and F.2.2.3): built from the 16 code-length counts and the symbol values of a
 *  DHT segment, canonical codes in order of length. */
import { describe, expect, it } from "vitest";

import { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";
import { buildHuffmanTable, decodeHuffmanSymbol, longCodeOf } from "./huffman";

const counts = (byLength: Record<number, number>): Uint8Array =>
  Uint8Array.from({ length: 16 }, (_, index) => byLength[index + 1] ?? 0);

describe("the Huffman tables", () => {
  // Two codes of length 2 (00, 01) and two of length 3 (100, 101): the canonical assignment of T.81 C.2.
  const table = buildHuffmanTable(counts({ 2: 2, 3: 2 }), Uint8Array.from([7, 9, 11, 13]));

  it("decodes each canonical code to its symbol", () => {
    // 00 01 100 101 then padding: 0001_1001 01xx_xxxx
    const reader = new EntropyReader(Uint8Array.from([0b0001_1001, 0b0100_0000]), 0);
    expect([1, 2, 3, 4].map(() => decodeHuffmanSymbol(reader, table))).toEqual([7, 9, 11, 13]);
  });

  it("refuses a code the table does not hold", () => {
    // 11...: no code starts with 11.
    const reader = new EntropyReader(Uint8Array.from([0b1100_0000, 0, 0]), 0);
    expect(() => decodeHuffmanSymbol(reader, table)).toThrow(JpegDataError);
  });

  it("refuses a table that fills the whole code space, as jpeg-js does", () => {
    // Two codes of length 1 use every code, the all-ones one included, which T.81 C forbids: jpeg-js
    // throws on it ("Could not recreate Huffman Table").
    expect(() => buildHuffmanTable(counts({ 1: 2 }), Uint8Array.from([1, 2]))).toThrow(JpegDataError);
  });

  it("holds, for a short code followed by its value bits, the value, the run and the bits to pass", () => {
    // 00: run 0, size 1. 01: run 1, size 2. 100: end of block (no value). 101: size 10 (too long for one lookup).
    const ac = buildHuffmanTable(counts({ 2: 2, 3: 2 }), Uint8Array.from([0x01, 0x12, 0x00, 0x0a]));
    const entryOf = (bits: number): number => ac.coefficient[bits]!;
    // 00 then 1: +1, 3 bits. 01 then 00: -3 after one zero, 4 bits. 100: no value, 3 bits.
    expect([entryOf(0b001_000000), entryOf(0b0100_00000), entryOf(0b100_000000), entryOf(0b101_000000)]).toEqual([
      (1 << 8) | 3,
      (-3 << 8) | (1 << 4) | 4,
      3,
      0,
    ]);
  });

  it("finds a code too long for one lookup from the next 16 bits: its length and its symbol, or none", () => {
    // One code of each length 1..12 (0, 10, 110, ...), symbol 20 + length: the code of length 11 is ten ones then 0.
    const long = buildHuffmanTable(
      Uint8Array.from({ length: 16 }, (_, index) => (index < 12 ? 1 : 0)),
      Uint8Array.from({ length: 12 }, (_, index) => 21 + index),
    );
    expect(longCodeOf(long, 0b1111_1111_1101_0101)).toBe((11 << 8) | 31);
    expect(longCodeOf(long, 0b1111_1111_1110_1010)).toBe((12 << 8) | 32);
    // Twelve ones start no code.
    expect(longCodeOf(long, 0b1111_1111_1111_0000)).toBe(0);
    // Read through a reader, the same code gives its symbol and passes its 11 bits: the next bit is the 1 after it.
    const reader = new EntropyReader(Uint8Array.from([0b1111_1111, 0x00, 0b1101_0101]), 0);
    expect([decodeHuffmanSymbol(reader, long), reader.readBit(), reader.readBit()]).toEqual([31, 1, 0]);
  });

  it("accepts a table that leaves the all-ones code unused", () => {
    expect(() => buildHuffmanTable(counts({ 1: 1, 2: 1 }), Uint8Array.from([1, 2]))).not.toThrow();
  });
});
