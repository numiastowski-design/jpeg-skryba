/** The "fancy" upsampling of a component subsampled by two (libjpeg-turbo's `h2v1_fancy_upsample`,
 *  `h2v2_fancy_upsample` and `h1v2_fancy_upsample`, jdsample.c): a triangle filter, 3/4 of the nearer sample and 1/4 of the
 *  farther, with libjpeg's alternating rounding. Values worked by hand from those formulas. */
import { describe, expect, it } from "vitest";

import { ComponentLines } from "./component-lines";
import { UpsampledLines, upsampleH2, upsampleV2 } from "./fancy-upsampling";

describe("the fancy upsampling of a component", () => {
  it("doubles a line horizontally: the edges kept, the inside 3/4 nearer + 1/4 farther (h2v1)", () => {
    const out = new Uint8Array(6);
    upsampleH2(Uint8Array.from([0, 100, 200]), 0, undefined, 0, 3, out, 6);
    // 0; (3*0 + 100 + 2) >> 2 = 25; (3*100 + 0 + 1) >> 2 = 75; (3*100 + 200 + 2) >> 2 = 125;
    // (3*200 + 100 + 1) >> 2 = 175; 200.
    expect([...out]).toEqual([0, 25, 75, 125, 175, 200]);
  });

  it("blends the nearer neighbour line in when doubling vertically too (h2v2)", () => {
    const out = new Uint8Array(4);
    const lines = Uint8Array.from([100, 100, 0, 0]);
    upsampleH2(lines, 0, lines, 2, 2, out, 4);
    // Column sums 3*100 + 0 = 300 each: (300*4 + 8) >> 4 = 75; (300*3 + 300 + 7) >> 4 = 75; ...; (300*4 + 7) >> 4 = 75.
    expect([...out]).toEqual([75, 75, 75, 75]);
  });

  it("writes only the output width asked for", () => {
    const out = new Uint8Array(5).fill(9);
    upsampleH2(Uint8Array.from([0, 100, 200]), 0, undefined, 0, 3, out, 5);
    expect([...out]).toEqual([0, 25, 75, 125, 175]);
  });

  it("blends the nearer neighbour line in when doubling vertically only (h1v2), +1 above and +2 below", () => {
    const lines = Uint8Array.from([100, 40, 0, 80]);
    const out = new Uint8Array(2);
    // Upper output line of row 1, its neighbour row 0: (3*0 + 100 + 1) >> 2 = 25; (3*80 + 40 + 1) >> 2 = 70.
    upsampleV2(lines, 2, lines, 0, 2, out, 1);
    expect([...out]).toEqual([25, 70]);
    // Lower output line of row 0, its neighbour row 1: (3*100 + 0 + 2) >> 2 = 75; (3*40 + 80 + 2) >> 2 = 50.
    upsampleV2(lines, 0, lines, 2, 2, out, 2);
    expect([...out]).toEqual([75, 50]);
  });

  it("writes a line a step apart from a start, leaving the samples between alone (h2v1, h2v2, h1v2)", () => {
    const out = new Uint8Array(13).fill(9);
    upsampleH2(Uint8Array.from([0, 100, 200]), 0, undefined, 0, 3, out, 4, 1, 3);
    expect([...out]).toEqual([9, 0, 9, 9, 25, 9, 9, 75, 9, 9, 125, 9, 9]);
    const lines = Uint8Array.from([100, 100, 0, 0]);
    out.fill(9);
    upsampleH2(lines, 0, lines, 2, 2, out, 4, 2, 2);
    expect([...out.subarray(0, 9)]).toEqual([9, 9, 75, 9, 75, 9, 75, 9, 75]);
    out.fill(9);
    upsampleV2(Uint8Array.from([100, 40, 0, 80]), 2, Uint8Array.from([100, 40]), 0, 2, out, 1, 1, 4);
    expect([...out.subarray(0, 7)]).toEqual([9, 25, 9, 9, 9, 70, 9]);
  });

  it("writes a full-resolution line of a component straight among the samples of an output", () => {
    // One block of a component half as wide as an 8-sample picture: its first line 0, 100, 200, 200...
    const component = {
      id: 2,
      h: 1,
      v: 1,
      quantizationId: 0,
      blocksPerLine: 1,
      blocksPerColumn: 1,
      blocksPerLineForMcu: 1,
      blocksPerColumnForMcu: 1,
    };
    const source = ComponentLines.plane(component);
    source.lines.set([0, 100, 200, 200]);
    source.written = 8;
    const upsampled = new UpsampledLines(source, 8, 4, 8, false);
    const expected = [...upsampled.lines.subarray(upsampled.offsetOf(0), upsampled.offsetOf(0) + 8)];
    expect(expected.slice(0, 4)).toEqual([0, 25, 75, 125]);
    const out = new Uint8Array(16).fill(9);
    new UpsampledLines(source, 8, 4, 8, false).writeInto(0, out, 1, 2);
    expect([...out]).toEqual(expected.flatMap((sample) => [9, sample]));
  });
});
