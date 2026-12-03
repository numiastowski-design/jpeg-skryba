/** The reduced transforms against the sums of jidctred.c written plainly here, one line of the C file per line, on
 *  numbers no sum of which can overflow: small values (the 32-bit passes), large ones (the exact sums), and blocks
 *  whose shape leaves rows unread. That libjpeg-turbo gives these samples on whole pictures is held by the layouts
 *  (`decode.test.ts`) and the files (`decode.fixtures.test.ts`), at a half, a quarter and an eighth. */
import { describe, expect, it } from "vitest";

import { ShapeBit } from "./block-shape";
import { createReducedInverseDct } from "./inverse-dct-reduced";

const descale = (value: number, bits: number): number => Math.floor((value + 2 ** (bits - 1)) / 2 ** bits);

const limit = (value: number): number => {
  const t = ((value % 1024) + 1024) % 1024;
  if (t < 128) return 128 + t;
  if (t < 512) return 255;
  return t < 896 ? 0 : t - 896;
};

/** One line of `jpeg_idct_4x4`: the four sums before `DESCALE`, from the eight inputs. */
const line4 = (x: readonly number[]): number[] => {
  const tmp0 = x[0]! * 2 ** 14;
  const tmp2 = x[2]! * 15137 + x[6]! * -6270;
  const tmp10 = tmp0 + tmp2;
  const tmp12 = tmp0 - tmp2;
  const [z1, z2, z3, z4] = [x[7]!, x[5]!, x[3]!, x[1]!];
  const odd0 = z1 * -1730 + z2 * 11893 + z3 * -17799 + z4 * 8697;
  const odd2 = z1 * -4176 + z2 * -4926 + z3 * 7373 + z4 * 20995;
  return [tmp10 + odd2, tmp12 + odd0, tmp12 - odd0, tmp10 - odd2];
};

/** One line of `jpeg_idct_2x2`. */
const line2 = (x: readonly number[]): number[] => {
  const tmp10 = x[0]! * 2 ** 15;
  const tmp0 = x[7]! * -5906 + x[5]! * 6967 + x[3]! * -10426 + x[1]! * 29692;
  return [tmp10 + tmp0, tmp10 - tmp0];
};

/** The samples of jidctred.c for a block of 64 dequantized values, `size` a side, row by row. */
const reference = (block: readonly number[], size: 1 | 2 | 4): number[] => {
  if (size === 1) return [limit(descale(block[0]!, 3))];
  const line = size === 4 ? line4 : line2;
  const [pass1, pass2] = size === 4 ? [12, 19] : [13, 20];
  const work: number[][] = Array.from({ length: size }, () => new Array<number>(8).fill(0));
  for (let column = 0; column < 8; column += 1) {
    const sums = line(Array.from({ length: 8 }, (_, row) => block[8 * row + column]!));
    for (let row = 0; row < size; row += 1) work[row]![column] = descale(sums[row]!, pass1);
  }
  return work.flatMap((row) => line(row).map((sum) => limit(descale(sum, pass2))));
};

/** Deterministic values within +-`bound`, a different block for each seed. */
const blockOf = (seed: number, bound: number, filled = 64): number[] => {
  let state = (seed * 2654435761) >>> 0;
  return Array.from({ length: 64 }, (_, i) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return i < filled ? ((state >>> 8) % (2 * bound + 1)) - bound : 0;
  });
};

const transform = (block: readonly number[], size: 1 | 2 | 4, shape?: number): number[] => {
  const out = new Uint8Array(size * size);
  createReducedInverseDct(size)(Int32Array.from(block), 0, out, 0, size, shape);
  return Array.from(out);
};

describe("the reduced inverse transforms give the samples of jidctred.c", () => {
  it.each([4, 2, 1] as const)("%i a side, on 3000 blocks of small values, of large ones and of sparse ones", (size) => {
    const differing: string[] = [];
    for (let seed = 1; seed <= 1000; seed += 1) {
      for (const [bound, filled] of [
        [1023, 64],
        [2_000_000_000, 64],
        [300, 1 + (seed % 12)],
      ] as const) {
        const block = blockOf(seed, bound, filled);
        if (transform(block, size).join() !== reference(block, size).join())
          differing.push(`${seed}/${bound}/${filled}`);
      }
    }
    expect(differing).toEqual([]);
  });

  it("the values and the range limit are not vacuous: samples other than a flat grey come out", () => {
    const samples = new Set(Array.from({ length: 50 }, (_, seed) => transform(blockOf(seed + 1, 1023), 4)).flat());
    expect(samples.size).toBeGreaterThan(100);
    expect(samples.has(0) && samples.has(255)).toBe(true);
  });

  it.each([4, 2] as const)("%i a side: a shape that marks nothing reads the first value only", (size) => {
    const block = blockOf(7, 500);
    const alone = [block[0]!, ...new Array<number>(63).fill(0)];
    expect(transform(block, size, 0)).toEqual(reference(alone, size));
    expect(transform(block, size, 0)).not.toEqual(reference(block, size));
  });

  it.each([4, 2] as const)("%i a side: a shape that marks the first row reads no row under it", (size) => {
    for (const bound of [500, 40_000]) {
      const block = blockOf(11, bound);
      const firstRow = [...block.slice(0, 8), ...new Array<number>(56).fill(0)];
      expect(transform(block, size, 1)).toEqual(reference(firstRow, size));
      // The large values saturate every sample either way: only the small ones tell the two readings apart.
      if (bound === 500) expect(transform(block, size, 1)).not.toEqual(reference(block, size));
    }
  });

  it("a block told wide by its scan takes the exact sums, a block told narrow the 32-bit ones: the same samples", () => {
    const block = blockOf(3, 1023);
    const marks = 0xffff;
    expect(transform(block, 4, marks | ShapeBit.RANGE_TOLD)).toEqual(reference(block, 4));
    expect(transform(block, 4, marks | ShapeBit.RANGE_TOLD | ShapeBit.WIDE)).toEqual(reference(block, 4));
  });

  it("writes its samples a step apart, rows a stride apart", () => {
    const block = blockOf(5, 800);
    const out = new Uint8Array(4 * 20).fill(7);
    createReducedInverseDct(4)(Int32Array.from(block), 0, out, 1, 20, undefined, 3);
    const expected = reference(block, 4);
    for (let row = 0; row < 4; row += 1)
      for (let column = 0; column < 4; column += 1)
        expect(out[1 + row * 20 + column * 3]).toBe(expected[4 * row + column]);
    expect(out[0]).toBe(7);
    expect(out[2]).toBe(7);
  });
});
