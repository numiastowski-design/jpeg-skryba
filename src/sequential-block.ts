/** The coding of one block of a sequential Huffman scan (T.81 F.2.2.1 DC difference, F.2.2.2 AC run-length), as
 *  jpeg-js's `decodeBaseline` reads it: the DC prediction is never bounded, and stored wrapped to 16 bits (jpeg-js
 *  keeps a plain number, we keep 32 bits: the 16 low bits are the same); a coefficient index past 63 (a run too long) is decoded and dropped; only the non-zero coefficients are written (the
 *  band starts at zero), and each marks its row and column in the shape of the block (`ScanMember.shape`), for the
 *  transform.
 *  NOT here: the order of the blocks and the restarts (`scan-loop.ts`). */

import type { EntropyReader } from "./entropy-reader";
import { decodeHuffmanSymbol, peekCoefficient } from "./huffman";
import type { BlockDecoder, ScanMember } from "./scan-loop";
import { ZIGZAG_PLACE_AND_SHAPE } from "./block-shape";

export function sequentialBlocks(memberCount: number): BlockDecoder {
  // 32 bits hold a prediction: only its 16 low bits are ever stored.
  const predictors = new Int32Array(memberCount);
  return {
    startInterval: () => predictors.fill(0),
    decode(reader: EntropyReader, member: ScanMember, offset: number, index: number): void {
      const band = member.band;
      const size = decodeHuffmanSymbol(reader, member.dc!);
      const diff = size === 0 ? 0 : reader.receiveAndExtend(size);
      predictors[index]! += diff;
      band[offset] = predictors[index]!;
      let k = 1;
      let shape = 0;
      const ac = member.ac!;
      const places = ZIGZAG_PLACE_AND_SHAPE;
      while (k < 64) {
        // Most coefficients are small and their codes short: code and value come from one lookup, and so do the
        // end of the block and a run of 16 zeros (no value).
        const whole = peekCoefficient(reader, ac);
        if (whole !== 0) {
          reader.skip(whole & 15);
          const run = (whole >> 4) & 15;
          if (whole >> 8 === 0) {
            if (run < 15) break;
            k += 16;
            continue;
          }
          k += run;
          if (k < 64) {
            const place = places[k]!;
            band[offset + (place & 63)] = whole >> 8;
            shape |= place;
          }
          k += 1;
          continue;
        }
        const symbol = decodeHuffmanSymbol(reader, ac);
        const magnitude = symbol & 15;
        const run = symbol >> 4;
        if (magnitude === 0) {
          if (run < 15) break;
          k += 16;
          continue;
        }
        k += run;
        const value = reader.receiveAndExtend(magnitude);
        if (k < 64) {
          const place = places[k]!;
          band[offset + (place & 63)] = value;
          shape |= place;
        }
        k += 1;
      }
      if (member.shape !== undefined) member.shape[offset >> 6] = shape >> 6;
    },
  };
}
