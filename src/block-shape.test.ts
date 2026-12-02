/** The shape of a block: the rows and columns that hold a value, as a scan notes them coefficient by coefficient, and
 *  as they are read back from the coefficients. */
import { describe, expect, it } from "vitest";

import { blockShape, SHAPE_UNKNOWN, ShapeBit, ZIGZAG_PLACE_AND_SHAPE } from "./block-shape";
import { ZIGZAG_TO_NATURAL } from "./zigzag";

/** The shape of a block by its definition, from all 64 coefficients. */
function shapeByDefinition(block: Int16Array): number {
  let shape = 0;
  for (let at = 1; at < 64; at += 1) {
    if (block[at] === 0) continue;
    shape |= 1 << (at >> 3);
    if (at >= 8) shape |= 256 << (at & 7);
  }
  return shape;
}

describe("the shape of a block of coefficients", () => {
  it("gives each zigzag index its natural position and the shape of that coefficient alone", () => {
    const places = Array.from(ZIGZAG_PLACE_AND_SHAPE, (entry) => entry & 63);
    expect(places).toEqual([...ZIGZAG_TO_NATURAL]);
    const differing: number[] = [];
    for (let k = 0; k < 64; k += 1) {
      const block = new Int16Array(64);
      block[ZIGZAG_TO_NATURAL[k]!] = 1;
      if (ZIGZAG_PLACE_AND_SHAPE[k]! >> 6 !== shapeByDefinition(block)) differing.push(k);
    }
    expect(differing).toEqual([]);
    // The first coefficient marks nothing; index 1 the first row; index 2 (natural 8) row 1 and column 0.
    expect([0, 1, 2].map((k) => ZIGZAG_PLACE_AND_SHAPE[k]! >> 6)).toEqual([0, 0b1, 0b1_0000_0010]);
  });

  it("reads a shape back from the coefficients, as noting each of them would give it", () => {
    let state = 5;
    const next = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0) >>> 8;
    const differing: number[] = [];
    const seen = new Set<number>();
    for (let trial = 0; trial < 640; trial += 1) {
      const last = trial % 64;
      const band = new Int16Array(192);
      for (let k = 1; k <= last; k += 1) if (next() % 4 === 0) band[64 + ZIGZAG_TO_NATURAL[k]!] = (next() % 9) - 4;
      if (last > 0) band[64 + ZIGZAG_TO_NATURAL[last]!] = -1;
      band[64] = next() % 3;
      const shape = blockShape(band, 64, last);
      seen.add(shape);
      if (shape !== shapeByDefinition(band.subarray(64, 128))) differing.push(trial);
    }
    expect(differing).toEqual([]);
    expect(seen.size).toBeGreaterThan(100);
  });

  it("reads nothing past the bound it is given, and marks every row and column of a block it knows nothing of", () => {
    const block = new Int16Array(64);
    block[24] = 50;
    // Natural 24 is zigzag index 9, the first of row 3: a bound of 8 leaves that row unread, a bound of 9 reads it.
    expect([blockShape(block, 0, 0), blockShape(block, 0, 8), blockShape(block, 0, 9)]).toEqual([0, 0, 0b1_0000_1000]);
    expect(SHAPE_UNKNOWN).toBe(0xffff);
    // Nothing is told of the size of the values of a block read back, or unknown: those bits lie above the marks.
    expect([SHAPE_UNKNOWN & ShapeBit.MARKS, SHAPE_UNKNOWN & (ShapeBit.RANGE_TOLD | ShapeBit.WIDE)]).toEqual([
      0xffff, 0,
    ]);
  });
});
