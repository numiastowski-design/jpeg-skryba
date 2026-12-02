/** The memory shape of our decoder, by counting every typed array constructed during a decode:
 *  - when the first scan holds every component, the arrays are the output plus a band of one MCU row and a ring of two
 *    units of lines, not the coefficients nor the lines of the whole picture: on a built 512 x 256 YCbCr 4:4:4
 *    picture the output is 384 KB, the layout of jpeg-js (the decoder ours replaced) would add 768 KB of coefficients
 *    and 384 KB of lines. On the 8-megapixel CMYK picture of the corpus, peak resident memory went from 166-186 MB
 *    (jpeg-js) to 92-93 MB (ours), measured 01/12/2026;
 *  - a progressive frame keeps its coefficients until its last scan, in ONE array per component, not one small array
 *    per 8 x 8 block: per-block arrays cost an object header each, and jpeg-js's peaked near 490 MB for a 31 MB output
 *    on that 8-megapixel picture (01/12/2026). The count of arrays does not grow with the picture. */
import { afterEach, describe, expect, it } from "vitest";

import { decodeJpeg } from "./decode";
import { buildJpeg, rampQuantTable, seededCoefficients } from "./jpeg-builder.test.support";
import { one, TABLES } from "./layouts.test.support";

const ORIGINALS = { Uint8Array, Int16Array, Int32Array };

afterEach(() => Object.assign(globalThis, ORIGINALS));

/** Replaces the typed-array constructors by counting ones; returns the running count of bytes allocated, and of
 *  16- and 32-bit arrays constructed. */
function countTypedArrayBytes(): { bytes: number; arrays: number } {
  const counter = { bytes: 0, arrays: 0 };
  for (const [name, original] of Object.entries(ORIGINALS)) {
    const counting = new Proxy(original, {
      construct(target, args: unknown[]) {
        const made = Reflect.construct(target, args) as { byteLength: number };
        // A new buffer only: a view on an existing one (a `subarray`) allocates no samples.
        if (typeof args[0] !== "number") return made;
        // Coefficients and tables are 16- and 32-bit; samples (lines, output, scratch) are bytes.
        if (name !== "Uint8Array") counter.arrays += 1;
        counter.bytes += made.byteLength;
        return made;
      },
    });
    Object.assign(globalThis, { [name]: counting });
  }
  return counter;
}

describe("the memory of a baseline decode", () => {
  it("allocates the output and a few block rows, not the whole picture's coefficients or lines", () => {
    const jpeg = buildJpeg({
      width: 512,
      height: 256,
      components: [1, 2, 3].map((id) => ({ id, h: 1, v: 1, tq: 0 })),
      quantTables: new Map([[0, rampQuantTable()]]),
      coefficient: seededCoefficients(7),
    });
    const counter = countTypedArrayBytes();
    const raw = decodeJpeg(jpeg);
    Object.assign(globalThis, ORIGINALS);
    const output = raw.data.byteLength;
    expect(output).toBe(512 * 256 * 3);
    // Band: 3 x 64 blocks x 128 B = 24 KB; ring: 3 x 16 lines x 512 B = 24 KB; tables and scratch: a few KB.
    expect(counter.bytes - output).toBeLessThanOrEqual(64 * 1024);
  });

  it("keeps a progressive frame's coefficients in one array per component, whatever the picture's size", () => {
    const arraysFor = (width: number, height: number): number => {
      const jpeg = buildJpeg({
        width,
        height,
        components: [one(1, 2, 2), one(2, 1, 1, 1), one(3, 1, 1, 1)],
        quantTables: TABLES,
        coefficient: seededCoefficients(5),
        progressive: true,
      });
      const counter = countTypedArrayBytes();
      decodeJpeg(jpeg);
      Object.assign(globalThis, ORIGINALS);
      return counter.arrays;
    };
    // 64 x 48: 72 blocks; 512 x 384: 4 608 blocks. One array per block would add thousands. Counted: the 16- and
    // 32-bit arrays (coefficients, tables), not the byte arrays of samples.
    const small = arraysFor(64, 48);
    expect(arraysFor(512, 384)).toBe(small);
    expect(small).toBeLessThan(72);
  });
});
