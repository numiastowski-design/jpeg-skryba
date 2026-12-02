/** Every input is hostile: whatever bytes it is handed, the decoder returns components of the size it states, or
 *  refuses by one of its two errors (`errors.ts`), never by another. The inputs are built JPEGs of every layout
 *  (`layouts.test.support.ts`) with bytes overwritten, or cut short. The weekly fuzz multiplies the runs
 *  (`fuzz-runs.test.support.ts`). */
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { convertJpegToRgba } from "./colour";
import { decodeJpeg } from "./decode";
import { decodeJpegToRgba } from "./decode-pixels";
import { JpegDataError, JpegNotHandledError } from "./errors";
import { fuzzRuns, fuzzTestTimeout } from "./fuzz-runs.test.support";
import { buildJpeg } from "./jpeg-builder.test.support";
import { LAYOUTS } from "./layouts.test.support";

const BUILT = LAYOUTS.map(([, built]) => buildJpeg(built));
const LIMITS = { maxResolutionInMP: 4, maxMemoryUsageInMB: 64 };

/** What a decode gave: "ok" when the components have the stated size, the error's name when refused by ours, or a
 *  description of anything else. */
function outcome(bytes: Uint8Array): string {
  try {
    const raw = decodeJpeg(bytes, LIMITS);
    return raw.data.length === raw.width * raw.height * raw.numComponents ? "ok" : "wrong size";
  } catch (error) {
    if (error instanceof JpegDataError || error instanceof JpegNotHandledError) return "refused";
    return `other: ${String(error)}`;
  }
}

/** The direct decoding to RGBA against the components decoded then converted: the same bytes, or both refused by our
 *  own errors (two and four components have no direct decoding). */
function directOutcome(bytes: Uint8Array): string {
  let expected: Uint8Array | undefined;
  try {
    const raw = decodeJpeg(bytes, LIMITS);
    if (raw.numComponents === 1 || raw.numComponents === 3) expected = convertJpegToRgba(raw);
  } catch (error) {
    if (!(error instanceof JpegDataError || error instanceof JpegNotHandledError)) return `other: ${String(error)}`;
  }
  try {
    const direct = decodeJpegToRgba(bytes, LIMITS);
    const same = expected !== undefined && Buffer.compare(direct.data, expected) === 0;
    return same ? "as the components converted" : "other pixels";
  } catch (error) {
    if (!(error instanceof JpegDataError || error instanceof JpegNotHandledError)) return `other: ${String(error)}`;
    return expected === undefined ? "as the components converted" : "refused alone";
  }
}

const damaged = fc
  .record({
    layout: fc.nat({ max: BUILT.length - 1 }),
    edits: fc.array(fc.record({ at: fc.nat(), value: fc.nat({ max: 255 }) }), { minLength: 1, maxLength: 8 }),
    cut: fc.option(fc.nat()),
  })
  .map(({ layout, edits, cut }) => {
    const bytes = new Uint8Array(BUILT[layout]!);
    for (const { at, value } of edits) bytes[at % bytes.length] = value;
    return cut === null ? bytes : bytes.subarray(0, cut % bytes.length);
  });

/** What a tolerant decode gave: "ok" when the components have the stated size and come with a list of warnings, the
 *  error's name when refused by ours, or a description of anything else. */
function tolerantOutcome(bytes: Uint8Array): string {
  try {
    const raw = decodeJpeg(bytes, { ...LIMITS, tolerant: true });
    if (!Array.isArray(raw.warnings)) return "no list of warnings";
    return raw.data.length === raw.width * raw.height * raw.numComponents ? "ok" : "wrong size";
  } catch (error) {
    if (error instanceof JpegDataError || error instanceof JpegNotHandledError) return "refused";
    return `other: ${String(error)}`;
  }
}

/** Whether the tolerant reading reads what the plain reading reads, to the same bytes when it has nothing to say. */
function tolerantAgrees(bytes: Uint8Array): string {
  let plain: Uint8Array;
  try {
    plain = decodeJpeg(bytes, LIMITS).data;
  } catch {
    return "nothing to agree with";
  }
  try {
    const tolerant = decodeJpeg(bytes, { ...LIMITS, tolerant: true });
    if (tolerant.data.length !== plain.length) return "another size";
    return (tolerant.warnings ?? []).length > 0 || Buffer.compare(tolerant.data, plain) === 0
      ? "agrees"
      : "other bytes, no warning";
  } catch (error) {
    return `refused alone: ${String(error)}`;
  }
}

describe("the decoder on damaged JPEGs", () => {
  it(
    "returns components of the stated size or refuses by its own error",
    () => {
      fc.assert(
        fc.property(damaged, (bytes) => {
          expect(["ok", "refused"]).toContain(outcome(bytes));
        }),
        { numRuns: fuzzRuns(300, process.env) },
      );
    },
    fuzzTestTimeout(30_000, process.env),
  );

  it(
    "read tolerantly, returns components of the stated size with its warnings, or refuses by its own error",
    () => {
      fc.assert(
        fc.property(damaged, (bytes) => {
          expect(["ok", "refused"]).toContain(tolerantOutcome(bytes));
        }),
        { numRuns: fuzzRuns(300, process.env) },
      );
    },
    fuzzTestTimeout(30_000, process.env),
  );

  it(
    "read tolerantly, a stream the plain reading takes is read too, to the same bytes unless a warning says why not",
    () => {
      fc.assert(
        fc.property(damaged, (bytes) => {
          expect(["agrees", "nothing to agree with"]).toContain(tolerantAgrees(bytes));
        }),
        { numRuns: fuzzRuns(300, process.env) },
      );
    },
    fuzzTestTimeout(30_000, process.env),
  );

  it(
    "decodes straight to RGBA what it decodes to one or three components, to the same bytes, and refuses the rest",
    () => {
      fc.assert(
        fc.property(damaged, (bytes) => {
          expect(directOutcome(bytes)).toBe("as the components converted");
        }),
        { numRuns: fuzzRuns(300, process.env) },
      );
    },
    fuzzTestTimeout(30_000, process.env),
  );
});
