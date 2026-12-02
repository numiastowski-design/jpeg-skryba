/** The table built from symbol counts (T.81 annex K.2): usable by any decoder (codes of 16 bits at most, the all-1
 *  code left free, counts that agree with the values), whatever the counts. */
import { describe, expect, it } from "vitest";

import { optimalHuffmanSpec } from "./encode-huffman";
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
    const spec = optimalHuffmanSpec(freq);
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
    const single = optimalHuffmanSpec(one);
    expect(Array.from(single.values)).toEqual([7]);
    expect(Array.from(single.counts)).toEqual([1, ...new Array<number>(15).fill(0)]);
    expect(huffmanProblem(single)).toBeUndefined();
    expect(huffmanProblem(optimalHuffmanSpec(new Array<number>(256).fill(0)))).toBeUndefined();
    // The check itself sees a bad table: two codes of length 1 leave no room (the second is the all-1 code).
    expect(huffmanProblem({ counts: [2, ...new Array<number>(15).fill(0)], values: [1, 2] })).toBeDefined();
  });
});
