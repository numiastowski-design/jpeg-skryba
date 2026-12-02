/** The coding of one block of a sequential scan (T.81 F.2.2.1, F.2.2.2). The streams are written by hand with a table
 *  where symbol s (0..254) has code s on 9 bits. */
import { describe, expect, it } from "vitest";

import { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";
import type { FrameComponent } from "./frame";
import { buildHuffmanTable } from "./huffman";
import { BitWriter } from "./jpeg-builder.test.support";
import type { ScanMember } from "./scan-loop";
import { sequentialBlocks } from "./sequential-block";

const TABLE = buildHuffmanTable(
  Uint8Array.from({ length: 16 }, (_, index) => (index === 8 ? 255 : 0)),
  Uint8Array.from({ length: 255 }, (_, value) => value),
);
const COMPONENT: FrameComponent = {
  id: 1,
  h: 1,
  v: 1,
  quantizationId: 0,
  blocksPerLine: 2,
  blocksPerColumn: 1,
  blocksPerLineForMcu: 2,
  blocksPerColumnForMcu: 1,
};

describe("the blocks of a sequential scan", () => {
  it("writes the coefficients of each block and notes its shape", () => {
    const writer = new BitWriter();
    // Block 0: DC size 2, bits 11 (+3). AC: run 0 size 1, bit 1 (+1) at k = 1; run 2 size 2, bits 00 (-3) at k = 4
    // (natural 9); end of block. Block 1: DC size 0; end of block.
    const symbols: (readonly [number, number])[] = [
      [0x02, 9],
      [3, 2],
      [0x01, 9],
      [1, 1],
      [0x22, 9],
      [0, 2],
      [0x00, 9],
      [0x00, 9],
      [0x00, 9],
    ];
    for (const [value, length] of symbols) writer.write(value, length);
    writer.align();
    const band = new Int16Array(128);
    const shape = new Uint16Array(2).fill(9);
    const member: ScanMember = { component: COMPONENT, dc: TABLE, ac: TABLE, band, shape };
    const reader = new EntropyReader(Uint8Array.from([...writer.bytes, 0xff, 0xd9]), 0);
    const blocks = sequentialBlocks(1);
    blocks.startInterval();
    blocks.decode(reader, member, 0, 0);
    blocks.decode(reader, member, 64, 0);
    expect([band[0], band[1], band[9], band[64]]).toEqual([3, 1, -3, 3]);
    // Natural 1 lies in the first row; natural 9 in row 1 and column 1. The second block holds its first value only.
    expect([...shape]).toEqual([0b10_0000_0011, 0]);
  });

  it("refuses a value whose bits run into a marker, its code read in the same lookup or not", () => {
    // AC codes of 2 bits: 00 is run 0, size 1; 01 is run 1, size 2.
    const ac = buildHuffmanTable(
      Uint8Array.from({ length: 16 }, (_, index) => (index === 1 ? 2 : 0)),
      Uint8Array.from([0x01, 0x12]),
    );
    // DC size 0 (9 bits); 01 then 00: -3 at k = 2 (natural 8); 01 then one bit only: the marker stands where the
    // second bit of the value should be.
    const stream = Uint8Array.from([0b0000_0000, 0b0010_0011, 0xff, 0xd9]);
    const band = new Int16Array(64);
    const member: ScanMember = { component: COMPONENT, dc: TABLE, ac, band };
    const blocks = sequentialBlocks(1);
    blocks.startInterval();
    expect(() => blocks.decode(new EntropyReader(stream, 0), member, 0, 0)).toThrow(JpegDataError);
    expect(band[8]).toBe(-3);
  });
});
