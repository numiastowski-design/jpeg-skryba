/** Our JPEG decoder against libjpeg-turbo on JPEGs built here (`layouts.test.support.ts`): every layout gives
 *  libjpeg-turbo's components, byte for byte, at the native size and resampled (`libjpeg-reference.test.support.ts`
 *  says how the reference was made), with the flags the layout declares. Every stream it does not take is refused by
 *  our own error: there is no other decoder behind it. */
import { describe, expect, it } from "vitest";

import { decodeJpeg } from "./decode";
import { JpegDataError, JpegNotHandledError } from "./errors";
import { buildJpeg, seededCoefficients } from "./jpeg-builder.test.support";
import { LAYOUTS, one, sizesOf, TABLES } from "./layouts.test.support";
import { comparableComponents, LAYOUT_REFERENCE, sha256, sizeKey } from "./libjpeg-reference.test.support";

describe("our decoder gives libjpeg-turbo's components", () => {
  it.each(LAYOUTS)("%s", (name, built) => {
    const bytes = buildJpeg(built);
    const count = built.components.length;
    // The flags as the layout declares them: the Adobe marker's code, or YCbCr for three components without one.
    const transform = built.adobeTransform === undefined ? count === 3 : built.adobeTransform !== 0;
    for (const size of sizesOf(built)) {
      const raw = decodeJpeg(bytes, { ...size });
      expect([sizeKey(size ?? { width: raw.width, height: raw.height }), raw.numComponents]).toEqual([
        sizeKey(size ?? built),
        count,
      ]);
      expect([raw.transform, raw.ycck]).toEqual([transform, count === 4 && transform]);
      expect(sha256(comparableComponents(raw)), `components at ${sizeKey(size)}`).toBe(
        LAYOUT_REFERENCE[name]?.[sizeKey(size)]?.components,
      );
    }
  });

  it("follows the colorTransform option for three components without an Adobe marker", () => {
    const bytes = buildJpeg(LAYOUTS.find(([name]) => name === "YCbCr 4:4:4")![1]);
    expect(decodeJpeg(bytes, { colorTransform: true }).transform).toBe(true);
    expect(decodeJpeg(bytes, { colorTransform: false }).transform).toBe(false);
  });

  it("decodes two components too (no reference: Pillow does not open such a JPEG)", () => {
    const bytes = buildJpeg({
      width: 37,
      height: 21,
      quantTables: TABLES,
      coefficient: seededCoefficients(14),
      components: [one(1), one(2, 1, 1, 1)],
    });
    const raw = decodeJpeg(bytes);
    expect([raw.width, raw.height, raw.numComponents, raw.transform, raw.data.length]).toEqual([
      37,
      21,
      2,
      false,
      37 * 21 * 2,
    ]);
  });
});

describe("what our decoder does not take, it refuses by its own error", () => {
  const base = { width: 16, height: 16, quantTables: TABLES, coefficient: seededCoefficients(9) };

  it.each([
    ["arithmetic coding (SOF9)", { ...base, components: [one(1)], frameMarker: 0xc9 }, "frame-type"],
    ["lossless (SOF3)", { ...base, components: [one(1)], frameMarker: 0xc3 }, "frame-type"],
    ["hierarchical (SOF5)", { ...base, components: [one(1)], frameMarker: 0xc5 }, "frame-type"],
    ["12-bit precision", { ...base, components: [one(1)], precision: 12 }, "precision"],
    [
      "five components",
      { ...base, components: [one(1), one(2), one(3), one(4), one(5)], adobeTransform: 0 },
      "component-count",
    ],
    [
      "four components without an Adobe marker",
      { ...base, components: [one(1), one(2), one(3), one(4)] },
      "adobe-marker-missing",
    ],
  ] as const)("%s", (_, built, reason) => {
    expect(() => decodeJpeg(buildJpeg(built))).toThrow(new JpegNotHandledError(reason));
  });

  it("refuses a frame above the resolution limit", () => {
    const bytes = buildJpeg({ ...base, width: 1200, height: 1000, components: [one(1)], coefficient: () => 0 });
    expect(() => decodeJpeg(bytes, { maxResolutionInMP: 1 })).toThrow(new JpegDataError("resolution-limit"));
    expect(decodeJpeg(bytes, { maxResolutionInMP: 2 }).width).toBe(1200);
  });

  it("refuses at the memory budget, counted as jpeg-js counted it", () => {
    // 128 bytes per block, 1 byte per decoded sample, 1 per output byte, and the tables: for a 512 x 512 grey picture
    // 512 + 256 + 256 KB plus the tables, just above 1 MB. A 2 MB budget passes.
    const bytes = buildJpeg({ ...base, width: 512, height: 512, components: [one(1)], coefficient: () => 0 });
    expect(() => decodeJpeg(bytes, { maxMemoryUsageInMB: 1 })).toThrow(new JpegDataError("memory-limit"));
    expect(decodeJpeg(bytes, { maxMemoryUsageInMB: 2 }).width).toBe(512);
  });

  it("refuses a stream cut inside its scan", () => {
    const bytes = buildJpeg({ ...base, components: [one(1), one(2), one(3)] });
    expect(() => decodeJpeg(bytes.subarray(0, bytes.length - 20))).toThrow(JpegDataError);
  });

  it("refuses bytes that are not a JPEG", () => {
    expect(() => decodeJpeg(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toThrow(new JpegDataError("start-of-image"));
  });
});
