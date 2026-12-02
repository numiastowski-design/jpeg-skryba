/** The loop of one sequential Huffman scan, with the sequential block decoder (T.81 F.2.2, E.2.4 restart intervals): every coefficient the builder
 *  wrote comes back at its natural position, unit by unit (an MCU row, or a block row for a one-component scan). */
import { describe, expect, it } from "vitest";

import { decodeScan, type RunMember } from "./scan-loop";
import { sequentialBlocks } from "./sequential-block";
import { JpegDataError } from "./errors";
import { frameGeometry, type Frame } from "./frame";
import { buildHuffmanTable } from "./huffman";
import {
  BUILDER_TABLES,
  buildJpeg,
  flatQuantTable,
  scanDataOffset,
  seededCoefficients,
  type BuiltJpeg,
} from "./jpeg-builder.test.support";
import { ZIGZAG_TO_NATURAL } from "./zigzag";

const DC = buildHuffmanTable(Uint8Array.from(BUILDER_TABLES.dcCounts), Uint8Array.from(BUILDER_TABLES.dcValues));
const AC = buildHuffmanTable(Uint8Array.from(BUILDER_TABLES.acCounts), Uint8Array.from(BUILDER_TABLES.acValues));

/** A step of 1 everywhere: the values the scan writes are the builder's coefficients. */
const STEP_ONE = new Int32Array(64).fill(1);

function frameOf(spec: BuiltJpeg): Frame {
  return frameGeometry({
    precision: 8,
    width: spec.width,
    height: spec.height,
    components: spec.components.map(({ id, h, v, tq }) => ({ id, h, v, quantizationId: tq })),
  });
}

/** Decodes scan `scan` of `spec` and checks each block of each unit against the builder's coefficients. Returns the
 *  scan's result and the number of blocks checked. */
function decodeAndCheck(spec: BuiltJpeg, memberIndexes: number[], scan = 0) {
  const bytes = buildJpeg(spec);
  const frame = frameOf(spec);
  const single = memberIndexes.length === 1;
  const members: RunMember[] = memberIndexes.map((index) => {
    const component = frame.components[index]!;
    const rows = single ? 1 : component.v;
    const band = new Int32Array(64 * rows * component.blocksPerLineForMcu);
    return { component, dc: DC, ac: AC, quantization: STEP_ONE, band };
  });
  let checked = 0;
  const mismatches: string[] = [];
  const result = decodeScan(bytes, scanDataOffset(bytes, scan), {
    frame,
    members,
    resetInterval: spec.restartInterval,
    runs: sequentialBlocks(members.length),
    onUnit: (unit) => {
      members.forEach((member, position) => {
        const { component, band } = member;
        const rows = single ? 1 : component.v;
        const columns = single ? component.blocksPerLine : component.blocksPerLineForMcu;
        for (let row = 0; row < rows; row += 1) {
          for (let column = 0; column < columns; column += 1) {
            const blockRow = unit * rows + row;
            for (let k = 0; k < 64; k += 1) {
              const expected = spec.coefficient(memberIndexes[position]!, blockRow, column, k);
              const got = band[64 * (row * component.blocksPerLineForMcu + column) + ZIGZAG_TO_NATURAL[k]!];
              if (got !== expected) mismatches.push(`c${position} b${blockRow},${column} k${k}: ${got} != ${expected}`);
            }
            checked += 1;
          }
        }
        band.fill(0);
      });
    },
  });
  return { result, checked, mismatches, bytes };
}

const YCBCR_420 = [
  { id: 1, h: 2, v: 2, tq: 0 },
  { id: 2, h: 1, v: 1, tq: 0 },
  { id: 3, h: 1, v: 1, tq: 0 },
];

describe("a sequential Huffman scan", () => {
  it("decodes an interleaved 4:2:0 scan, MCU row by MCU row", () => {
    const spec: BuiltJpeg = {
      width: 40,
      height: 24,
      components: YCBCR_420,
      quantTables: new Map([[0, flatQuantTable(1)]]),
      coefficient: seededCoefficients(1),
    };
    const { result, checked, mismatches, bytes } = decodeAndCheck(spec, [0, 1, 2]);
    expect(mismatches).toEqual([]);
    // 3 MCUs per line, 2 MCU rows: per MCU row 2 x 6 luma blocks and 3 + 3 chroma blocks.
    expect(checked).toBe(2 * (12 + 3 + 3));
    expect(result.unitsCompleted).toBe(2);
    expect([bytes[result.offset], bytes[result.offset + 1]]).toEqual([0xff, 0xd9]);
  });

  it("resets the predictions at each restart marker, an interval that does not divide the MCU row included", () => {
    const spec: BuiltJpeg = {
      width: 40,
      height: 24,
      components: YCBCR_420,
      quantTables: new Map([[0, flatQuantTable(1)]]),
      restartInterval: 2,
      coefficient: seededCoefficients(2),
    };
    const { mismatches, result } = decodeAndCheck(spec, [0, 1, 2]);
    expect(mismatches).toEqual([]);
    expect(result.unitsCompleted).toBe(2);
  });

  it("decodes one-component scans block row by block row", () => {
    const spec: BuiltJpeg = {
      width: 24,
      height: 16,
      components: [
        { id: 1, h: 1, v: 1, tq: 0 },
        { id: 2, h: 1, v: 1, tq: 0 },
      ],
      quantTables: new Map([[0, flatQuantTable(1)]]),
      scans: [[1], [2]],
      restartInterval: 3,
      coefficient: seededCoefficients(3),
    };
    const first = decodeAndCheck(spec, [0], 0);
    const second = decodeAndCheck(spec, [1], 1);
    expect([...first.mismatches, ...second.mismatches]).toEqual([]);
    expect([first.result.unitsCompleted, first.checked]).toEqual([2, 6]);
  });

  it("refuses, as jpeg-js does, a one-component scan whose last interval runs past the MCU grid", () => {
    // 6 blocks, interval 4: jpeg-js decodes 8 blocks without stopping at the sixth, and block row 2 is
    // outside the 2 rows of the MCU grid.
    const spec: BuiltJpeg = {
      width: 24,
      height: 16,
      components: [{ id: 1, h: 1, v: 1, tq: 0 }],
      quantTables: new Map([[0, flatQuantTable(1)]]),
      restartInterval: 4,
      coefficient: seededCoefficients(5),
    };
    expect(() => decodeAndCheck(spec, [0])).toThrow(JpegDataError);
  });

  it("refuses a restart interval with no marker where one is due", () => {
    const spec: BuiltJpeg = {
      width: 16,
      height: 8,
      components: [{ id: 1, h: 1, v: 1, tq: 0 }],
      quantTables: new Map([[0, flatQuantTable(1)]]),
      coefficient: seededCoefficients(4),
    };
    const bytes = buildJpeg(spec);
    const frame = frameOf(spec);
    const members: RunMember[] = [
      { component: frame.components[0]!, dc: DC, ac: AC, quantization: STEP_ONE, band: new Int32Array(128) },
    ];
    // Declared interval 1 while the stream has no restart marker after the first block.
    const plan = {
      frame,
      members,
      resetInterval: 1,
      runs: sequentialBlocks(1),
      onUnit: () => undefined,
    };
    const decode = () => decodeScan(bytes, scanDataOffset(bytes, 0), plan);
    expect(decode).toThrow(JpegDataError);
  });
});
