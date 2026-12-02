/** The output of a decode at the picture's own size: a component at full resolution is transformed straight into
 *  the interleaved output, the blocks across the right and bottom edges cut; a subsampled one still goes through its
 *  lines. The blocks are flat: DC 8 gives 129, 16 gives 130, 24 gives 131, 32 gives 132
 *  (`inverse-dct-islow.test.ts`). */
import { describe, expect, it } from "vitest";

import { frameGeometry } from "./frame";
import { PictureOutput, type UnitMember } from "./picture-output";

const STEP_ONE = new Int32Array(64).fill(1);

/** A band of flat blocks, one per DC given. */
function bandOf(...dcs: number[]): Int16Array {
  const band = new Int16Array(64 * dcs.length);
  dcs.forEach((dc, block) => (band[64 * block] = dc));
  return band;
}

describe("the output of a decode", () => {
  it("writes a one-component picture block by block, the blocks across its edges cut to it", () => {
    // 10 by 10: two blocks by two, the second of each row and the second row two samples wide or high.
    const frame = frameGeometry({
      precision: 8,
      width: 10,
      height: 10,
      components: [{ id: 1, h: 1, v: 1, quantizationId: 0 }],
    });
    const output = new PictureOutput(frame, true, { width: 10, height: 10 });
    const member = (band: Int16Array): UnitMember => ({
      component: frame.components[0]!,
      index: 0,
      quantization: STEP_ONE,
      band,
    });
    output.writeUnit([member(bandOf(8, 16))], 0, true);
    output.writeUnit([member(bandOf(24, 32))], 1, true);
    const expected = Array.from({ length: 100 }, (_, at) => 129 + (at % 10 >= 8 ? 1 : 0) + (at >= 80 ? 2 : 0));
    expect([...output.finish()]).toEqual(expected);
  });

  it("interleaves a full-resolution component written in place with a subsampled one read from its lines", () => {
    // 20 by 8, the second component half as wide: three blocks then two per MCU row of two MCUs.
    const frame = frameGeometry({
      precision: 8,
      width: 20,
      height: 8,
      components: [
        { id: 1, h: 2, v: 1, quantizationId: 0 },
        { id: 2, h: 1, v: 1, quantizationId: 0 },
      ],
    });
    const output = new PictureOutput(frame, true, { width: 20, height: 8 });
    const members: UnitMember[] = [
      { component: frame.components[0]!, index: 0, quantization: STEP_ONE, band: bandOf(8, 16, 24, 32) },
      { component: frame.components[1]!, index: 1, quantization: STEP_ONE, band: bandOf(32, 32) },
    ];
    output.writeUnit(members, 0, false);
    const data = output.finish();
    // Row 3: the first component's blocks change every 8 samples (the third is cut at 20); the second is flat.
    const row = [...data.subarray(3 * 40, 4 * 40)];
    expect(row.filter((_, at) => at % 2 === 0)).toEqual(Array.from({ length: 20 }, (_, x) => 129 + Math.floor(x / 8)));
    expect(row.filter((_, at) => at % 2 === 1)).toEqual(Array.from({ length: 20 }, () => 132));
  });
});
