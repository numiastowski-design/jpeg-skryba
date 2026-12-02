/** The table built from symbol counts (T.81 annex K.2): usable by any decoder (codes of 16 bits at most, the all-1
 *  code left free, counts that agree with the values), whatever the counts. */
import { describe, expect, it } from "vitest";

import { FIXED_TABLES, optimalHuffmanSpec, optimalTableSet } from "./encode-huffman";
import { huffmanProblem } from "./huffman-check.test.support";

describe("the Huffman table built from symbol counts", () => {
  it("limits codes to 16 bits and keeps the all-1 code free, whatever the frequencies (figure K.3 adjustment)", () => {
    // Fibonacci frequencies give the deepest tree: 40 symbols plus the dummy need 21-bit codes unadjusted, above the
    // 16-bit cap.
    const freq = new Array<number>(256).fill(0);
    let a = 1;
    let b = 1;
    for (let s = 0; s < 40; s++) {
      freq[s] = a;
      [a, b] = [b, a + b];
    }
    const spec = optimalHuffmanSpec(freq)!;
    expect(spec.counts.length).toBe(16);
    expect(spec.values.length).toBe(40);
    expect(new Set(spec.values)).toEqual(new Set(Array.from({ length: 40 }, (_, i) => i)));
    expect(huffmanProblem(spec)).toBeUndefined();
    // Value k of the list has the code size of the first length whose cumulative count exceeds k; the most frequent
    // symbol is never longer than the rarest.
    const sizeOf = (symbol: number): number => {
      let k = Array.from(spec.values).indexOf(symbol);
      for (let size = 1; size <= 16; size++) {
        if (k < spec.counts[size - 1]!) return size;
        k -= spec.counts[size - 1]!;
      }
      throw new Error("symbol not in table");
    };
    expect(sizeOf(39)).toBeLessThan(sizeOf(0));
    expect(Math.max(...Array.from({ length: 40 }, (_, i) => sizeOf(i)))).toBe(16);
    expect(Array.from(spec.values.slice(0, 2))).toEqual([38, 39]);
  });

  it("builds a valid table from one used symbol, and from none", () => {
    const one = new Array<number>(256).fill(0);
    one[7] = 1000;
    const single = optimalHuffmanSpec(one)!;
    expect(Array.from(single.values)).toEqual([7]);
    expect(Array.from(single.counts)).toEqual([1, ...new Array<number>(15).fill(0)]);
    expect(huffmanProblem(single)).toBeUndefined();
    expect(huffmanProblem(optimalHuffmanSpec(new Array<number>(256).fill(0))!)).toBeUndefined();
    // The check itself sees a bad table: two codes of length 1 leave no room (the second is the all-1 code).
    expect(huffmanProblem({ counts: [2, ...new Array<number>(15).fill(0)], values: [1, 2] })).toBeDefined();
  });

  /** Fibonacci counts on 33 symbols, the rarest at symbol 255: with the dummy symbol the tree is 33 deep, one more
   *  than the 32 code sizes counted (libjpeg's `MAX_CLEN`, `jchuff.c`). */
  const tooDeep = (): number[] => {
    const freq = new Array<number>(256).fill(0);
    let a = 1;
    let b = 1;
    for (let symbol = 255; symbol > 255 - 33; symbol--) {
      freq[symbol] = a;
      [a, b] = [b, a + b];
    }
    return freq;
  };

  it("builds no table from counts whose tree is deeper than 32 bits, rather than one that misses a symbol", () => {
    const freq = tooDeep();
    expect(freq.filter((count) => count > 0).length).toBe(33);
    expect(freq.reduce((sum, count) => sum + count, 0)).toBe(9_227_464);
    const spec = optimalHuffmanSpec(freq);
    expect(spec === undefined ? "no table" : `${spec.values.length} symbols listed`).toBe("no table");
    // One symbol fewer and the tree fits: a table of all 32.
    freq[255] = 0;
    const fits = optimalHuffmanSpec(freq);
    expect(fits?.values.length).toBe(32);
    expect(huffmanProblem(fits!)).toBeUndefined();
  });

  it("falls back to the example tables for the whole image when one of its four tables cannot be built", () => {
    const usual = new Array<number>(256).fill(0);
    usual[0] = 10;
    usual[1] = 3;
    expect(optimalTableSet([usual, tooDeep(), usual, usual])).toBe(FIXED_TABLES);
    const built = optimalTableSet([usual, usual, usual, usual]);
    expect(built).not.toBe(FIXED_TABLES);
    expect(built.specs.map((spec) => Array.from(spec.values))).toEqual(new Array(4).fill([0, 1]));
  });
});
