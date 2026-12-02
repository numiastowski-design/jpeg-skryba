/** The zigzag order of the 64 DCT coefficients (T.81 A.3.6, Figure A.6): entry k is the natural (row-major) position of
 *  the k-th coefficient in coded order. Read by the quantization tables and the coefficient decoding. */
export const ZIGZAG_TO_NATURAL: Readonly<Int32Array> = Int32Array.from([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47,
  55, 62, 63,
]);

/** The inverse reading: entry n is the place in coded order of the coefficient at the natural position n. Read by the
 *  encoder, which computes its blocks in natural order and writes them in coded order. */
export const NATURAL_TO_ZIGZAG: Readonly<Int32Array> = (() => {
  const position = new Int32Array(64);
  for (let k = 0; k < 64; k += 1) position[ZIGZAG_TO_NATURAL[k]!] = k;
  return position;
})();
