/** The decoded sample lines of one component: a band of coefficient blocks turned into lines, kept whole (a plane) or
 *  in a ring of the last few lines. */
import { describe, expect, it } from "vitest";

import { ComponentLines } from "./component-lines";
import type { FrameComponent } from "./frame";
import { createIslowInverseDct } from "./inverse-dct-islow";

/** A component 2 blocks wide and 2 high in the picture, 3 blocks wide in the MCU grid. */
const COMPONENT: FrameComponent = {
  id: 1,
  h: 1,
  v: 1,
  quantizationId: 0,
  blocksPerLine: 2,
  blocksPerColumn: 2,
  blocksPerLineForMcu: 3,
  blocksPerColumnForMcu: 3,
};
/** A band of one block row whose blocks are flat: DC 8 gives 129, DC 16 gives 130 (`inverse-dct-islow.test.ts`). */
function bandOf(...dcs: number[]): Int32Array {
  const band = new Int32Array(64 * COMPONENT.blocksPerLineForMcu);
  dcs.forEach((dc, block) => (band[64 * block] = dc));
  return band;
}

describe("the decoded lines of a component", () => {
  it("writes each visible block of a band at its place, and counts the lines written", () => {
    const lines = ComponentLines.plane(COMPONENT);
    lines.writeBand(bandOf(8, 16, 99), 0, 1, COMPONENT, createIslowInverseDct());
    expect(lines.width).toBe(16);
    expect(lines.written).toBe(8);
    const row7 = lines.lines.subarray(lines.offsetOf(7), lines.offsetOf(7) + 16);
    // The third block of the band lies in the MCU padding: never written.
    expect([...row7]).toEqual([...Array.from({ length: 8 }, () => 129), ...Array.from({ length: 8 }, () => 130)]);
  });

  it("hands each block's shape to the transform: a row it does not mark is not read", () => {
    const lines = ComponentLines.plane(COMPONENT);
    const band = bandOf(8, 16);
    band[9] = 50;
    band[64 + 9] = 50;
    // The first block, its shape that of a first value alone, comes out flat; the second, row 1 marked, does not.
    lines.writeBand(band, 0, 1, COMPONENT, createIslowInverseDct(), Int32Array.of(0, 0b10_0000_0010, 0));
    const row0 = [...lines.lines.subarray(lines.offsetOf(0), lines.offsetOf(0) + 16)];
    expect(row0.slice(0, 8)).toEqual(Array.from({ length: 8 }, () => 129));
    expect(new Set(row0.slice(8)).size).toBeGreaterThan(1);
  });

  it("skips the block rows below the picture", () => {
    const lines = ComponentLines.plane(COMPONENT);
    lines.writeBand(bandOf(8), 2, 1, COMPONENT, createIslowInverseDct());
    expect(lines.written).toBe(0);
  });

  it("keeps only its capacity of lines in a ring: line 8 lands where line 0 was", () => {
    const lines = ComponentLines.ring(COMPONENT, 1);
    lines.writeBand(bandOf(8, 8), 0, 1, COMPONENT, createIslowInverseDct());
    lines.writeBand(bandOf(16, 16), 1, 1, COMPONENT, createIslowInverseDct());
    expect(lines.written).toBe(16);
    expect(lines.offsetOf(8)).toBe(lines.offsetOf(0));
    expect(lines.lines[lines.offsetOf(8)]).toBe(130);
  });

  it("transforms only the blocks that hold a sample said to be read, and still counts every line", () => {
    const lines = ComponentLines.plane(COMPONENT);
    // Column 9 of line 3: the second block of the first block row, alone.
    lines.need(9, 9, 3, 3);
    lines.writeBand(bandOf(8, 16), 0, 1, COMPONENT, createIslowInverseDct());
    lines.writeBand(bandOf(8, 16), 1, 1, COMPONENT, createIslowInverseDct());
    expect(lines.written).toBe(16);
    expect(lines.needsBlockRows(0, 1)).toBe(true);
    expect(lines.needsBlockRows(1, 1)).toBe(false);
    const row = (line: number): number[] => [...lines.lines.subarray(lines.offsetOf(line), lines.offsetOf(line) + 16)];
    // The first block was not transformed (its samples stay 0), the second was; nothing of the second block row.
    expect(row(3)).toEqual([...Array.from({ length: 8 }, () => 0), ...Array.from({ length: 8 }, () => 130)]);
    expect(row(8)).toEqual(Array.from({ length: 16 }, () => 0));
  });
});
