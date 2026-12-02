import { describe, expect, it } from "vitest";

import { decodeJpeg } from "./decode";
import { JpegDataError } from "./errors";
import { frameGeometry } from "./frame";
import { buildJpeg, flatQuantTable, seededCoefficients } from "./jpeg-builder.test.support";
import type { ScanHeader } from "./segments";
import { WorkBudget } from "./work-budget";

/** One grey component, 16 x 16: four blocks, 256 coefficients. */
const frame = frameGeometry({
  precision: 8,
  width: 16,
  height: 16,
  components: [{ id: 1, h: 1, v: 1, quantizationId: 0 }],
});

/** A DC refinement scan of component 1: it walks one coefficient per block, and pays the least cost per block. */
const dcRefinement: ScanHeader = {
  components: [{ id: 1, dcTable: 0, acTable: 0 }],
  spectralStart: 0,
  spectralEnd: 0,
  approximationHigh: 1,
  approximationLow: 0,
};

const reasonOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof JpegDataError) return error.reason;
    throw error;
  }
  return undefined;
};

describe("the work budget: the scans' walk, summed from their headers, bounded before each scan is decoded", () => {
  it("lets the walk reach eight times the picture's coefficients, and refuses the scan that would pass it", () => {
    // Each DC refinement costs 4 blocks x 8 (the least cost of a scan per block) = 32; the bound is 8 x 256 = 2 048.
    const budget = new WorkBudget(frame);
    for (let scan = 0; scan < 64; scan += 1) budget.charge(dcRefinement);
    expect(reasonOf(() => budget.charge(dcRefinement))).toBe("work-limit");
  });

  it("charges a full-band scan its 64 coefficients per block", () => {
    const budget = new WorkBudget(frame);
    const fullBand: ScanHeader = { ...dcRefinement, spectralEnd: 63, approximationHigh: 0 };
    for (let scan = 0; scan < 8; scan += 1) budget.charge(fullBand);
    expect(reasonOf(() => budget.charge(fullBand))).toBe("work-limit");
  });
});

/** A progressive picture, then `extra` DC refinement scans of component 1 inserted before its end, each with one byte of
 *  entropy-coded data: a stream that costs a few bytes per scan and a whole walk of the picture per scan. */
const withRefinements = (extra: number): Uint8Array => {
  const picture = buildJpeg({
    width: 16,
    height: 16,
    components: [{ id: 1, h: 1, v: 1, tq: 0 }],
    quantTables: new Map([[0, flatQuantTable(4)]]),
    coefficient: seededCoefficients(7),
    progressive: true,
  });
  const scan = [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x00, 0x10, 0x00];
  const body = picture.subarray(0, picture.length - 2);
  return new Uint8Array([...body, ...Array.from({ length: extra }, () => scan).flat(), 0xff, 0xd9]);
};

describe("a hostile progressive stream: many tiny refinement scans", () => {
  it("decodes the picture with a few refinements, and refuses it, cause `work-limit`, with a hundred", () => {
    expect(reasonOf(() => decodeJpeg(withRefinements(2)))).toBeUndefined();
    expect(reasonOf(() => decodeJpeg(withRefinements(100)))).toBe("work-limit");
  });
});
