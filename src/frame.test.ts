/** The block geometry of a frame (T.81 A.2), counted as jpeg-js counts it. */
import { describe, expect, it } from "vitest";

import { frameGeometry } from "./frame";

describe("the block geometry of a frame", () => {
  it("counts the MCUs and each component's blocks of a 64 x 48 YCbCr 4:2:0 frame", () => {
    const frame = frameGeometry({
      precision: 8,
      width: 64,
      height: 48,
      components: [
        { id: 1, h: 2, v: 2, quantizationId: 0 },
        { id: 2, h: 1, v: 1, quantizationId: 1 },
        { id: 3, h: 1, v: 1, quantizationId: 1 },
      ],
    });
    expect([frame.maxH, frame.maxV, frame.mcusPerLine, frame.mcusPerColumn]).toEqual([2, 2, 4, 3]);
    expect(
      frame.components.map((c) => [c.blocksPerLine, c.blocksPerColumn, c.blocksPerLineForMcu, c.blocksPerColumnForMcu]),
    ).toEqual([
      [8, 6, 8, 6],
      [4, 3, 4, 3],
      [4, 3, 4, 3],
    ]);
  });

  it("pads the MCU grid past the picture: 17 x 9 in 4:2:0", () => {
    const frame = frameGeometry({
      precision: 8,
      width: 17,
      height: 9,
      components: [
        { id: 1, h: 2, v: 2, quantizationId: 0 },
        { id: 2, h: 1, v: 1, quantizationId: 1 },
      ],
    });
    expect([frame.mcusPerLine, frame.mcusPerColumn]).toEqual([2, 1]);
    // Luma: ceil(17 / 8) = 3 blocks per line, 4 in the MCU grid; chroma: ceil(3 x 1 / 2) = 2.
    expect(
      frame.components.map((c) => [c.blocksPerLine, c.blocksPerColumn, c.blocksPerLineForMcu, c.blocksPerColumnForMcu]),
    ).toEqual([
      [3, 2, 4, 2],
      [2, 1, 2, 1],
    ]);
  });
});
