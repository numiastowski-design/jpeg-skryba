/** The hand-over of a progressive picture's blocks to the transform: each block dequantized as far as the transform
 *  reads it, and its shape read in the same pass. */
import { describe, expect, it } from "vitest";

import { blockShape, ShapeBit } from "./block-shape";
import { IntLines } from "./inverse-dct-islow";
import { dequantizeShaped } from "./progressive-picture";
import { ZIGZAG_TO_NATURAL } from "./zigzag";

/** A value no dequantized coefficient of these tests gives: what the band held before. */
const STALE = 7_777_777;

/** The bound of the transform's 32-bit lines, as a plain number. */
const LIMIT: number = IntLines.LIMIT;

/** Blocks with a bound `last` on their last coefficient, a few coefficients set under it, at offset 64 of a band. */
function* blocks(count: number, scale: number): Generator<{ band: Int16Array; last: number }> {
  let state = 11;
  const next = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0) >>> 8;
  for (let trial = 0; trial < count; trial += 1) {
    const last = trial % 64;
    const band = new Int16Array(192);
    for (let k = 1; k <= last; k += 1)
      if (next() % 4 === 0) band[64 + ZIGZAG_TO_NATURAL[k]!] = ((next() % 9) - 4) * scale;
    band[64] = (next() % 5) - 2;
    yield { band, last };
  }
}

describe("a block of a progressive picture, dequantized with its shape read in the same pass", () => {
  const steps = Int32Array.from({ length: 64 }, (_, i) => 1 + ((i * 7) % 23));

  it("returns the marks the coefficients give, and writes each value the transform reads of that shape", () => {
    const differing: string[] = [];
    const kinds = new Set<string>();
    for (const scale of [1, 300]) {
      let trial = 0;
      for (const { band, last } of blocks(640, scale)) {
        const values = new Int32Array(192).fill(STALE);
        const shape = dequantizeShaped(band, 64, last, steps, values, 64);
        const marks = blockShape(band, 64, last);
        // What the transform reads: the first value; the first row when it is marked; every row when one under it is.
        const read = marks === 0 ? 1 : (marks & ShapeBit.ROWS_UNDER_FIRST) === 0 ? 8 : 64;
        const expected = Array.from({ length: read }, (_, i) => band[64 + i]! * steps[i]!);
        const wide = expected.some((value) => value < -LIMIT || value >= LIMIT);
        const range = read < 64 ? 0 : ShapeBit.RANGE_TOLD | (wide ? ShapeBit.WIDE : 0);
        kinds.add(`${read}${wide ? " wide" : ""}`);
        const written = Array.from(values.subarray(64, 64 + read));
        const outside = [...values.subarray(0, 64), ...values.subarray(128)].some((value) => value !== STALE);
        if (shape !== (marks | range) || written.join() !== expected.join() || outside)
          differing.push(`scale ${scale} trial ${trial}`);
        trial += 1;
      }
    }
    expect(differing).toEqual([]);
    expect([...kinds].sort()).toEqual(["1", "64", "64 wide", "8", "8 wide"]);
  });

  it("reads nothing past the bound it is given", () => {
    const band = new Int16Array(64);
    band[24] = 50;
    // Natural 24 is zigzag index 9, the first of row 3: a bound of 8 leaves that row unread, a bound of 9 reads it.
    const shapes = [0, 8, 9].map((last) => dequantizeShaped(band, 0, last, steps, new Int32Array(64), 0));
    expect(shapes).toEqual([0, 0, 0b1_0000_1000 | ShapeBit.RANGE_TOLD]);
  });
});
