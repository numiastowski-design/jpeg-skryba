/** A region of a picture decoded alone: its bytes are those of the same rectangle of the whole decode, for every
 *  layout the tests build, at every size they read it at, whatever the rectangle. That the blocks outside it are not
 *  transformed is held where it is decided (`component-lines.test.ts`). */
import { describe, expect, it } from "vitest";

import { decodeJpeg, type JpegDecodeOptions } from "./decode";
import { decodeJpegToRgb, decodeJpegToRgba } from "./decode-pixels";
import { JpegNotHandledError } from "./errors";
import { buildJpeg, seededCoefficients } from "./jpeg-builder.test.support";
import { LAYOUTS, one, sizesOf, TABLES } from "./layouts.test.support";

interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The rectangle `region` of a picture of `width` pixels of `step` bytes. */
const crop = (data: Uint8Array, width: number, step: number, region: Region): Uint8Array => {
  const out = new Uint8Array(region.width * region.height * step);
  for (let row = 0; row < region.height; row += 1) {
    const from = ((region.y + row) * width + region.x) * step;
    out.set(data.subarray(from, from + region.width * step), row * region.width * step);
  }
  return out;
};

/** Rectangles of a picture: the whole, one pixel in each corner, a row, a column, and seeded ones of every size. */
const regionsOf = (width: number, height: number, seed: number): Region[] => {
  const regions: Region[] = [
    { x: 0, y: 0, width, height },
    { x: 0, y: 0, width: 1, height: 1 },
    { x: width - 1, y: height - 1, width: 1, height: 1 },
    { x: 0, y: height >> 1, width, height: 1 },
    { x: width >> 1, y: 0, width: 1, height },
  ];
  let state = seed >>> 0;
  const next = (below: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % below;
  };
  for (let i = 0; i < 12; i += 1) {
    const x = next(width);
    const y = next(height);
    regions.push({ x, y, width: 1 + next(width - x), height: 1 + next(height - y) });
  }
  return regions;
};

describe("a region decoded alone", () => {
  it.each(LAYOUTS)("%s: the bytes of that rectangle of the whole decode, at each size", (name, built) => {
    const jpeg = buildJpeg(built);
    const differing: string[] = [];
    for (const size of sizesOf(built)) {
      const whole = decodeJpeg(jpeg, { ...size });
      for (const region of regionsOf(whole.width, whole.height, name.length + whole.width)) {
        const part = decodeJpeg(jpeg, { ...size, region });
        const label = `${whole.width}x${whole.height} ${JSON.stringify(region)}`;
        expect([part.width, part.height, part.numComponents, part.transform, part.ycck], label).toEqual([
          region.width,
          region.height,
          whole.numComponents,
          whole.transform,
          whole.ycck,
        ]);
        if (Buffer.compare(part.data, crop(whole.data, whole.width, whole.numComponents, region)) !== 0)
          differing.push(label);
      }
    }
    expect(differing).toEqual([]);
  });

  it("straight to RGB and RGBA: the same rectangle of the whole picture's pixels", () => {
    const differing: string[] = [];
    for (const [name, built] of LAYOUTS.filter(([, layout]) => layout.components.length !== 4)) {
      const jpeg = buildJpeg(built);
      for (const size of sizesOf(built)) {
        const rgb = decodeJpegToRgb(jpeg, { ...size });
        const rgba = decodeJpegToRgba(jpeg, { ...size });
        for (const region of regionsOf(rgb.width, rgb.height, name.length)) {
          const options: JpegDecodeOptions = { ...size, region };
          const sameRgb = Buffer.compare(decodeJpegToRgb(jpeg, options).data, crop(rgb.data, rgb.width, 3, region));
          const sameRgba = Buffer.compare(decodeJpegToRgba(jpeg, options).data, crop(rgba.data, rgba.width, 4, region));
          if (sameRgb !== 0 || sameRgba !== 0)
            differing.push(`${name} ${rgb.width}x${rgb.height} ${JSON.stringify(region)}`);
        }
      }
    }
    expect(differing).toEqual([]);
  });

  it("is not vacuous: a region differs from the same-sized top-left corner", () => {
    const jpeg = buildJpeg(LAYOUTS.find(([name]) => name === "YCbCr 4:2:0")![1]);
    const corner = decodeJpeg(jpeg, { region: { x: 0, y: 0, width: 9, height: 7 } });
    const inside = decodeJpeg(jpeg, { region: { x: 20, y: 11, width: 9, height: 7 } });
    expect(Buffer.compare(corner.data, inside.data)).not.toBe(0);
  });

  it("counts its own bytes in the memory limit, not the whole picture's output", () => {
    const base = { quantTables: TABLES, coefficient: seededCoefficients(9), components: [one(1)] };
    const jpeg = buildJpeg({ ...base, width: 512, height: 512, coefficient: () => 0 });
    // The whole picture passes 1 MB (`decode.test.ts`); without its 256 KB of output it does not.
    expect(() => decodeJpeg(jpeg, { maxMemoryUsageInMB: 1 })).toThrow();
    expect(decodeJpeg(jpeg, { maxMemoryUsageInMB: 1, region: { x: 8, y: 8, width: 16, height: 16 } }).width).toBe(16);
  });

  it.each([
    ["past the right edge", { x: 30, y: 0, width: 8, height: 4 }],
    ["past the bottom edge", { x: 0, y: 20, width: 4, height: 2 }],
    ["an empty width", { x: 0, y: 0, width: 0, height: 4 }],
    ["a negative origin", { x: -1, y: 0, width: 4, height: 4 }],
    ["a fractional side", { x: 0, y: 0, width: 4.5, height: 4 }],
  ])("refuses a region that is not a rectangle of the output: %s", (_, region) => {
    const jpeg = buildJpeg(LAYOUTS.find(([name]) => name === "grey")![1]);
    expect(() => decodeJpeg(jpeg, { region })).toThrow(new JpegNotHandledError("output-size"));
  });

  it("is a rectangle of the size asked for, not of the picture's own", () => {
    const jpeg = buildJpeg(LAYOUTS.find(([name]) => name === "grey")![1]);
    // The picture is 37 x 21: at 19 x 11 a region reaching column 20 is outside.
    expect(decodeJpeg(jpeg, { region: { x: 16, y: 0, width: 8, height: 4 } }).width).toBe(8);
    expect(() => decodeJpeg(jpeg, { width: 19, height: 11, region: { x: 16, y: 0, width: 8, height: 4 } })).toThrow(
      new JpegNotHandledError("output-size"),
    );
  });
});
