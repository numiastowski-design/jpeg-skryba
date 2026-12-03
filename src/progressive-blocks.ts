/** The coding of one block in each kind of progressive Huffman scan (T.81 G.1.2): DC first and DC refinement
 *  (G.1.2.1), AC first and AC refinement with end-of-band runs (G.1.2.2), `Al` being the point transform. Every rule
 *  is jpeg-js's (`decodeDCFirst`, `decodeDCSuccessive`, `decodeACFirst`, `decodeACSuccessive`), for the
 *  same coefficients on every stream, malformed ones included:
 *  - the coefficients are 16-bit (`Int16Array`): every store wraps, as there;
 *  - an index past 63 reads as zero and drops its store (a spectral end above 63, a run too long);
 *  - the end-of-band run starts again at each restart interval, the AC refinement's state does not, and its zero-run
 *    count starts again at each block;
 *  - an AC refinement symbol whose size is neither 0 nor 1 is refused.
 *  For the tolerant reading (`lenient-scan.ts`), which hands a `DamageReport`, a damaged stream is read as libjpeg
 *  reads it (jdphuff.c), and what it holds reported: bits that are no code count as a symbol 0; a coefficient whose index is past
 *  63 is written at index 63; and an AC refinement is libjpeg's own (`acRefineBlocksAsLibjpeg`), whose rules on a
 *  damaged stream are not jpeg-js's.
 *  NOT here: the order of the blocks and the restarts (`scan-loop.ts`). */

import type { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";
import { decodeHuffmanSymbol, peekCoefficient } from "./huffman";
import type { BlockDecoder, ScanMember } from "./scan-loop";
import type { DamageReport } from "./sequential-block";
import { ZIGZAG_TO_NATURAL } from "./zigzag";

/** DC first scan: the difference, shifted left by `Al`, added to the member's prediction. */
export function dcFirstBlocks(memberCount: number, al: number, damage?: DamageReport): BlockDecoder {
  // 32 bits hold a prediction: only its 16 low bits are ever stored.
  const predictors = new Int32Array(memberCount);
  return {
    startInterval: () => predictors.fill(0),
    decode(reader: EntropyReader, member: ScanMember, offset: number, index: number): void {
      const size = decodeHuffmanSymbol(reader, member.dc!, damage?.badCode);
      const diff = size === 0 ? 0 : reader.receiveAndExtend(size) << al;
      predictors[index]! += diff;
      member.band[offset] = predictors[index]!;
    },
  };
}

/** DC refinement scan: one bit, ORed in at `Al`. */
export function dcRefineBlocks(al: number): BlockDecoder {
  return {
    startInterval: () => undefined,
    decode(reader: EntropyReader, member: ScanMember, offset: number): void {
      member.band[offset]! |= reader.readBit() << al;
    },
  };
}

/** AC first scan over zigzag indexes `ss..se`: values times 2^Al, runs of zeros, end-of-band runs. */
export function acFirstBlocks(ss: number, se: number, al: number, damage?: DamageReport): BlockDecoder {
  let endOfBandRun = 0;
  return {
    startInterval: () => (endOfBandRun = 0),
    decode(reader: EntropyReader, member: ScanMember, offset: number): void {
      if (endOfBandRun > 0) {
        endOfBandRun -= 1;
        return;
      }
      const band = member.band;
      const extent = member.extent;
      const table = member.ac!;
      let k = ss;
      while (k <= se) {
        // A short code and its value in one lookup, as in a sequential scan.
        const whole = peekCoefficient(reader, table);
        if (whole >> 8 !== 0) {
          reader.skip(whole & 15);
          k += (whole >> 4) & 15;
          if (k < 64) {
            band[offset + ZIGZAG_TO_NATURAL[k]!] = (whole >> 8) * (1 << al);
            if (extent !== undefined && extent[offset >> 6]! < k) extent[offset >> 6] = k;
          } else if (damage !== undefined) {
            damage.overrun();
            band[offset + 63] = (whole >> 8) * (1 << al);
            if (extent !== undefined) extent[offset >> 6] = 63;
          }
          k += 1;
          continue;
        }
        const symbol = decodeHuffmanSymbol(reader, table, damage?.badCode);
        const size = symbol & 15;
        const run = symbol >> 4;
        if (size === 0) {
          if (run < 15) {
            endOfBandRun = reader.receive(run) + (1 << run) - 1;
            break;
          }
          k += 16;
          continue;
        }
        k += run;
        const value = reader.receiveAndExtend(size) * (1 << al);
        // An index past 63 drops its store.
        if (k < 64) {
          band[offset + ZIGZAG_TO_NATURAL[k]!] = value;
          if (extent !== undefined && extent[offset >> 6]! < k) extent[offset >> 6] = k;
        } else if (damage !== undefined) {
          damage.overrun();
          band[offset + 63] = value;
          if (extent !== undefined) extent[offset >> 6] = 63;
        }
        k += 1;
      }
    },
  };
}

/** AC refinement scan as libjpeg reads it (`decode_mcu_AC_refine`, jdphuff.c), for the tolerant reading. On a sound
 *  stream it gives what `acRefineBlocks` gives; on a damaged one, libjpeg's coefficients: a symbol whose size is
 *  neither 0 nor 1 is reported as no code and places a coefficient all the same; a correction bit changes nothing in a
 *  coefficient that already holds it; a new coefficient whose run of zeros passes the end of the band is written
 *  just after the band (at index 63 past it); and a run does not carry into the next block. */
export function acRefineBlocksAsLibjpeg(ss: number, end: number, al: number, damage: DamageReport): BlockDecoder {
  // libjpeg stops on a band that ends past the block: here it ends with the block.
  const se = Math.min(end, 63);
  let endOfBandRun = 0;
  const plus = 1 << al;
  const minus = -1 << al;
  /** The correction bit of a coefficient that is not zero. */
  const correct = (reader: EntropyReader, band: Int16Array, position: number, value: number): void => {
    if (reader.readBit() !== 0 && (value & plus) === 0) band[position] = value + (value >= 0 ? plus : minus);
  };
  return {
    startInterval: () => (endOfBandRun = 0),
    decode(reader: EntropyReader, member: ScanMember, offset: number): void {
      const band = member.band;
      const extent = member.extent;
      const table = member.ac!;
      let k = ss;
      if (endOfBandRun === 0) {
        for (; k <= se; k += 1) {
          const symbol = decodeHuffmanSymbol(reader, table, damage.badCode);
          let run = symbol >> 4;
          let placed = 0;
          if ((symbol & 15) !== 0) {
            if ((symbol & 15) !== 1) damage.badCode();
            placed = reader.readBit() !== 0 ? plus : minus;
          } else if (run !== 15) {
            endOfBandRun = (1 << run) + reader.receive(run);
            break;
          }
          // Past the coefficients already there, each with its correction bit, and `run` zeros.
          for (; k <= se; k += 1) {
            const position = offset + ZIGZAG_TO_NATURAL[k]!;
            const value = band[position]!;
            if (value !== 0) correct(reader, band, position, value);
            else if (--run < 0) break;
          }
          if (placed !== 0) {
            if (k > 63) damage.overrun();
            const index = k < 64 ? k : 63;
            band[offset + ZIGZAG_TO_NATURAL[index]!] = placed;
            if (extent !== undefined && extent[offset >> 6]! < index) extent[offset >> 6] = index;
          }
        }
      }
      if (endOfBandRun === 0) return;
      for (; k <= se; k += 1) {
        const position = offset + ZIGZAG_TO_NATURAL[k]!;
        const value = band[position]!;
        if (value !== 0) correct(reader, band, position, value);
      }
      endOfBandRun -= 1;
    },
  };
}

/** The states of an AC refinement (jpeg-js's `successiveACState`). */
const enum Refine {
  Initial = 0,
  SkipZeros = 1,
  SkipZerosThenSet = 2,
  SetNextZero = 3,
  EndOfBand = 4,
}

/** AC refinement scan over zigzag indexes `ss..se` at `Al`: correction bits for the coefficients already non-zero,
 *  new coefficients of +-1 placed after a run of zeros, end-of-band runs. */
export function acRefineBlocks(ss: number, se: number, al: number): BlockDecoder {
  let endOfBandRun = 0;
  let state: Refine = Refine.Initial;
  let nextValue = 0;
  return {
    startInterval: () => (endOfBandRun = 0),
    decode(reader: EntropyReader, member: ScanMember, offset: number): void {
      const band = member.band;
      const extent = member.extent;
      const table = member.ac!;
      const zigzag = ZIGZAG_TO_NATURAL;
      // Past `reach` every coefficient of the block is zero: the last one an AC scan has written (index 63 at most).
      let reach = ss > 0 && extent !== undefined ? extent[offset >> 6]! : 63;
      let run = 0;
      let k = ss;
      while (k <= se && state !== Refine.EndOfBand) {
        if (state === Refine.Initial) {
          const symbol = decodeHuffmanSymbol(reader, table);
          const size = symbol & 15;
          run = symbol >> 4;
          if (size === 0) {
            if (run < 15) {
              endOfBandRun = reader.receive(run) + (1 << run);
              state = Refine.EndOfBand;
            } else {
              run = 16;
              state = Refine.SkipZeros;
            }
          } else {
            if (size !== 1) throw new JpegDataError("invalid-huffman-code");
            nextValue = reader.receiveAndExtend(size);
            state = run !== 0 ? Refine.SkipZerosThenSet : Refine.SetNextZero;
          }
          continue;
        }
        if (k > reach) {
          // Only zeros from here on: nothing to read in the block.
          if (state === Refine.SetNextZero) {
            // An index past 63 drops its store.
            if (k < 64) {
              band[offset + zigzag[k]!] = nextValue << al;
              if (extent !== undefined) extent[offset >> 6] = k;
              reach = k;
            }
            state = Refine.Initial;
            k += 1;
            continue;
          }
          // A run of zeros is passed at once. A run that is not counted down to zero within the band (it starts
          // again at 0 in each block, the state does not) passes the rest of it, as it does one zero at a time.
          const left = se - k + 1;
          if (run > 0 && run <= left) {
            k += run;
            run = 0;
            state = state === Refine.SkipZerosThenSet ? Refine.SetNextZero : Refine.Initial;
          } else {
            run -= left;
            k += left;
          }
          continue;
        }
        const position = offset + zigzag[k]!;
        const value = band[position]!;
        if (value !== 0) band[position] = value + (reader.readBit() << al) * (value < 0 ? -1 : 1);
        else if (state === Refine.SkipZeros || state === Refine.SkipZerosThenSet) {
          run -= 1;
          if (run === 0) state = state === Refine.SkipZerosThenSet ? Refine.SetNextZero : Refine.Initial;
        } else {
          band[position] = nextValue << al;
          if (extent !== undefined && extent[offset >> 6]! < k) extent[offset >> 6] = k;
          state = Refine.Initial;
        }
        k += 1;
      }
      if (state !== Refine.EndOfBand) return;
      // Within an end-of-band run, the rest of the block only takes the correction bits of its non-zero coefficients:
      // none past the last coefficient an AC scan has written.
      const last = Math.min(se, reach);
      for (; k <= last; k += 1) {
        const position = offset + zigzag[k]!;
        const value = band[position]!;
        if (value !== 0) band[position] = value + (reader.readBit() << al) * (value < 0 ? -1 : 1);
      }
      endOfBandRun -= 1;
      if (endOfBandRun === 0) state = Refine.Initial;
    },
  };
}
