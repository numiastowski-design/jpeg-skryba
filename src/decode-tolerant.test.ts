/** The tolerant reading: a damaged or truncated JPEG gives the picture libjpeg-turbo gives of it, and says so.
 *  - an undamaged stream reads as without the option, with an empty list of warnings;
 *  - each damaged copy of each built layout and of a progressive file (`damaged.test.support.ts`) gives
 *    libjpeg-turbo's components, byte for byte, and at least one warning;
 *  - the limits refuse as without the option.
 *  HOW THE REFERENCE WAS MADE (`libjpeg-turbo-damaged.fixture.json`; 2026-12-02, Pillow 12.3.0 over libjpeg-turbo
 *  3.1.4.1 with `JSIMD_FORCENONE=1`, a scratch script, not kept): each damaged copy was written to a file, an
 *  end-of-image marker added to those that do not end with one (Pillow stops feeding libjpeg at the end of the bytes,
 *  where libjpeg's own readers, `fill_input_buffer` of jdatasrc.c, hand it that marker), and opened by Pillow as the
 *  undamaged layouts are (`libjpeg-reference.test.support.ts`); the value is the sha256 of the components, or
 *  Pillow's refusal: it gave up on five of the copies, all cuts of the progressive file that fall within a segment
 *  between two scans, and read every other one. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { convertJpegToRgba } from "./colour";
import { DAMAGED } from "./damaged.test.support";
import { decodeJpeg } from "./decode";
import { decodeJpegToRgba } from "./decode-pixels";
import { JpegDataError, type JpegWarning } from "./errors";
import { buildJpeg, seededCoefficients } from "./jpeg-builder.test.support";
import { LAYOUTS, one, TABLES } from "./layouts.test.support";
import { comparableComponents, sha256 } from "./libjpeg-reference.test.support";

const here = dirname(fileURLToPath(import.meta.url));
const REFERENCE = JSON.parse(readFileSync(join(here, "libjpeg-turbo-damaged.fixture.json"), "utf8")) as Readonly<
  Record<string, string>
>;

const withEndOfImage = (bytes: Uint8Array): Uint8Array => Uint8Array.from([...bytes, 0xff, 0xd9]);

describe("the tolerant reading of an undamaged JPEG", () => {
  it.each(LAYOUTS)("%s: the bytes of the plain reading, and no warning", (_, built) => {
    const jpeg = buildJpeg(built);
    const plain = decodeJpeg(jpeg);
    const tolerant = decodeJpeg(jpeg, { tolerant: true });
    expect(Buffer.compare(tolerant.data, plain.data)).toBe(0);
    expect(tolerant.warnings).toEqual([]);
    expect(plain.warnings).toBeUndefined();
  });
});

describe("the tolerant reading of a damaged JPEG", () => {
  it("has a libjpeg-turbo reference for each damaged copy, and a copy for each reference", () => {
    expect(Object.keys(REFERENCE).sort()).toEqual(DAMAGED.map(([name]) => name).sort());
    expect(DAMAGED.length).toBeGreaterThan(150);
  });

  /** The sha256 of the components of a plain reading, or `undefined` when it refuses. */
  const plainReading = (bytes: Uint8Array): string | undefined => {
    try {
      return sha256(comparableComponents(decodeJpeg(bytes)));
    } catch {
      return undefined;
    }
  };

  it("gives libjpeg-turbo's components on every damaged copy, with a warning unless the stream is sound as it stands", () => {
    const differing: string[] = [];
    const silent: string[] = [];
    let warned = 0;
    let unread = 0;
    for (const [name, bytes] of DAMAGED) {
      let actual: string;
      let warnings: readonly JpegWarning[] | undefined;
      try {
        const raw = decodeJpeg(bytes, { tolerant: true });
        actual = sha256(comparableComponents(raw));
        warnings = raw.warnings;
      } catch (error) {
        actual = `refused: ${(error as Error).message}`;
      }
      // Where Pillow gave up (the bytes end within a segment, which it will not hand to libjpeg), there is no
      // reading to compare with: the picture of the scans read so far, and the word that it is cut.
      if (REFERENCE[name]?.startsWith("refused")) {
        unread += 1;
        if (!warnings?.includes("truncated")) differing.push(`${name}: ${actual}, not said truncated`);
      } else if (actual !== REFERENCE[name]) differing.push(`${name}: ${actual}`);
      else if (warnings !== undefined && warnings.length > 0) warned += 1;
      // A changed stream that is still a whole, well-formed one cannot be told from a sound one: no warning then,
      // from libjpeg either, and the plain reading gives the same bytes.
      else if (plainReading(bytes) !== actual) silent.push(name);
    }
    expect(differing).toEqual([]);
    expect(silent).toEqual([]);
    expect(warned).toBeGreaterThan(170);
    expect(unread).toBe(5);
  });

  it("reads the end of the bytes as an end-of-image marker", () => {
    const [, cut] = DAMAGED.find(([name]) => name === "YCbCr 4:2:0 | cut at 30 % of the coded data")!;
    const tolerant = decodeJpeg(cut, { tolerant: true });
    expect(Buffer.compare(tolerant.data, decodeJpeg(withEndOfImage(cut), { tolerant: true }).data)).toBe(0);
    expect(tolerant.warnings).toContain("truncated");
    expect(tolerant.warnings).toContain("scan-data-missing");
  });

  it("keeps what was read before the damage, and leaves grey where the data are missing", () => {
    const built = LAYOUTS.find(([name]) => name === "grey")![1];
    const whole = decodeJpeg(buildJpeg(built));
    const [, cut] = DAMAGED.find(([name]) => name === "grey | cut at 30 % of the coded data")!;
    const tolerant = decodeJpeg(cut, { tolerant: true });
    expect([tolerant.width, tolerant.height]).toEqual([whole.width, whole.height]);
    // The first block is whole; the last block row was never reached: zero coefficients, the middle grey.
    expect([...tolerant.data.subarray(0, 8)]).toEqual([...whole.data.subarray(0, 8)]);
    expect(new Set(tolerant.data.subarray(16 * whole.width))).toEqual(new Set([128]));
    expect(new Set(whole.data.subarray(16 * whole.width)).size).toBeGreaterThan(1);
  });

  it("refuses without the option, as before", () => {
    const [, cut] = DAMAGED.find(([name]) => name === "YCbCr 4:2:0 | cut at 30 % of the coded data")!;
    expect(() => decodeJpeg(cut)).toThrow(JpegDataError);
    expect(() => decodeJpeg(cut, { tolerant: false })).toThrow(JpegDataError);
  });

  it("decoded straight to RGBA: the pixels of its components converted, and the same warnings", () => {
    for (const [name, bytes] of DAMAGED.filter(([name]) => name.startsWith("YCbCr 4:2:0 with restarts"))) {
      const raw = decodeJpeg(bytes, { tolerant: true });
      const direct = decodeJpegToRgba(bytes, { tolerant: true });
      expect(Buffer.compare(direct.data, convertJpegToRgba(raw)), name).toBe(0);
      expect(direct.warnings, name).toEqual(raw.warnings);
    }
  });
});

describe("the tolerant reading with the other options", () => {
  it("at half size and of a region: the picture it gives whole, reduced or cut the same way", () => {
    const differing: string[] = [];
    for (const [name, bytes] of DAMAGED.filter((_, index) => index % 7 === 0)) {
      const whole = decodeJpeg(bytes, { tolerant: true });
      const size = { width: Math.ceil(whole.width / 2), height: Math.ceil(whole.height / 2) };
      const half = decodeJpeg(bytes, { tolerant: true, ...size });
      const region = { x: 3, y: 2, width: size.width - 5, height: size.height - 3 };
      const part = decodeJpeg(bytes, { tolerant: true, ...size, region });
      const count = whole.numComponents;
      const rows = Array.from({ length: region.height }, (_, row) => {
        const from = ((region.y + row) * half.width + region.x) * count;
        return half.data.subarray(from, from + region.width * count);
      });
      if (Buffer.compare(part.data, Buffer.concat(rows)) !== 0) differing.push(name);
      expect(part.warnings, name).toEqual(whole.warnings);
      expect(half.warnings, name).toEqual(whole.warnings);
    }
    expect(differing).toEqual([]);
  });
});

describe("the limits under the tolerant reading", () => {
  const base = { quantTables: TABLES, coefficient: seededCoefficients(9), components: [one(1)] };

  it("refuses a frame above the resolution limit, damaged or not", () => {
    const jpeg = buildJpeg({ ...base, width: 1200, height: 1000, coefficient: () => 0 });
    for (const bytes of [jpeg, jpeg.subarray(0, jpeg.length - 30)])
      expect(() => decodeJpeg(bytes, { tolerant: true, maxResolutionInMP: 1 })).toThrow(
        new JpegDataError("resolution-limit"),
      );
  });

  it("refuses at the memory budget, damaged or not", () => {
    const jpeg = buildJpeg({ ...base, width: 512, height: 512, coefficient: () => 0 });
    for (const bytes of [jpeg, jpeg.subarray(0, jpeg.length - 30)])
      expect(() => decodeJpeg(bytes, { tolerant: true, maxMemoryUsageInMB: 1 })).toThrow(
        new JpegDataError("memory-limit"),
      );
  });

  it("refuses a stream of more scans than the work limit allows, damaged or not", () => {
    // A progressive grey picture whose DC scan is repeated: each repeat walks every block again.
    const jpeg = buildJpeg({ ...base, width: 64, height: 64, progressive: true });
    const scan = jpeg.findIndex((byte, index) => byte === 0xff && jpeg[index + 1] === 0xda);
    const next = jpeg.findIndex((byte, index) => index > scan && byte === 0xff && jpeg[index + 1] === 0xda);
    const dcScan = [...jpeg.subarray(scan, next)];
    const repeated = Uint8Array.from([
      ...jpeg.subarray(0, scan),
      ...Array.from({ length: 80 }, () => dcScan).flat(),
      ...jpeg.subarray(next),
    ]);
    for (const bytes of [repeated, repeated.subarray(0, repeated.length - 30)])
      expect(() => decodeJpeg(bytes, { tolerant: true })).toThrow(new JpegDataError("work-limit"));
  });
});
