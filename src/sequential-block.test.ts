/** The coding of the blocks of a sequential scan (T.81 F.2.2.1, F.2.2.2), a run of units at a time. The streams are
 *  written by hand with a table where symbol s (0..254) has code s on 9 bits. */
import { describe, expect, it } from "vitest";

import { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";
import type { FrameComponent } from "./frame";
import { buildHuffmanTable } from "./huffman";
import { ShapeBit } from "./block-shape";
import { BitWriter } from "./jpeg-builder.test.support";
import type { RunMember } from "./scan-loop";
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

const STEP_ONE = new Int32Array(64).fill(1);

/** A member of a scan with the tables above, a step of 1 everywhere unless given. */
function memberOf(component: FrameComponent, blocks: number, quantization = STEP_ONE): RunMember {
  const band = new Int32Array(64 * blocks);
  return { component, dc: TABLE, ac: TABLE, quantization, band, shape: new Int32Array(blocks).fill(9) };
}

/** The bytes of [value, length] pairs, padded with ones, then an end-of-image marker. */
function streamOf(bits: readonly (readonly [number, number])[]): Uint8Array {
  const writer = new BitWriter();
  for (const [value, length] of bits) writer.write(value, length);
  writer.align();
  return Uint8Array.from([...writer.bytes, 0xff, 0xd9]);
}

describe("the blocks of a sequential scan", () => {
  it("writes the coefficients of each block and notes its shape", () => {
    // Block 0: DC size 2, bits 11 (+3). AC: run 0 size 1, bit 1 (+1) at k = 1; run 2 size 2, bits 00 (-3) at k = 4
    // (natural 9); end of block. Block 1: DC size 0; end of block.
    const stream = streamOf([
      [0x02, 9],
      [3, 2],
      [0x01, 9],
      [1, 1],
      [0x22, 9],
      [0, 2],
      [0x00, 9],
      [0x00, 9],
      [0x00, 9],
    ]);
    const member = memberOf(COMPONENT, 2);
    const { band, shape } = member;
    const reader = new EntropyReader(stream, 0);
    const blocks = sequentialBlocks(1);
    blocks.startInterval();
    blocks.decodeRun(reader, [member], 0, 2, true);
    expect([band[0], band[1], band[9], band[64]]).toEqual([3, 1, -3, 3]);
    // Natural 1 lies in the first row; natural 9 in row 1 and column 1. The second block holds its first value only.
    expect(Array.from(shape ?? [], (marks) => marks & ShapeBit.MARKS)).toEqual([0b10_0000_0011, 0]);
  });

  it("dequantizes each value by the step of its place, and tells whether one leaves the transform's 32-bit lines", () => {
    // Block 0: DC +3; +1 at natural 1; -3 at natural 9. Block 1: no DC difference; 3000 (12 bits) at natural 1 and
    // again at natural 8. The step at natural place n is n + 1, and 5 for the first: 3000 x 9 lies outside +-8192.
    const stream = streamOf([
      ...([
        [2, 9],
        [3, 2],
        [0x01, 9],
        [1, 1],
        [0x22, 9],
        [0, 2],
        [0x00, 9],
      ] as const),
      ...([
        [0, 9],
        [0x0c, 9],
        [3000, 12],
        [0x0c, 9],
        [3000, 12],
        [0x00, 9],
      ] as const),
    ]);
    const steps = Int32Array.from({ length: 64 }, (_, place) => (place === 0 ? 5 : place + 1));
    const member = memberOf(COMPONENT, 2, steps);
    const blocks = sequentialBlocks(1);
    blocks.startInterval();
    blocks.decodeRun(new EntropyReader(stream, 0), [member], 0, 2, true);
    const { band, shape } = member;
    expect([band[0], band[1], band[9], band[64], band[65], band[72]]).toEqual([15, 2, -30, 15, 6000, 27_000]);
    expect(Array.from(shape ?? [], (marks) => marks >> 16)).toEqual([
      ShapeBit.RANGE_TOLD >> 16,
      (ShapeBit.RANGE_TOLD | ShapeBit.WIDE) >> 16,
    ]);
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
    const member: RunMember = { ...memberOf(COMPONENT, 1), ac };
    const band = member.band;
    const blocks = sequentialBlocks(1);
    blocks.startInterval();
    expect(() => blocks.decodeRun(new EntropyReader(stream, 0), [member], 0, 1, true)).toThrow(JpegDataError);
    expect(band[8]).toBe(-3);
  });

  it("decodes the MCUs of a run member by member, each with its own prediction, and gives the reader back", () => {
    // Two MCUs of two members: the first 2 blocks wide per MCU, the second 1.
    const wide: FrameComponent = { ...COMPONENT, h: 2, blocksPerLine: 4, blocksPerLineForMcu: 4 };
    const first = memberOf(wide, 4);
    const second = memberOf(COMPONENT, 2);
    const END = [0x00, 9] as const;
    const stream = streamOf([
      // MCU 0. First member: +1; then no difference and +1 at k = 1. Second member: +2.
      ...([[1, 9], [1, 1], END, [0, 9], [0x01, 9], [1, 1], END, [2, 9], [0b10, 2], END] as const),
      // MCU 1. First member: -1; then no difference. Second member: +1.
      ...([[1, 9], [0, 1], END, [0, 9], END, [1, 9], [1, 1], END] as const),
    ]);
    const reader = new EntropyReader(stream, 0);
    const blocks = sequentialBlocks(2);
    blocks.startInterval();
    blocks.decodeRun(reader, [first, second], 0, 1, false);
    // 67 bits read: the next byte is the tenth.
    expect(reader.offset).toBe(9);
    blocks.decodeRun(reader, [first, second], 1, 1, false);
    expect(reader.offset).toBe(16);
    const dcs = (member: RunMember): number[] => [0, 64, 128, 192].map((at) => member.band[at] ?? Number.NaN);
    expect(dcs(first)).toEqual([1, 1, 0, 0]);
    expect(first.band[65]).toBe(1);
    expect(dcs(second).slice(0, 2)).toEqual([2, 3]);
  });

  it("reads a DC size no conforming table holds as the reader does, bit by bit", () => {
    // Size 17: the bits 1, fifteen zeros, 1 are 65537, kept on 16 bits as a coefficient is: 1. Then the end of the block.
    const stream = streamOf([
      [17, 9],
      [0b1_0000_0000_0000_0001, 17],
      [0x00, 9],
    ]);
    const member = memberOf(COMPONENT, 1);
    const blocks = sequentialBlocks(1);
    blocks.startInterval();
    blocks.decodeRun(new EntropyReader(stream, 0), [member], 0, 1, true);
    expect(member.band[0]).toBe(1);
  });
});
