/** The coding of the blocks of a sequential Huffman scan (T.81 F.2.2.1 DC difference, F.2.2.2 AC run-length), as
 *  jpeg-js's `decodeBaseline` reads it: the DC prediction is never bounded, and stored wrapped to 16 bits (jpeg-js
 *  keeps a plain number, we keep 32 bits: the 16 low bits are the same); a coefficient index past 63 (a run too long)
 *  is decoded and dropped; only the non-zero coefficients are written (the band starts at zero), and each marks its
 *  row and column in the shape of the block (`ScanMember.shape`), for the transform.
 *  Speed: the blocks are decoded a run of units at a time (the MCUs of a row, up to the next restart), with the state
 *  of the bit reader (`entropy-reader.ts`) held in local variables for the whole run, and its common steps written
 *  out here: loading bytes, looking 16 bits ahead, passing a code and its value. Read through the reader's methods,
 *  a block at a time, the same steps kept its state in an object read and written at every symbol. Each step is the
 *  reader's own rule, to the bit and to the refusal; the uncommon ones (a value longer than the bits loaded, a size no
 *  conforming table holds) hand the state back to the reader and take it again.
 *  NOT here: the order of the units and the restarts (`scan-loop.ts`). */

import { ZIGZAG_PLACE_AND_SHAPE } from "./block-shape";
import type { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";
import { longCodeOf, Lookup } from "./huffman";
import type { RunDecoder, ScanMember } from "./scan-loop";

export function sequentialBlocks(memberCount: number): RunDecoder {
  // 32 bits hold a prediction: only its 16 low bits are ever stored.
  const predictors = new Int32Array(memberCount);
  return {
    startInterval: () => predictors.fill(0),
    decodeRun(
      reader: EntropyReader,
      members: readonly ScanMember[],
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
          const dc = member.dc!;
          const ac = member.ac!;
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
                // No code: a marker within the 16 bits is refused first, as the reader refuses it.
                if (entry === 0) throw new JpegDataError(bits < 16 ? "unexpected-marker" : "invalid-huffman-code");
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
              band[offset] = predictors[index]!;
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
                    band[offset + (place & 63)] = whole >> 8;
                    shape |= place;
                  }
                  k += 1;
                  continue;
                }
                entry = ac.lookup[ahead >> Lookup.PEEK_SHIFT]!;
                if (entry === 0) {
                  entry = longCodeOf(ac, ahead);
                  // No code: a marker within the 16 bits is refused first, as the reader refuses it.
                  if (entry === 0) throw new JpegDataError(bits < 16 ? "unexpected-marker" : "invalid-huffman-code");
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
                  band[offset + (place & 63)] = value;
                  shape |= place;
                }
                k += 1;
              }
              if (shapes !== undefined) shapes[offset >> 6] = shape >> 6;
            }
          }
        }
      }
      reader.restore(window, bits, next, blocked);
    },
  };
}
