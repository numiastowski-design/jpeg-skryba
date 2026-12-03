/** The encoder: the frame it declares, its bytes, which are libjpeg-turbo's for the same pixels, quality and choice of
 *  tables (pinned case by case, `fixtures/encoder-reference.json`), what libjpeg-turbo reads of them (the same file:
 *  our decoder and conversion give its RGB, byte for byte), its per-image Huffman tables, the end of its
 *  entropy-coded segment, and what it refuses.
 *  HOW THE REFERENCE WAS MADE (2026-12-02, Pillow 12.3.0 over libjpeg-turbo 3.1.4.1, a scratch script, not kept; the
 *  same file with `JSIMD_FORCENONE=1` and without): the RGB of each case of `ENCODER_CASES` was saved by Pillow,
 *  `Image.save(quality=…, subsampling=2, optimize=…)`, `optimize` true unless the case asks for the example tables;
 *  `jpeg` is the sha256 of that file, `rgb` the sha256 of `Image.open(file).tobytes()` (mode RGB). */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { convertJpegToRgb, convertJpegToRgba } from "./colour";
import { decodeJpeg } from "./decode";
import { encodeJpegRgba } from "./encode";
import { huffmanProblem } from "./huffman-check.test.support";
import type { JpegRgbaImage } from "./image";
import { ENCODER_CASES, rgbaGradient, rgbaNoise, rgbaUniform } from "./pictures.test.support";

const here = dirname(fileURLToPath(import.meta.url));

const REFERENCE = JSON.parse(readFileSync(join(here, "..", "fixtures", "encoder-reference.json"), "utf8")) as Readonly<
  Record<string, { readonly jpeg: string; readonly rgb: string }>
>;

const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** Our own reading of a JPEG, as RGBA. */
const decodeRgba = (jpeg: Uint8Array): JpegRgbaImage => {
  const raw = decodeJpeg(jpeg);
  return { width: raw.width, height: raw.height, data: convertJpegToRgba(raw) };
};

/** Starting value to calibrate, measured 06/10/2026 (mean absolute error per channel, 0..255 scale): a ramp in each
 *  channel, quality 90; measured 0 (1×1), 3.79 (15×17), 4.07 (16×16), 6.23 (17×9), 0.80 (257×131): chroma averaged
 *  over 2×2 pixels loses most where the ramp steps fastest (a 16-pixel ramp steps 16 levels per pixel). */
const MAE_GRADIENT = 6.5;

/** Mean absolute error per channel (R, G, B; alpha ignored) between two pictures of the same size. */
const meanAbsoluteError = (a: JpegRgbaImage, b: JpegRgbaImage): number => {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let sum = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    sum +=
      Math.abs(a.data[i]! - b.data[i]!) +
      Math.abs(a.data[i + 1]! - b.data[i + 1]!) +
      Math.abs(a.data[i + 2]! - b.data[i + 2]!);
  }
  return sum / (a.width * a.height * 3);
};

const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(RangeError);
    return (e as Error).message;
  }
  throw new Error("expected a refusal");
};

/** Offset of the first marker `marker` (second byte) among the header segments, before the entropy-coded data. */
const segmentAt = (jpeg: Uint8Array, marker: number): number => {
  for (let i = 2; i < jpeg.length - 1;) {
    expect(jpeg[i]).toBe(0xff);
    if (jpeg[i + 1] === marker) return i;
    i += 2 + ((jpeg[i + 2]! << 8) | jpeg[i + 3]!);
  }
  throw new Error(`marker ${marker.toString(16)} not found`);
};

describe("encodeJpegRgba — 4:2:0 frame (T.81 A.1.1, A.2.3)", () => {
  it("declares Y 2×2, Cb and Cr 1×1 in SOF0, and the three components in SOS", () => {
    const jpeg = encodeJpegRgba(rgbaGradient(20, 10), 80);
    const sof = segmentAt(jpeg, 0xc0);
    // Marker(2) length(2) precision(1) height(2) width(2) count(1), then (id, H<<4|V, Tq) per component.
    expect(Array.from(jpeg.subarray(sof + 10, sof + 19))).toEqual([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    const sos = segmentAt(jpeg, 0xda);
    // Marker(2) length(2) count(1), then (id, table) per component.
    expect(Array.from(jpeg.subarray(sos + 4, sos + 11))).toEqual([3, 1, 0x00, 2, 0x11, 3, 0x11]);
  });

  it("keeps luminance at full resolution and averages the chroma of each 2×2 group: red and blue pixels alternating read back with their own brightness but one shared hue", () => {
    const width = 16;
    const height = 16;
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set(i % 2 === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
    const back = decodeRgba(encodeJpegRgba({ width, height, data }, 100));
    const luma = (o: number): number =>
      (19595 * back.data[o]! + 38470 * back.data[o + 1]! + 7471 * back.data[o + 2]!) / 65536;
    // Red (Y 76) and blue (Y 29) keep their difference...
    expect(luma(0) - luma(4)).toBeGreaterThan(30);
    // ...while the chroma pair is one average: the two pixels have the same Cb, so the red pixel is not red any more.
    expect(back.data[0]! - back.data[1]!).toBeLessThan(200);
    expect(back.data[2]!).toBeGreaterThan(40);
  });
});

describe("encodeJpegRgba — its bytes, and what libjpeg-turbo reads of them", () => {
  it("has a reference for each case, and a case for each reference", () => {
    expect(Object.keys(REFERENCE).sort()).toEqual(ENCODER_CASES.map(({ name }) => name).sort());
  });

  it.each(ENCODER_CASES)("$name: libjpeg-turbo's bytes", ({ name, image, quality, fixedTables }) => {
    expect(sha256(encodeJpegRgba(image, quality, { fixedTables }))).toBe(REFERENCE[name]?.jpeg);
  });

  it.each(ENCODER_CASES)("$name: our reading is libjpeg-turbo's RGB", ({ name, image, quality, fixedTables }) => {
    const raw = decodeJpeg(encodeJpegRgba(image, quality, { fixedTables }));
    expect([raw.width, raw.height, raw.numComponents]).toEqual([image.width, image.height, 3]);
    expect(sha256(convertJpegToRgb(raw))).toBe(REFERENCE[name]?.rgb);
  });

  it("does not alter the pixels it is given", () => {
    const image = rgbaNoise(17, 9, 3);
    const before = Uint8Array.from(image.data);
    encodeJpegRgba(image, 80);
    expect(Buffer.compare(image.data, before)).toBe(0);
  });
});

describe("encodeJpegRgba — read back", () => {
  it("stays within MAE_GRADIENT (mean absolute error per channel) of a smooth source at quality 90", () => {
    for (const [width, height] of [
      [1, 1],
      [15, 17],
      [16, 16],
      [17, 9],
      [257, 131],
    ] as const) {
      const image = rgbaGradient(width, height);
      const back = decodeRgba(encodeJpegRgba(image, 90));
      expect(meanAbsoluteError(image, back), `${width}×${height}`).toBeLessThanOrEqual(MAE_GRADIENT);
    }
  });

  it("stays within 7 levels of a smooth source at quality 100 (stated tolerance: chroma averaging and rounding loss)", () => {
    const image = rgbaGradient(64, 48);
    const back = decodeRgba(encodeJpegRgba(image, 100));
    let worst = 0;
    for (let i = 0; i < image.data.length; i++) worst = Math.max(worst, Math.abs(image.data[i]! - back.data[i]!));
    // A chroma group shifted by one row or column measures 23 to 25.
    expect(worst).toBeLessThanOrEqual(7);
  });
});

/** The output with the example tables of T.81 annex K, the reference the optimized output must read back identically to. */
const fixedTables = (image: JpegRgbaImage, quality: number): Uint8Array =>
  encodeJpegRgba(image, quality, { fixedTables: true });

/** The four DHT tables of `jpeg` (class and id byte, counts of each length, values), in file order: one segment each,
 *  one after the other. */
const dhtTables = (jpeg: Uint8Array): { id: number; counts: Uint8Array; values: Uint8Array }[] => {
  const out: { id: number; counts: Uint8Array; values: Uint8Array }[] = [];
  for (let at = segmentAt(jpeg, 0xc4); jpeg[at + 1] === 0xc4; at += 2 + ((jpeg[at + 2]! << 8) | jpeg[at + 3]!)) {
    const counts = jpeg.slice(at + 5, at + 21);
    const total = counts.reduce((a, b) => a + b, 0);
    expect((jpeg[at + 2]! << 8) | jpeg[at + 3]!).toBe(19 + total);
    out.push({ id: jpeg[at + 4]!, counts, values: jpeg.slice(at + 21, at + 21 + total) });
  }
  return out;
};

/** Huffman coding is lossless: same coefficients, so the same components, tolerance 0. */
const expectSamePixels = (image: JpegRgbaImage, quality: number, label: string): void => {
  const optimized = decodeJpeg(encodeJpegRgba(image, quality));
  const fixed = decodeJpeg(fixedTables(image, quality));
  expect(Buffer.compare(optimized.data, fixed.data), label).toBe(0);
};

describe("encodeJpegRgba — per-image Huffman tables (T.81 annex K.2, libjpeg optimize_coding)", () => {
  it("writes DHT tables that differ from K.3 to K.6 on a photograph-like picture, none over 16 bits, none with the all-1 code", () => {
    const image = rgbaGradient(257, 131);
    const optimized = dhtTables(encodeJpegRgba(image, 80));
    const fixed = dhtTables(fixedTables(image, 80));
    expect(optimized.map((t) => t.id)).toEqual([0x00, 0x10, 0x01, 0x11]);
    for (const [i, table] of optimized.entries()) {
      expect(huffmanProblem(table), `table ${table.id}`).toBeUndefined();
      expect(table.counts.length).toBe(16);
      expect(table.values.length, `table ${table.id}`).toBeGreaterThan(0);
      expect(Array.from(table.counts), `table ${table.id} is K.${3 + i}`).not.toEqual(Array.from(fixed[i]!.counts));
    }
    // Only the used symbols are declared: fewer than the 162 of the example AC tables.
    expect(optimized[1]!.values.length).toBeLessThan(162);
    expect(encodeJpegRgba(image, 80).length).toBeLessThan(fixedTables(image, 80).length);
  });

  it("reads back to the same components as the example-table output (tolerance 0) on tiny, flat and noisy pictures", () => {
    for (const [width, height] of [
      [1, 1],
      [16, 16],
      [257, 131],
    ] as const) {
      expectSamePixels(rgbaUniform(width, height, [200, 30, 90]), 80, `flat ${width}×${height}`);
      expectSamePixels(rgbaNoise(width, height, width), 80, `noise ${width}×${height}`);
      expectSamePixels(rgbaGradient(width, height), 90, `gradient ${width}×${height}`);
    }
  });

  it("declares a one-symbol AC table for a flat picture, and still reads it back", () => {
    const jpeg = encodeJpegRgba(rgbaUniform(16, 16, [10, 200, 10]), 80);
    const ac = dhtTables(jpeg)[1]!;
    expect(Array.from(ac.values)).toEqual([0x00]);
    expect(decodeJpeg(jpeg).width).toBe(16);
  });
});

describe("encodeJpegRgba — the end of the entropy-coded segment (T.81 F.1.2.3)", () => {
  it("pads a partial byte with 1-bits and adds no whole byte of 1-bits when the data already ends on a byte boundary", () => {
    // With the example tables a flat picture ends with the Cr block's EOB, the 2-bit chroma AC code 00 (table K.6).
    // The data ends aligned when the last data byte's low 2 bits are 00, and padded when it ends with 00 then 1 to 6
    // one-bits. A final 0xFF 0x00 is never legitimate here: 0xFF holds no 00 pair, so it could only be a whole byte
    // of 1-bits.
    let aligned = 0;
    let padded = 0;
    for (let v = 0; v < 256; v++) {
      for (const colour of [
        [v, v, v],
        [v, 255 - v, 128],
        [255, v, 0],
      ] as const) {
        const jpeg = fixedTables(rgbaUniform(16, 16, [colour[0], colour[1], colour[2]]), 80);
        expect(Array.from(jpeg.subarray(jpeg.length - 2))).toEqual([0xff, 0xd9]);
        const last = jpeg[jpeg.length - 3]!;
        expect(last === 0x00 && jpeg[jpeg.length - 4] === 0xff, colour.join(",")).toBe(false);
        if ((last & 3) === 0) aligned++;
        else if ([1, 2, 3, 4, 5, 6].some((k) => ((last >> k) & 3) === 0 && (last & ((1 << k) - 1)) === (1 << k) - 1))
          padded++;
      }
    }
    // Both situations were met, so the test is not vacuous.
    expect(aligned).toBeGreaterThan(0);
    expect(padded).toBeGreaterThan(0);
  });
});

describe("encodeJpegRgba — inputs refused (never image content in the message)", () => {
  const ok = rgbaNoise(4, 4);

  it("refuses a width or a height outside 1..65 535 (T.81 B.2.2: 16 bits, 0 means a DNL marker never written)", () => {
    expect(refusal(() => encodeJpegRgba({ ...ok, width: 0, data: new Uint8Array(0) }, 80))).toBe(
      "encodeJpegRgba: width and height must be integers in 1..65535",
    );
    expect(refusal(() => encodeJpegRgba({ ...ok, height: 0, data: new Uint8Array(0) }, 80))).toBe(
      "encodeJpegRgba: width and height must be integers in 1..65535",
    );
    expect(refusal(() => encodeJpegRgba({ width: 65_536, height: 1, data: new Uint8Array(65_536 * 4) }, 80))).toBe(
      "encodeJpegRgba: width and height must be integers in 1..65535",
    );
    expect(refusal(() => encodeJpegRgba({ ...ok, width: 2.5 }, 80))).toBe(
      "encodeJpegRgba: width and height must be integers in 1..65535",
    );
  });

  it("refuses pixels whose length is not width × height × 4 (the encoder would read past them and write garbage)", () => {
    expect(refusal(() => encodeJpegRgba({ ...ok, data: new Uint8Array(4 * 4 * 4 - 1) }, 80))).toBe(
      "encodeJpegRgba: data must hold width × height × 4 bytes",
    );
    expect(refusal(() => encodeJpegRgba({ ...ok, data: new Uint8Array(4 * 4 * 3) }, 80))).toBe(
      "encodeJpegRgba: data must hold width × height × 4 bytes",
    );
  });

  it("refuses a quality that is not an integer in 1..100 (no silent clamping)", () => {
    for (const quality of [0, 101, 1.5, Number.NaN, -3]) {
      expect(
        refusal(() => encodeJpegRgba(ok, quality)),
        `quality ${quality}`,
      ).toBe("encodeJpegRgba: quality must be an integer in 1..100");
    }
  });
});
