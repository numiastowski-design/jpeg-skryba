/** The bytes the encoder writes: whole bytes for the headers, bits for the entropy-coded segment.
 *  NOT here: what is written (`encode.ts`). */

/**
 * OUTPUT BUFFER. Grows by doubling, so it never holds more than twice the
 * bytes written. The bytes written are bounded by the input: per 8×8 block,
 * a DC (16-bit code, 11 extra bits) and at most 63 AC (16-bit code, 10 extra
 * bits), 1 665 bits, at most 209 bytes, twice that with byte stuffing; six
 * blocks per 256 pixels, so under 10 bytes per pixel against 4 bytes of input.
 */
export class ByteWriter {
  #bytes: Uint8Array;
  #length = 0;
  /** Pending bits, most significant first, fewer than 8 between calls. */
  #acc = 0;
  #accBits = 0;

  constructor(initial: number) {
    this.#bytes = new Uint8Array(initial);
  }

  byte(value: number): void {
    if (this.#length === this.#bytes.length) {
      const grown = new Uint8Array(this.#bytes.length * 2);
      grown.set(this.#bytes);
      this.#bytes = grown;
    }
    this.#bytes[this.#length++] = value;
  }

  word(value: number): void {
    this.byte((value >> 8) & 0xff);
    this.byte(value & 0xff);
  }

  bytes(values: ArrayLike<number>): void {
    for (let i = 0; i < values.length; i++) this.byte(values[i]!);
  }

  /** `count` (≤ 16) low bits of `value` into the entropy-coded segment; a
   *  0xFF byte is followed by a stuffed 0x00 (T.81 F.1.2.3). */
  bits(value: number, count: number): void {
    this.#acc = (this.#acc << count) | (value & ((1 << count) - 1));
    this.#accBits += count;
    while (this.#accBits >= 8) {
      this.#accBits -= 8;
      const byte = (this.#acc >> this.#accBits) & 0xff;
      this.byte(byte);
      if (byte === 0xff) this.byte(0);
    }
    this.#acc &= (1 << this.#accBits) - 1;
  }

  /** Pads a partial last byte of the entropy-coded segment with 1-bits (T.81 F.1.2.3); an aligned end gets nothing. */
  padToByte(): void {
    if (this.#accBits === 0) return;
    const count = 8 - this.#accBits;
    this.bits((1 << count) - 1, count);
  }

  result(): Uint8Array {
    return this.#bytes.slice(0, this.#length);
  }
}
