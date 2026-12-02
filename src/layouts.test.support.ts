/** The JPEG layouts the decoder's tests build (`jpeg-builder.test.support.ts`), shared by the tests and by the script
 *  that computed their libjpeg-turbo references: grey, YCbCr in each common sampling, RGB, CMYK, YCCK, restarts,
 *  non-interleaved scans, extended sequential (SOF1) and progressive frames. */

import {
  flatQuantTable,
  rampQuantTable,
  seededCoefficients,
  type BuiltComponent,
  type BuiltJpeg,
} from "./jpeg-builder.test.support";

export const TABLES = new Map([
  [0, rampQuantTable()],
  [1, flatQuantTable(3)],
]);

export const one = (id: number, h = 1, v = 1, tq = 0): BuiltComponent => ({ id, h, v, tq });

function spec(name: string, overrides: Partial<BuiltJpeg> & Pick<BuiltJpeg, "components">): [string, BuiltJpeg] {
  return [
    name,
    { width: 37, height: 21, quantTables: TABLES, coefficient: seededCoefficients(name.length), ...overrides },
  ];
}

const YCBCR_420 = [one(1, 2, 2), one(2, 1, 1, 1), one(3, 1, 1, 1)];

export const LAYOUTS: readonly [string, BuiltJpeg][] = [
  spec("grey", { components: [one(1)] }),
  spec("grey sampled 2x2", { components: [one(1, 2, 2)] }),
  spec("grey with restarts", { width: 32, height: 16, components: [one(1)], restartInterval: 2 }),
  spec("YCbCr 4:2:0", { components: YCBCR_420 }),
  spec("YCbCr 4:2:0 with restarts", { components: YCBCR_420, restartInterval: 3 }),
  spec("YCbCr 4:2:2", { width: 33, height: 17, components: [one(1, 2, 1), one(2), one(3)] }),
  spec("YCbCr 4:4:4", { components: [one(1), one(2), one(3)] }),
  spec("YCbCr 4:4:0", { width: 40, height: 24, components: [one(1, 1, 2), one(2, 1, 1, 1), one(3, 1, 1, 1)] }),
  spec("RGB, Adobe transform 0", { components: [one(1), one(2), one(3)], adobeTransform: 0 }),
  spec("YCbCr, Adobe transform 1", { components: [one(1), one(2), one(3)], adobeTransform: 1 }),
  spec("CMYK, Adobe transform 0", { components: [one(1), one(2), one(3), one(4)], adobeTransform: 0 }),
  spec("YCCK, Adobe transform 2", {
    components: [one(1), one(2), one(3), one(4)],
    adobeTransform: 2,
    restartInterval: 5,
  }),
  spec("YCCK 4:2:0", { components: [one(1, 2, 2), one(2), one(3), one(4, 2, 2)], adobeTransform: 2 }),
  spec("one scan per component", {
    width: 32,
    height: 16,
    components: [one(1), one(2, 1, 1, 1), one(3, 1, 1, 1)],
    scans: [[1], [2], [3]],
  }),
  spec("luma alone, then chroma interleaved", { width: 32, height: 16, components: YCBCR_420, scans: [[1], [2, 3]] }),
  spec("extended sequential (SOF1)", { components: [one(1), one(2), one(3)], frameMarker: 0xc1 }),
  spec("progressive grey", { components: [one(1)], progressive: true }),
  spec("progressive YCbCr 4:2:0 with restarts", { components: YCBCR_420, progressive: true, restartInterval: 3 }),
  spec("progressive YCCK", { components: [one(1), one(2), one(3), one(4)], adobeTransform: 2, progressive: true }),
];

/** The sizes each layout is decoded at: native; half rounded down (libjpeg's own half when the picture's sides are
 *  even, otherwise its half resampled); the three sizes libjpeg scales to, a half, a quarter and an eighth rounded up;
 *  and enlarged by half. Each size once. */
export function sizesOf(built: { width: number; height: number }): ({ width: number; height: number } | undefined)[] {
  const scaled = [2, 4, 8].map((by) => ({ width: Math.ceil(built.width / by), height: Math.ceil(built.height / by) }));
  const sizes = [
    { width: Math.max(1, built.width >> 1), height: Math.max(1, built.height >> 1) },
    ...scaled,
    { width: Math.round(built.width * 1.5), height: Math.round(built.height * 1.5) },
  ];
  const distinct = sizes.filter(
    (size, index) => sizes.findIndex((other) => other.width === size.width && other.height === size.height) === index,
  );
  return [undefined, ...distinct];
}
