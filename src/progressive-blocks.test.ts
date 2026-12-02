/** The coding of one block in each of the four kinds of progressive scan (T.81 G.1.2.1 DC first and refinement,
 *  G.1.2.2 AC first and refinement with end-of-band runs), as jpeg-js reads them. The streams are written
 *  by hand with a table where symbol s (0..254) has code s on 9 bits. */
import { describe, expect, it } from "vitest";

import { EntropyReader } from "./entropy-reader";
import type { FrameComponent } from "./frame";
import { buildHuffmanTable } from "./huffman";
import { BitWriter } from "./jpeg-builder.test.support";
import { acFirstBlocks, acRefineBlocks, dcFirstBlocks, dcRefineBlocks } from "./progressive-blocks";
import type { BlockDecoder, ScanMember } from "./scan-loop";

const TABLE = buildHuffmanTable(
  Uint8Array.from({ length: 16 }, (_, index) => (index === 8 ? 255 : 0)),
  Uint8Array.from({ length: 255 }, (_, value) => value),
);
const COMPONENT: FrameComponent = {
  id: 1,
  h: 1,
  v: 1,
  quantizationId: 0,
  blocksPerLine: 8,
  blocksPerColumn: 1,
  blocksPerLineForMcu: 8,
  blocksPerColumnForMcu: 1,
};

/** Bits: [value, length] pairs, padded with ones. */
function streamOf(bits: readonly (readonly [number, number])[]): Uint8Array {
  const writer = new BitWriter();
  for (const [value, length] of bits) writer.write(value, length);
  writer.align();
  return Uint8Array.from([...writer.bytes, 0xff, 0xd9]);
}

/** Decodes `count` blocks of one member whose band is `band`, as one interval. */
function decodeBlocks(
  decoder: BlockDecoder,
  stream: Uint8Array,
  band: Int16Array,
  count: number,
  extent?: Uint8Array,
): void {
  const member: ScanMember = { component: COMPONENT, dc: TABLE, ac: TABLE, band, ...(extent ? { extent } : {}) };
  const reader = new EntropyReader(stream, 0);
  decoder.startInterval();
  for (let block = 0; block < count; block += 1) decoder.decode(reader, member, 64 * block, 0);
}

describe("the blocks of a progressive scan", () => {
  it("DC first: the difference shifted by the point transform, added to the prediction", () => {
    // Block 0: size 3, bits 101 = 5, << 1 = 10. Block 1: size 2, bits 01 = 1, extended to -2, << 1 = -4: 10 - 4 = 6.
    const band = new Int16Array(128);
    decodeBlocks(
      dcFirstBlocks(1, 1),
      streamOf([
        [3, 9],
        [0b101, 3],
        [2, 9],
        [0b01, 2],
      ]),
      band,
      2,
    );
    expect([band[0], band[64]]).toEqual([10, 6]);
  });

  it("DC refinement: one bit ORed in at the point transform", () => {
    const band = new Int16Array(64);
    band[0] = 8;
    decodeBlocks(dcRefineBlocks(2), streamOf([[1, 1]]), band, 1);
    expect(band[0]).toBe(12);
  });

  it("AC first: values times 2^Al at their zigzag place, and an end-of-band run skipping the next blocks", () => {
    const band = new Int16Array(64 * 8);
    const stream = streamOf([
      [0x12, 9],
      [0b11, 2],
      [0x00, 9], // block 0: run 1, size 2, value 3 at k = 2; end of band
      [0x20, 9],
      [0b01, 2], // block 1: EOBRUN of 2^2 + 1 = 5 blocks, itself included
      [0x11, 9],
      [0b1, 1],
      [0x00, 9], // block 6: run 1, size 1, value 1 at k = 2; end of band
    ]);
    decodeBlocks(acFirstBlocks(1, 5, 1), stream, band, 7);
    // Zigzag index 2 is natural position 8.
    expect([band[8], band[64 + 8], band[5 * 64 + 8], band[6 * 64 + 8]]).toEqual([6, 0, 0, 2]);
  });

  it("AC refinement: a new coefficient of 1, and a correction bit for each coefficient already non-zero", () => {
    const band = new Int16Array(64);
    band[1] = 2; // zigzag 1
    // Symbol run 0 size 1, sign bit 1 (+1); at k = 1 the coefficient is non-zero: correction bit 1; at k = 2 (natural
    // 8) zero: the new coefficient lands there.
    decodeBlocks(
      acRefineBlocks(1, 2, 0),
      streamOf([
        [0x01, 9],
        [1, 1],
        [1, 1],
      ]),
      band,
      1,
    );
    expect([band[1], band[8]]).toEqual([3, 1]);
  });

  it("AC refinement: an end-of-band run reads only correction bits until it ends", () => {
    const band = new Int16Array(64 * 4);
    band[1] = 4;
    band[64 + 1] = -4;
    const stream = streamOf([
      [0x10, 9],
      [1, 1], // block 0: EOBRUN 2^1 + 1 = 3
      [1, 1], // block 0: correction of 4 at Al = 1: 6
      [1, 1], // block 1: correction of -4: -6; block 2: zero, nothing read
      [0x00, 9], // block 3: EOBRUN 1
    ]);
    decodeBlocks(acRefineBlocks(1, 1, 1), stream, band, 4);
    expect([band[1], band[65], band[129], band[193]]).toEqual([6, -6, 0, 0]);
  });

  it("AC scans note how far they write each block, and an end-of-band run corrects no further", () => {
    const band = new Int16Array(64 * 3);
    const extent = new Uint8Array(3);
    // First scan at Al = 1. Block 0: run 0, size 1, bit 1 (+1, times 2) at k = 1, end of band. Block 1: end of band.
    // Block 2: run 1, size 1, bit 0 (-1, times 2) at k = 2 (natural 8), end of band.
    const first = streamOf([
      [0x01, 9],
      [1, 1],
      [0x00, 9],
      [0x00, 9],
      [0x11, 9],
      [0, 1],
      [0x00, 9],
    ]);
    decodeBlocks(acFirstBlocks(1, 5, 1), first, band, 3, extent);
    expect([...extent]).toEqual([1, 0, 2]);
    // Refinement at Al = 0: an end-of-band run of 2^1 + 1 = 3 blocks, then one correction bit for block 0 (1: 2
    // becomes 3) and one for block 2 (1: -2 becomes -3); block 1 reads nothing.
    const refinement = streamOf([
      [0x10, 9],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);
    decodeBlocks(acRefineBlocks(1, 5, 0), refinement, band, 3, extent);
    expect([band[1], band[64 + 1], band[128 + 8]]).toEqual([3, 0, -3]);
  });

  it("an AC refinement that places a new coefficient moves the block's extent to it", () => {
    const band = new Int16Array(64);
    const extent = new Uint8Array(1);
    // Run 1, size 1, bit 1 (+1): one zero passed at k = 1, the value placed at k = 2 (natural 8); then end of band.
    const stream = streamOf([
      [0x11, 9],
      [1, 1],
      [0x00, 9],
    ]);
    decodeBlocks(acRefineBlocks(1, 5, 0), stream, band, 1, extent);
    expect([band[8], extent[0]]).toEqual([1, 2]);
  });

  it("AC refinement: a run of zeros left uncounted at the end of a block passes the whole band of the next ones", () => {
    // Over k = 1..3. Block 0: run 5, size 1, bit 1: three zeros passed, two left when the band ends. The count
    // starts again at 0 in block 1 while the state stays: it never comes down to zero, so blocks 1 and 2 are passed
    // whole and nothing is placed (jpeg-js's rule). Counted down to zero there, the value would land at k = 1.
    const band = new Int16Array(64 * 3);
    const extent = new Uint8Array(3);
    const stream = streamOf([
      [0x51, 9],
      [1, 1],
    ]);
    decodeBlocks(acRefineBlocks(1, 3, 0), stream, band, 3, extent);
    expect([...band].some((value) => value !== 0)).toBe(false);
    expect([...extent]).toEqual([0, 0, 0]);
  });
});
