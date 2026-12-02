/** The marker segments of a JPEG (T.81 B.2), read field by field as jpeg-js reads them. */
import { describe, expect, it } from "vitest";

import { JpegDataError } from "./errors";
import {
  adobeTransformOf,
  readDataBlock,
  readFrameHeader,
  readHuffmanTables,
  readQuantizationTables,
  readScanHeader,
  SegmentCursor,
} from "./segments";

const cursorOn = (bytes: readonly number[]): SegmentCursor => new SegmentCursor(Uint8Array.from(bytes), 0);

describe("the marker segments", () => {
  it("reads an 8-bit quantization table from zigzag into natural order (B.2.4.1)", () => {
    const zigzag = Array.from({ length: 64 }, (_, k) => k + 1);
    const tables: [number, Int32Array][] = [];
    const cursor = cursorOn([0, 67, 0x02, ...zigzag]);
    readQuantizationTables(cursor, (id, table) => tables.push([id, table]));
    expect(cursor.offset).toBe(67);
    expect(tables.map(([id]) => id)).toEqual([2]);
    // Natural position 8 (row 1, column 0) is zigzag index 2; natural 1 is zigzag 1.
    expect([tables[0]![1][0], tables[0]![1][1], tables[0]![1][8], tables[0]![1][63]]).toEqual([1, 2, 3, 64]);
  });

  it("reads a 16-bit quantization table", () => {
    const words = Array.from({ length: 64 }, () => [0x01, 0x00]).flat();
    const tables: Int32Array[] = [];
    readQuantizationTables(cursorOn([0, 131, 0x10, ...words]), (_, table) => tables.push(table));
    expect(tables[0]![0]).toBe(256);
  });

  it("refuses a quantization table of another precision", () => {
    expect(() => readQuantizationTables(cursorOn([0, 3, 0x20]), () => undefined)).toThrow(JpegDataError);
  });

  it("reads the Huffman tables of one segment, each with its class and id", () => {
    const counts = [0, 2, ...Array.from({ length: 14 }, () => 0)];
    const seen: [string, number, number][] = [];
    const cursor = cursorOn([0, 2 + 2 * 19, 0x00, ...counts, 4, 5, 0x11, ...counts, 6, 7]);
    readHuffmanTables(cursor, (tableClass, id, table, symbols) =>
      seen.push([tableClass, id, table.values[1]! + symbols]),
    );
    expect(seen).toEqual([
      ["dc", 0, 5 + 2],
      ["ac", 1, 7 + 2],
    ]);
    expect(cursor.offset).toBe(40);
  });

  it("reads a frame header: precision, size, and each component's sampling factors", () => {
    const header = readFrameHeader(cursorOn([0, 17, 8, 0, 48, 0, 64, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
    expect(header).toEqual({
      precision: 8,
      height: 48,
      width: 64,
      components: [
        { id: 1, h: 2, v: 2, quantizationId: 0 },
        { id: 2, h: 1, v: 1, quantizationId: 1 },
        { id: 3, h: 1, v: 1, quantizationId: 1 },
      ],
    });
  });

  it("refuses a sampling factor of zero", () => {
    expect(() => readFrameHeader(cursorOn([0, 11, 8, 0, 8, 0, 8, 1, 1, 0x01, 0]))).toThrow(JpegDataError);
  });

  it("reads a scan header: each component's table ids, the spectral selection and the successive approximation", () => {
    const cursor = cursorOn([0, 12, 3, 1, 0x00, 2, 0x11, 3, 0x11, 1, 5, 0x21]);
    expect(readScanHeader(cursor)).toEqual({
      components: [
        { id: 1, dcTable: 0, acTable: 0 },
        { id: 2, dcTable: 1, acTable: 1 },
        { id: 3, dcTable: 1, acTable: 1 },
      ],
      spectralStart: 1,
      spectralEnd: 5,
      approximationHigh: 2,
      approximationLow: 1,
    });
    expect(cursor.offset).toBe(12);
  });

  it("skips a data block, cut at the end of the bytes", () => {
    const cursor = cursorOn([0, 10, 1, 2]);
    expect([...readDataBlock(cursor)]).toEqual([1, 2]);
    expect(cursor.offset).toBe(4);
  });

  it("reads the transform code of an Adobe APP14 block, nothing from another block", () => {
    expect(adobeTransformOf(Uint8Array.from([0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 2]))).toBe(2);
    expect(adobeTransformOf(Uint8Array.from([0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100]))).toBe(0);
    expect(adobeTransformOf(Uint8Array.from([0x4a, 0x46, 0x49, 0x46, 0]))).toBeUndefined();
  });
});
