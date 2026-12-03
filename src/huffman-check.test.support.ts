/** What makes a DHT table unusable to a decoder, for the encoder's tests. */

/** What makes a DHT table unusable to a decoder (T.81 C.2, code generation): counts that disagree with the values, a
 *  code that does not fit its length, or the all-1 code of a length, which T.81 F.1.2.1.3 reserves. `undefined` when
 *  usable. */
export const huffmanProblem = (spec: { counts: ArrayLike<number>; values: ArrayLike<number> }): string | undefined => {
  const counts = Array.from(spec.counts);
  if (counts.length !== 16) return "not 16 counts";
  if (counts.reduce((sum, count) => sum + count, 0) !== spec.values.length) return "counts disagree with the values";
  let code = 0;
  for (let size = 1; size <= 16; size++) {
    for (let index = 0; index < counts[size - 1]!; index++) {
      if (code >= (1 << size) - 1) return `the all-1 code or longer at length ${size}`;
      code++;
    }
    code <<= 1;
  }
  return undefined;
};
