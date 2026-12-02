/** A JPEG decoded straight to RGB or RGBA: the same bytes as its components decoded, then converted
 *  (`convertJpegToRgb`, `convertJpegToRgba`), which the tests of `colour.test.ts` hold to libjpeg-turbo's; in one
 *  buffer, the conversion done on the rows as they are completed; the same refusals. */
import { afterEach, describe, expect, it } from "vitest";

import { convertJpegToRgb, convertJpegToRgba } from "./colour";
import { decodeJpeg } from "./decode";
import { decodeJpegToRgb, decodeJpegToRgba } from "./decode-pixels";
import { JpegDataError, JpegNotHandledError } from "./errors";
import { buildJpeg, rampQuantTable, seededCoefficients } from "./jpeg-builder.test.support";
import { LAYOUTS, one, sizesOf, TABLES } from "./layouts.test.support";
import { LAYOUT_REFERENCE, sha256, sizeKey } from "./libjpeg-reference.test.support";

/** What differs between the direct decoding of `jpeg` and its components converted, at one size. */
function differences(jpeg: Uint8Array, size: { width: number; height: number } | undefined): string[] {
  const raw = decodeJpeg(jpeg, { ...size });
  const rgb = decodeJpegToRgb(jpeg, { ...size });
  const rgba = decodeJpegToRgba(jpeg, { ...size });
  const found: string[] = [];
  if (rgb.width !== raw.width || rgb.height !== raw.height) found.push("RGB size");
  if (rgba.width !== raw.width || rgba.height !== raw.height) found.push("RGBA size");
  if (Buffer.compare(rgb.data, convertJpegToRgb(raw)) !== 0) found.push("RGB");
  if (Buffer.compare(rgba.data, convertJpegToRgba(raw)) !== 0) found.push("RGBA");
  return found;
}

describe("a JPEG decoded straight to RGB or RGBA", () => {
  const colour = LAYOUTS.filter(([, built]) => built.components.length !== 4);

  it("covers grey, YCbCr in each sampling, untransformed RGB, restarts, split scans and progressive frames", () => {
    expect(colour.length).toBe(LAYOUTS.length - 4);
    expect(colour.some(([, built]) => built.progressive)).toBe(true);
    expect(colour.some(([, built]) => built.scans !== undefined)).toBe(true);
    expect(colour.some(([, built]) => built.adobeTransform === 0)).toBe(true);
  });

  it.each(colour)("%s: the bytes of its components converted, at each of its sizes", (name, built) => {
    const jpeg = buildJpeg(built);
    for (const size of sizesOf(built)) {
      expect(differences(jpeg, size), sizeKey(size)).toEqual([]);
      // And libjpeg-turbo's own RGB, read here too so that this file stands without the conversion's tests.
      expect(sha256(decodeJpegToRgb(jpeg, { ...size }).data), sizeKey(size)).toBe(
        LAYOUT_REFERENCE[name]?.[sizeKey(size)]?.rgb,
      );
    }
  });

  it("follows the colorTransform option for three components without an Adobe marker", () => {
    const jpeg = buildJpeg(LAYOUTS.find(([name]) => name === "YCbCr 4:4:4")![1]);
    const raw = decodeJpeg(jpeg, { colorTransform: false });
    expect(Buffer.compare(decodeJpegToRgb(jpeg, { colorTransform: false }).data, raw.data)).toBe(0);
    expect(Buffer.compare(decodeJpegToRgb(jpeg).data, raw.data)).not.toBe(0);
  });

  it("gives the same bytes when an Adobe marker after the scan changes what the components are", () => {
    // The last Adobe marker decides the transform, wherever it stands: here it comes when the rows are already
    // written, and says the three components are RGB.
    const built = buildJpeg(LAYOUTS.find(([name]) => name === "YCbCr 4:2:0")![1]);
    const adobe = [0xff, 0xee, 0, 14, 0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0];
    const jpeg = Uint8Array.from([...built.subarray(0, built.length - 2), ...adobe, 0xff, 0xd9]);
    expect(decodeJpeg(built).transform).toBe(true);
    expect(decodeJpeg(jpeg).transform).toBe(false);
    expect(differences(jpeg, undefined)).toEqual([]);
    expect(differences(jpeg, { width: 18, height: 10 })).toEqual([]);
  });
});

describe("what the direct decoding refuses", () => {
  const base = { width: 16, height: 16, quantTables: TABLES, coefficient: seededCoefficients(9) };

  it("refuses two components, and four: they have no RGB reading here", () => {
    const two = buildJpeg({ ...base, components: [one(1), one(2, 1, 1, 1)] });
    const four = buildJpeg({ ...base, components: [one(1), one(2), one(3), one(4)], adobeTransform: 0 });
    for (const jpeg of [two, four]) {
      expect(() => decodeJpegToRgb(jpeg)).toThrow(new JpegNotHandledError("component-count"));
      expect(() => decodeJpegToRgba(jpeg)).toThrow(new JpegNotHandledError("component-count"));
    }
  });

  it("refuses what the decoder refuses, with its limits", () => {
    const jpeg = buildJpeg({ ...base, width: 1200, height: 1000, components: [one(1)], coefficient: () => 0 });
    expect(() => decodeJpegToRgba(jpeg, { maxResolutionInMP: 1 })).toThrow(new JpegDataError("resolution-limit"));
    expect(decodeJpegToRgba(jpeg, { maxResolutionInMP: 2 }).data.length).toBe(1200 * 1000 * 4);
    expect(() => decodeJpegToRgb(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toThrow(
      new JpegDataError("start-of-image"),
    );
  });

  it("counts its output, four bytes per pixel for RGBA, in the memory budget", () => {
    // 512 x 512 grey: 512 KB of blocks counted at the frame, 256 KB of lines, then the output: 256 KB of components,
    // 1 MB of RGBA.
    const jpeg = buildJpeg({ ...base, width: 512, height: 512, components: [one(1)], coefficient: () => 0 });
    expect(decodeJpeg(jpeg, { maxMemoryUsageInMB: 1.5 }).width).toBe(512);
    expect(() => decodeJpegToRgba(jpeg, { maxMemoryUsageInMB: 1.5 })).toThrow(new JpegDataError("memory-limit"));
    expect(decodeJpegToRgba(jpeg, { maxMemoryUsageInMB: 2 }).width).toBe(512);
  });
});

const ORIGINALS = { Uint8Array, Int16Array, Int32Array };

afterEach(() => Object.assign(globalThis, ORIGINALS));

/** The bytes of the typed arrays constructed while `run` runs (views on an existing buffer left out). */
function bytesAllocatedBy(run: () => void): number {
  let bytes = 0;
  for (const [name, original] of Object.entries(ORIGINALS)) {
    const counting = new Proxy(original, {
      construct(target, args: unknown[]) {
        const made = Reflect.construct(target, args) as { byteLength: number };
        if (typeof args[0] === "number") bytes += made.byteLength;
        return made;
      },
    });
    Object.assign(globalThis, { [name]: counting });
  }
  try {
    run();
  } finally {
    Object.assign(globalThis, ORIGINALS);
  }
  return bytes;
}

describe("the memory of a direct decoding", () => {
  it.each([
    ["4:4:4", [one(1), one(2), one(3)]],
    ["4:2:0", [one(1, 2, 2), one(2), one(3)]],
    ["grey", [one(1)]],
  ] as const)("%s: one buffer of pixels, no buffer of components beside it", (_, components) => {
    const jpeg = buildJpeg({
      width: 512,
      height: 256,
      components: [...components],
      quantTables: new Map([[0, rampQuantTable()]]),
      coefficient: seededCoefficients(7),
    });
    const pixels = 512 * 256;
    const raw = bytesAllocatedBy(() => decodeJpeg(jpeg)) - pixels * components.length;
    // Beside its output, the direct decoding allocates what the decoding of the components does (a band, a ring of
    // lines, tables), within 1 KB: nothing that grows with the picture.
    expect(bytesAllocatedBy(() => decodeJpegToRgba(jpeg)) - pixels * 4 - raw).toBeLessThanOrEqual(1024);
    expect(bytesAllocatedBy(() => decodeJpegToRgb(jpeg)) - pixels * 3 - raw).toBeLessThanOrEqual(1024);
    expect(raw).toBeLessThanOrEqual(128 * 1024);
  });
});
