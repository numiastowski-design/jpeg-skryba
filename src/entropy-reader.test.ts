/** The bit reader of the entropy-coded segments (T.81 F.2.2.4, F.2.2.5): bits MSB first, the stuffed zero after 0xff
 *  skipped, any other marker inside the data refused, zeros past the end of the bytes (jpeg-js reads
 *  `undefined` there, which counts as zero bits). */
import { describe, expect, it } from "vitest";

import { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";

const bitsOf = (reader: EntropyReader, count: number): number[] =>
  Array.from({ length: count }, () => reader.readBit());

describe("the entropy-coded segment reader", () => {
  it("reads the bits of each byte from the most significant", () => {
    expect(bitsOf(new EntropyReader(new Uint8Array([0b1010_0110]), 0), 8)).toEqual([1, 0, 1, 0, 0, 1, 1, 0]);
  });

  it("skips the zero stuffed after a 0xff byte", () => {
    const reader = new EntropyReader(new Uint8Array([0xff, 0x00, 0x80]), 0);
    expect(bitsOf(reader, 9)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(reader.offset).toBe(3);
  });

  it("refuses a marker met inside the coded data", () => {
    const reader = new EntropyReader(new Uint8Array([0xff, 0xd9]), 0);
    expect(() => reader.readBit()).toThrow(JpegDataError);
  });

  it("reads zero bits past the end of the bytes", () => {
    const reader = new EntropyReader(new Uint8Array([0xff, 0x00]), 0);
    expect(bitsOf(reader, 12)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
  });

  it("extends a received value to its sign (T.81 F.2.2.1, EXTEND)", () => {
    // 3 bits "010" = 2, below 2^(3-1): the value is 2 - 7 = -5. 3 bits "110" = 6: positive.
    expect(new EntropyReader(new Uint8Array([0b0101_1000]), 0).receiveAndExtend(3)).toBe(-5);
    expect(new EntropyReader(new Uint8Array([0b1100_0000]), 0).receiveAndExtend(3)).toBe(6);
  });

  it("takes back a state carried on outside it: the bits follow on from there", () => {
    const data = new Uint8Array([0b1010_0110, 0xff, 0x00, 0b0100_0000, 0xff, 0xd9]);
    const first = new EntropyReader(data, 0);
    expect(first.receive(3)).toBe(0b101);
    // A second reader given the first one's state reads what the first would: 00110 then eight ones, then 01.
    const second = new EntropyReader(data, 0);
    second.restore(first.window, first.count, first.next, first.blocked);
    expect([second.receive(5), second.receive(8), second.receive(2)]).toEqual([0b00110, 0xff, 0b01]);
    expect(second.offset).toBe(4);
  });

  it("starts the next byte after the bits are discarded at a restart", () => {
    const reader = new EntropyReader(new Uint8Array([0b1000_0000, 0b0100_0000]), 0);
    reader.readBit();
    reader.discardBits();
    expect(bitsOf(reader, 2)).toEqual([0, 1]);
  });
});
