/** The libjpeg-turbo references of the decoder's tests (`libjpeg-turbo.fixture.json`), and the reading of our output
 *  they are compared with.
 *  HOW THE REFERENCE WAS MADE (2026-12-01, Pillow 12.3.0 over libjpeg-turbo 3.1.4.1, a scratch script, not kept): each
 *  JPEG the tests read (`layouts.test.support.ts`, and the files of `fixtures/`) was written to a file and opened by
 *  Pillow. Components: `Image.draft("YCbCr")` for a YCbCr picture, the decoded samples for grey or untransformed RGB,
 *  and for four components 255 − Pillow's inverted CMYK (for YCCK that is libjpeg's YCCK → CMYK conversion, so a YCCK
 *  picture is compared once converted, `comparableComponents`). At a half, a quarter or an eighth of the native size, rounded up (re-made 2026-12-02, same versions): libjpeg-turbo's
 *  own scaled decode, the scale Pillow's `draft()` sets. At any other smaller size: this decoder's nearest-sample
 *  rule (`resample.ts`) applied to the smallest of those scaled decodes that covers it; at a larger size, to
 *  libjpeg-turbo's full-size planes. Hashes: sha256 of the bytes,
 *  interleaved, row by row. RGB (`rgb`): `convert("RGB")` for one or three components, libjpeg's own conversion;
 *  for four components the file's `rgb` is not libjpeg's and is not read.
 *  With `JSIMD_FORCENONE=1`, libjpeg-turbo's C code: its x86 SIMD path differs from its C code (`jidctint.c`, which
 *  ours follows) on the extreme coefficients of several built layouts. */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { convertJpegToCmyk } from "./colour";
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

/** The components as the reference holds them: as decoded, a YCCK picture converted to CMYK first. */
export function comparableComponents(raw: RawComponents): Uint8Array {
  return raw.ycck ? convertJpegToCmyk(raw) : raw.data;
}
