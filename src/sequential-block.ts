/** The coding of the blocks of a sequential Huffman scan (T.81 F.2.2.1 DC difference, F.2.2.2 AC run-length), as
 *  jpeg-js's `decodeBaseline` reads it: the DC prediction is never bounded, and stored wrapped to 16 bits (jpeg-js
 *  keeps a plain number, we keep 32 bits: the 16 low bits are the same); a coefficient index past 63 (a run too long)
 *  is decoded and dropped; only the non-zero coefficients are written (the band starts at zero), and each marks its
 *  row and column in the shape of the block (`RunMember.shape`), for the transform.
 *  Each coefficient is written dequantized, the 16 bits jpeg-js would keep of it times the step of its place, by
 *  `Math.imul`: 16 bits times a step of at most 16 bits (T.81 B.2.4.1) stays within 32, and the plain product, a
 *  floating-point number to V8, cost a conversion at every use (9 % of a decode, measured). The scan sees every
 *  value, so it also tells in the shape whether all of them stay within the bound of the transform's 32-bit lines
 *  (`ShapeBit.RANGE_TOLD`): the transform then works in place, without reading the block first.
 *  Speed: the blocks are decoded a run of units at a time (the MCUs of a row, up to the next restart), with the state
 *  of the bit reader (`entropy-reader.ts`) held in local variables for the whole run, and its common steps written
 *  out here: loading bytes, looking 16 bits ahead, passing a code and its value. Read through the reader's methods,
 *  a block at a time, the same steps kept its state in an object read and written at every symbol. Each step is the
 *  reader's own rule, to the bit and to the refusal; the uncommon ones (a value longer than the bits loaded, a size no
 *  conforming table holds) hand the state back to the reader and take it again.
 *  For the tolerant reading (`lenient-scan.ts`), which hands a `DamageReport`, the two things jpeg-js and libjpeg read
 *  differently in a damaged stream are read as libjpeg reads them (`decode_mcu_slow`, jdhuff.c), and reported: bits
 *  that are no code pass 17 bits and count as a symbol 0; a coefficient whose index is past 63 is written at
 *  index 63. Both are tested where the plain reading already refused or dropped: nothing is added to the path of a
 *  sound stream.
 *  NOT here: the order of the units and the restarts (`scan-loop.ts`). */

import { ShapeBit, ZIGZAG_PLACE_AND_SHAPE } from "./block-shape";
import type { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";
import { BAD_CODE_BITS, longCodeOf, Lookup } from "./huffman";
import { IntLines } from "./inverse-dct-islow";
import type { RunDecoder, RunMember } from "./scan-loop";

/** Who is told of the two things a damaged stream holds that libjpeg reads through. A block decoder handed one reads
 *  them as libjpeg does. */
export interface DamageReport {
  /** Bits that are no code of the table. */
  readonly badCode: () => void;
  /** A coefficient whose index is past 63. */
  readonly overrun: () => void;
}

export function sequentialBlocks(memberCount: number, damage?: DamageReport): RunDecoder {
  // 32 bits hold a prediction: only its 16 low bits are ever stored.
  const predictors = new Int32Array(memberCount);
  return {
    startInterval: () => predictors.fill(0),
    decodeRun(
      reader: EntropyReader,
      members: readonly RunMember[],
      column: number,
      count: number,
      single: boolean,
    ): void {
      const data = reader.data;
      const length = data.length;
      const places = ZIGZAG_PLACE_AND_SHAPE;
      // The reader's state (`EntropyReader`): the window, the bits it holds, the next byte, a marker met.
      let window = reader.window;
      let bits = reader.count;
      let next = reader.next;
      let blocked = reader.blocked;
      for (let unit = column; unit < column + count; unit += 1) {
        for (let index = 0; index < members.length; index += 1) {
          const member = members[index]!;
          const component = member.component;
          const h = single ? 1 : component.h;
          const v = single ? 1 : component.v;
          const band = member.band;
          const shapes = member.shape;
          const steps = member.quantization;
          const dcStep = steps[0]!;
          const dc = member.dc;
          const ac = member.ac;
          const coefficient = ac.coefficient;
          for (let row = 0; row < v; row += 1) {
            const first = 64 * (row * component.blocksPerLineForMcu + unit * h);
            for (let offset = first; offset < first + 64 * h; offset += 64) {
              // The DC difference: `peek16`, a code, then its value.
              if (bits < 16 && !blocked) {
                do {
                  const byte = next < length ? data[next]! : 0;
                  if (byte === 0xff) {
                    if (next + 1 < length && data[next + 1] !== 0) {
                      blocked = true;
                      break;
                    }
                    next += 2;
                  } else next += 1;
                  window = (window << 8) | byte;
                  bits += 8;
                } while (bits <= 24);
              }
              let ahead = bits >= 16 ? (window >>> (bits - 16)) & 0xffff : (window << (16 - bits)) & 0xffff;
              let entry = dc.lookup[ahead >> Lookup.PEEK_SHIFT]!;
              if (entry === 0) {
                entry = longCodeOf(dc, ahead);
                if (entry === 0) {
                  // No code: a marker within the 16 bits is refused first, as the reader refuses it.
                  if (damage === undefined)
                    throw new JpegDataError(bits < 16 ? "unexpected-marker" : "invalid-huffman-code");
                  damage.badCode();
                  reader.restore(window, bits, next, blocked);
                  reader.receive(BAD_CODE_BITS);
                  window = reader.window;
                  bits = reader.count;
                  next = reader.next;
                  blocked = reader.blocked;
                }
              }
              if (entry >> 8 > bits) throw new JpegDataError("unexpected-marker");
              bits -= entry >> 8;
              const size = entry & 0xff;
              if (size !== 0) {
                let value: number;
                if (size <= bits && size <= 16) {
                  bits -= size;
                  value = (window >>> bits) & ((1 << size) - 1);
                  if (value < 1 << (size - 1)) value += (-1 << size) + 1;
                } else {
                  reader.restore(window, bits, next, blocked);
                  value = reader.receiveAndExtend(size);
                  window = reader.window;
                  bits = reader.count;
                  next = reader.next;
                  blocked = reader.blocked;
                }
                predictors[index]! += value;
              }
              // The 16 low bits of the prediction, as a coefficient is kept, times the step.
              const first = Math.imul((predictors[index]! << 16) >> 16, dcStep);
              band[offset] = first;
              // `wide` gathers the values, each plus the limit of the 32-bit lines: shifted once at the end.
              let wide = first + IntLines.LIMIT;
              let k = 1;
              let shape = 0;
              while (k < 64) {
                if (bits < 16 && !blocked) {
                  do {
                    const byte = next < length ? data[next]! : 0;
                    if (byte === 0xff) {
                      if (next + 1 < length && data[next + 1] !== 0) {
                        blocked = true;
                        break;
                      }
                      next += 2;
                    } else next += 1;
                    window = (window << 8) | byte;
                    bits += 8;
                  } while (bits <= 24);
                }
                ahead = bits >= 16 ? (window >>> (bits - 16)) & 0xffff : (window << (16 - bits)) & 0xffff;
                // Most coefficients are small and their codes short: code and value come from one lookup, and so do
                // the end of the block and a run of 16 zeros (no value).
                const whole = coefficient[ahead >> Lookup.PEEK_SHIFT]!;
                if (whole !== 0) {
                  if ((whole & 15) > bits) throw new JpegDataError("unexpected-marker");
                  bits -= whole & 15;
                  const run = (whole >> 4) & 15;
                  if (whole >> 8 === 0) {
                    if (run < 15) break;
                    k += 16;
                    continue;
                  }
                  k += run;
                  if (k < 64) {
                    const place = places[k]!;
                    const scaled = Math.imul(whole >> 8, steps[place & 63]!);
                    band[offset + (place & 63)] = scaled;
                    shape |= place;
                    wide |= scaled + IntLines.LIMIT;
                  } else if (damage !== undefined) {
                    damage.overrun();
                    const scaled = Math.imul(whole >> 8, steps[63]!);
                    band[offset + 63] = scaled;
                    shape |= places[63]!;
                    wide |= scaled + IntLines.LIMIT;
                  }
                  k += 1;
                  continue;
                }
                entry = ac.lookup[ahead >> Lookup.PEEK_SHIFT]!;
                if (entry === 0) {
                  entry = longCodeOf(ac, ahead);
                  if (entry === 0) {
                    // No code: a marker within the 16 bits is refused first, as the reader refuses it.
                    if (damage === undefined)
                      throw new JpegDataError(bits < 16 ? "unexpected-marker" : "invalid-huffman-code");
                    damage.badCode();
                    reader.restore(window, bits, next, blocked);
                    reader.receive(BAD_CODE_BITS);
                    window = reader.window;
                    bits = reader.count;
                    next = reader.next;
                    blocked = reader.blocked;
                  }
                }
                if (entry >> 8 > bits) throw new JpegDataError("unexpected-marker");
                bits -= entry >> 8;
                const magnitude = entry & 15;
                const run = (entry >> 4) & 15;
                if (magnitude === 0) {
                  if (run < 15) break;
                  k += 16;
                  continue;
                }
                k += run;
                let value: number;
                if (magnitude <= bits) {
                  bits -= magnitude;
                  value = (window >>> bits) & ((1 << magnitude) - 1);
                  if (value < 1 << (magnitude - 1)) value += (-1 << magnitude) + 1;
                } else {
                  reader.restore(window, bits, next, blocked);
                  value = reader.receiveAndExtend(magnitude);
                  window = reader.window;
                  bits = reader.count;
                  next = reader.next;
                  blocked = reader.blocked;
                }
                if (k < 64) {
                  const place = places[k]!;
                  const scaled = Math.imul(value, steps[place & 63]!);
                  band[offset + (place & 63)] = scaled;
                  shape |= place;
                  wide |= scaled + IntLines.LIMIT;
                } else if (damage !== undefined) {
                  damage.overrun();
                  const scaled = Math.imul(value, steps[63]!);
                  band[offset + 63] = scaled;
                  shape |= places[63]!;
                  wide |= scaled + IntLines.LIMIT;
                }
                k += 1;
              }
              if (shapes !== undefined) {
                const told = wide >>> IntLines.SHIFT === 0 ? ShapeBit.RANGE_TOLD : ShapeBit.RANGE_TOLD | ShapeBit.WIDE;
                shapes[offset >> 6] = (shape >> 6) | told;
              }
            }
          }
        }
      }
      reader.restore(window, bits, next, blocked);
    },
  };
}
