/** The bit reader of a JPEG entropy-coded segment (T.81 F.2.2.4 NEXTBIT, F.2.2.1 RECEIVE and EXTEND).
 *  Decides: the order of the bits (most significant first), the stuffed zero after 0xff, the refusal of a marker inside
 *  the data, and the bits past the end of the bytes, which read as zeros. That last rule is jpeg-js's (it
 *  reads `undefined` there and its bit operations turn it into 0): kept, so a stream cut short decodes, or fails, as
 *  it does there.
 *  Speed: the bytes are loaded ahead into a window of up to 32 bits, so a Huffman code is found by one table lookup
 *  (`huffman.ts`) rather than bit by bit. What a caller sees is what a reader taking one byte at a time would show:
 *  a marker is refused only when one of its bits is asked for, and `offset` counts a byte once its first bit is read.
 *  Its state is open to the one loop that holds it in local variables over a run of blocks and gives it back
 *  (`sequential-block.ts`, `restore`); nothing else writes it.
 *  NOT here: the Huffman codes (`huffman.ts`), the restart markers (`scan-loop.ts`). */

import { JpegDataError } from "./errors";

export class EntropyReader {
  /** The window: its `count` low bits are the bits loaded and not read yet, the oldest highest. */
  window = 0;
  count = 0;
  /** The next byte to load into the window. */
  next: number;
  /** Whether the next byte is a marker: nothing more is loaded, and a read past the window is refused. */
  blocked = false;

  constructor(
    readonly data: Uint8Array,
    offset: number,
  ) {
    this.next = offset;
  }

  /** The next byte to read: the byte after the last one a bit was read from (and after its stuffed zero). Past the end
   *  of `data` once the reader has read zeros there. */
  get offset(): number {
    // The whole bytes still in the window were loaded but not read; a 0xff there was loaded with its stuffed zero.
    let offset = this.next;
    for (let unread = this.count >> 3, shift = 0; unread > 0; unread -= 1, shift += 8)
      offset -= ((this.window >>> shift) & 0xff) === 0xff ? 2 : 1;
    return offset;
  }

  /** Moves the reader: the next bit is the first of byte `offset`. */
  set offset(offset: number) {
    this.next = offset;
    this.window = 0;
    this.count = 0;
    this.blocked = false;
  }

  /** Takes back a state read from the reader and carried on outside it, by the reader's own rules. */
  restore(window: number, count: number, next: number, blocked: boolean): void {
    this.window = window;
    this.count = count;
    this.next = next;
    this.blocked = blocked;
  }

  readBit(): number {
    if (this.count === 0) this.need(1);
    this.count -= 1;
    return (this.window >>> this.count) & 1;
  }

  /** The next 16 bits without reading them; where a marker stands within them, the bits from it on are zeros. */
  peek16(): number {
    if (this.count < 16 && !this.blocked) this.fill();
    const count = this.count;
    return count >= 16 ? (this.window >>> (count - 16)) & 0xffff : (this.window << (16 - count)) & 0xffff;
  }

  /** Reads `length` bits (at most 16) seen by `peek16`; refused when a marker stands within them. */
  skip(length: number): void {
    if (length > this.count) throw new JpegDataError("unexpected-marker");
    this.count -= length;
  }

  /** `length` bits as an unsigned number, most significant first (RECEIVE). The 32-bit wrap of a length above 31 is
   *  jpeg-js's, kept. */
  receive(length: number): number {
    if (length > 16) {
      let value = 0;
      for (let left = length; left > 0; left -= 1) value = (value << 1) | this.readBit();
      return value;
    }
    if (length === 0) return 0;
    if (this.count < length) this.need(length);
    this.count -= length;
    return (this.window >>> this.count) & ((1 << length) - 1);
  }

  /** `length` bits extended to a signed value (RECEIVE then EXTEND). The shifts are JavaScript's, counted modulo 32,
   *  as in jpeg-js: they only matter for a symbol no conforming table holds. */
  receiveAndExtend(length: number): number {
    const value = this.receive(length);
    if (value >= 1 << (length - 1)) return value;
    return value + (-1 << length) + 1;
  }

  /** Drops the bits left in the current byte: the next read starts on a byte boundary (before a marker). */
  discardBits(): void {
    const boundary = this.offset;
    this.offset = boundary;
  }

  /** Makes `length` bits (at most 16) available; refused when a marker stands before them. */
  private need(length: number): void {
    if (!this.blocked) this.fill();
    if (this.count < length) throw new JpegDataError("unexpected-marker");
  }

  /** Loads bytes until the window holds more than 24 bits, or the next byte is a marker. Tried and dropped
   *  (02/12/2026, measured): the window, its count and the position held in locals for the loop, no gain. */
  private fill(): void {
    const data = this.data;
    const length = data.length;
    while (this.count <= 24) {
      const position = this.next;
      const byte = position < length ? data[position]! : 0;
      if (byte === 0xff) {
        if (position + 1 < length && data[position + 1] !== 0) {
          this.blocked = true;
          return;
        }
        this.next = position + 2;
      } else this.next = position + 1;
      this.window = (this.window << 8) | byte;
      this.count += 8;
    }
  }
}
