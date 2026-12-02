/** The libjpeg-turbo references of the decoder's tests (`libjpeg-turbo.fixture.json`), and the reading of our output
 *  they are compared with.
 *  HOW THE REFERENCE WAS MADE (2026-12-01, Pillow 12.3.0 over libjpeg-turbo 3.1.4.1, a scratch script, not kept): each
 *  JPEG the tests read (`layouts.test.support.ts`, and the files of `fixtures/`) was written to a file and opened by
 *  Pillow. Components: `Image.draft("YCbCr")` for a YCbCr picture, the decoded samples for grey or untransformed RGB,
 *  and for four components 255 − Pillow's inverted CMYK (for YCCK that is libjpeg's YCCK → CMYK conversion, so a YCCK
 *  picture is compared once converted, `comparableComponents`). At a size other than the native one: this decoder's
 *  nearest-sample rule (`resample.ts`) applied to libjpeg-turbo's full-size planes. Hashes: sha256 of the bytes,
 *  interleaved, row by row. The `rgb` hashes of the file are not read here: the colour conversion is not this
 *  package's.
 *  With `JSIMD_FORCENONE=1`, libjpeg-turbo's C code: its x86 SIMD path differs from its C code (`jidctint.c`, which
 *  ours follows) on the extreme coefficients of 8 of the 18 built layouts. */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { RawComponents } from "./decode";

export interface ReferenceHashes {
  readonly components: string;
  readonly rgb: string;
}

type Group = Readonly<Record<string, Readonly<Record<string, ReferenceHashes>>>>;

const here = dirname(fileURLToPath(import.meta.url));

const reference = JSON.parse(readFileSync(join(here, "libjpeg-turbo.fixture.json"), "utf8")) as {
  readonly files: Group;
  readonly layouts: Group;
};

/** Keyed by the file's path from the repository root (`fixtures/…`). */
export const FILE_REFERENCE = reference.files;
export const LAYOUT_REFERENCE = reference.layouts;

/** A path from the repository root, as an absolute path. */
export const repositoryPath = (path: string): string => join(here, "..", path);

export const sha256 = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** The key of a size in the reference: "native", or "WxH". */
export const sizeKey = (size: { width: number; height: number } | undefined): string =>
  size === undefined ? "native" : `${size.width}x${size.height}`;

/** libjpeg's YCbCr → RGB tables (jdcolor.c `build_ycc_rgb_table`): 16-bit fixed point, `FIX(x) = (int)(x * 65536 +
 *  0.5)`, Cr→R and Cb→B rounded by an added half, the green terms summed with one half then shifted. Test-only: the
 *  reference holds a YCCK picture as libjpeg's CMYK, so our YCCK components are converted the same way before the
 *  comparison. */
const SCALEBITS = 16;
const ONE_HALF = 1 << (SCALEBITS - 1);
const fix = (x: number): number => Math.trunc(x * 2 ** SCALEBITS + 0.5);
const clamp = (value: number): number => (value < 0 ? 0 : Math.min(value, 255));

function ycckToCmy(y: number, cb: number, cr: number): [number, number, number] {
  const red = y + ((fix(1.402) * (cr - 128) + ONE_HALF) >> SCALEBITS);
  const green = y + ((-fix(0.34414) * (cb - 128) + ONE_HALF + -fix(0.71414) * (cr - 128)) >> SCALEBITS);
  const blue = y + ((fix(1.772) * (cb - 128) + ONE_HALF) >> SCALEBITS);
  return [clamp(255 - red), clamp(255 - green), clamp(255 - blue)];
}

/** The components as the reference holds them: as decoded, a YCCK picture converted to CMYK first. */
export function comparableComponents(raw: RawComponents): Uint8Array {
  if (!raw.ycck) return raw.data;
  const cmyk = new Uint8Array(raw.data);
  for (let i = 0; i < cmyk.length; i += 4) cmyk.set(ycckToCmy(cmyk[i]!, cmyk[i + 1]!, cmyk[i + 2]!), i);
  return cmyk;
}
