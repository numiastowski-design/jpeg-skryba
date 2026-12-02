/** The colour conversions of the decoder's components, against values worked by hand from libjpeg's tables
 *  (`jdcolor.c`: `FIX(x) = (int)(x * 65536 + 0.5)`, a half added before an arithmetic shift) and against
 *  libjpeg-turbo's own output (`libjpeg-reference.test.support.ts` says how the reference was made): the RGB of every
 *  grey, YCbCr and RGB picture the tests read, and the CMYK of every YCCK one, byte for byte. */
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { convertJpegToCmyk, convertJpegToRgb, convertJpegToRgba } from "./colour";
import { decodeJpeg, type RawComponents } from "./decode";
import { JpegNotHandledError } from "./errors";
import { buildJpeg } from "./jpeg-builder.test.support";
import { LAYOUTS, sizesOf } from "./layouts.test.support";
import {
  FILE_REFERENCE,
  LAYOUT_REFERENCE,
  repositoryPath,
  sha256,
  sizeKey,
  type ReferenceHashes,
} from "./libjpeg-reference.test.support";

/** One pixel (or several) of raw components, as the decoder hands them. */
const raw = (
  samples: readonly number[],
  numComponents: number,
  flags: { transform?: boolean; ycck?: boolean } = {},
): RawComponents => ({
  width: samples.length / numComponents,
  height: 1,
  numComponents,
  transform: flags.transform ?? false,
  ycck: flags.ycck ?? false,
  data: Uint8Array.from(samples),
});

describe("YCbCr to RGB, libjpeg's fixed point", () => {
  it("converts a pixel and clamps it", () => {
    // R = 100 + ((91881 x 72 + 32768) >> 16) = 201; B = 100 + ((116130 x -68 + 32768) >> 16) = -20, clamped.
    expect([...convertJpegToRgb(raw([100, 60, 200], 3, { transform: true }))]).toEqual([201, 72, 0]);
  });

  it("rounds as libjpeg does, not as a floating-point conversion does", () => {
    // Green: (-22554 x 82 + 32768 + -46802 x -113) >> 16 = 3471966 >> 16 = 52, where the real value is 52.509.
    expect([...convertJpegToRgb(raw([0, 210, 15], 3, { transform: true }))]).toEqual([0, 52, 145]);
  });

  it("leaves neutral chroma alone at every level", () => {
    const levels = Array.from({ length: 256 }, (_, level) => level);
    const converted = convertJpegToRgb(
      raw(
        levels.flatMap((level) => [level, 128, 128]),
        3,
        { transform: true },
      ),
    );
    expect([...converted]).toEqual(levels.flatMap((level) => [level, level, level]));
  });
});

describe("the other conversions", () => {
  it("writes a grey sample three times", () => {
    expect([...convertJpegToRgb(raw([0, 77, 255], 1))]).toEqual([0, 0, 0, 77, 77, 77, 255, 255, 255]);
  });

  it("passes untransformed RGB through, in a new array", () => {
    const components = raw([1, 2, 3, 250, 251, 252], 3);
    const rgb = convertJpegToRgb(components);
    expect([...rgb]).toEqual([1, 2, 3, 250, 251, 252]);
    expect(rgb.buffer).not.toBe(components.data.buffer);
  });

  it("gives RGBA the same colours and an alpha of 255", () => {
    expect([...convertJpegToRgba(raw([0, 210, 15, 100, 60, 200], 3, { transform: true }))]).toEqual([
      0, 52, 145, 255, 201, 72, 0, 255,
    ]);
    expect([...convertJpegToRgba(raw([9], 1))]).toEqual([9, 9, 9, 255]);
    expect([...convertJpegToRgba(raw([1, 2, 3], 3))]).toEqual([1, 2, 3, 255]);
  });

  it("turns YCCK into CMYK: 255 less the RGB, clamped, K unchanged", () => {
    // C = 255 - (0 - 158) clamped to 255, M = 255 - 52 = 203, Y = 255 - 145 = 110.
    expect([...convertJpegToCmyk(raw([0, 210, 15, 42], 4, { transform: true, ycck: true }))]).toEqual([
      255, 203, 110, 42,
    ]);
  });

  it("passes CMYK through, in a new array", () => {
    const components = raw([10, 20, 30, 40], 4);
    const cmyk = convertJpegToCmyk(components);
    expect([...cmyk]).toEqual([10, 20, 30, 40]);
    expect(cmyk.buffer).not.toBe(components.data.buffer);
  });
});

describe("what the conversions refuse", () => {
  it("refuses, to RGB and RGBA, a component count other than one or three", () => {
    for (const count of [2, 4, 5]) {
      const components = raw(new Array<number>(count).fill(0), count);
      expect(() => convertJpegToRgb(components)).toThrow(new JpegNotHandledError("component-count"));
      expect(() => convertJpegToRgba(components)).toThrow(new JpegNotHandledError("component-count"));
    }
  });

  it("refuses, to CMYK, a component count other than four", () => {
    for (const count of [1, 2, 3]) {
      expect(() => convertJpegToCmyk(raw(new Array<number>(count).fill(0), count))).toThrow(
        new JpegNotHandledError("component-count"),
      );
    }
  });

  it("refuses components shorter than the size they state", () => {
    const short = { ...raw([1, 2, 3], 3), width: 2 };
    const message = "jpeg-skryba: data shorter than width × height × numComponents";
    expect(() => convertJpegToRgb(short)).toThrow(new RangeError(message));
    expect(() => convertJpegToRgba(short)).toThrow(new RangeError(message));
    expect(() => convertJpegToCmyk({ ...raw([1, 2, 3, 4], 4), height: 2 })).toThrow(new RangeError(message));
  });
});

const LIMITS = { maxResolutionInMP: 25, maxMemoryUsageInMB: 256 };

const sizeOf = (key: string): { width: number; height: number } | undefined => {
  if (key === "native") return undefined;
  const [width, height] = key.split("x").map(Number);
  return { width: width!, height: height! };
};

/** Each size of `reference` at which our conversion of `jpeg` differs from libjpeg-turbo's: the RGB for one or three
 *  components, the CMYK for four (the reference's `components` of a four-component picture are libjpeg's CMYK). */
function differences(name: string, jpeg: Uint8Array, reference: Readonly<Record<string, ReferenceHashes>>): string[] {
  const found: string[] = [];
  for (const [key, expected] of Object.entries(reference)) {
    const components = decodeJpeg(jpeg, { ...LIMITS, ...sizeOf(key) });
    if (components.numComponents === 4) {
      if (sha256(convertJpegToCmyk(components)) !== expected.components) found.push(`${name} at ${key}: CMYK`);
      continue;
    }
    const rgb = convertJpegToRgb(components);
    if (sha256(rgb) !== expected.rgb) found.push(`${name} at ${key}: RGB`);
    const rgba = convertJpegToRgba(components);
    const sameColours = rgba.every((value, index) =>
      index % 4 === 3 ? value === 255 : value === rgb[index - (index >> 2)],
    );
    if (!sameColours) found.push(`${name} at ${key}: RGBA`);
  }
  return found;
}

describe("our conversions give libjpeg-turbo's colours", () => {
  it("on every built layout, at each of its sizes", () => {
    const counts = new Set<string>();
    const found = LAYOUTS.flatMap(([name, built]) => {
      const reference = LAYOUT_REFERENCE[name] ?? {};
      expect(Object.keys(reference).sort()).toEqual(sizesOf(built).map(sizeKey).sort());
      counts.add(`${built.components.length}${built.adobeTransform === 0 ? " untransformed" : ""}`);
      return differences(name, buildJpeg(built), reference);
    });
    expect(found).toEqual([]);
    // Grey, YCbCr, RGB, CMYK and YCCK were all met.
    expect([...counts].sort()).toEqual(["1", "3", "3 untransformed", "4", "4 untransformed"]);
  });

  it("on the JPEG files of the repository", () => {
    const names = readdirSync(repositoryPath("fixtures")).filter((name) => /\.jpe?g$/iu.test(name));
    expect(names.length).toBeGreaterThanOrEqual(1);
    const found = names.flatMap((name) =>
      differences(
        name,
        new Uint8Array(readFileSync(repositoryPath(`fixtures/${name}`))),
        FILE_REFERENCE[`fixtures/${name}`] ?? {},
      ),
    );
    expect(found).toEqual([]);
  });
});
