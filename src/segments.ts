/** The marker segments of a JPEG (T.81 B.2.2 frame header, B.2.3 scan header, B.2.4.1 DQT, B.2.4.2 DHT, B.2.4.6 APPn),
 *  read field by field in the order jpeg-js reads them, for the same verdicts on a malformed stream: the
 *  frame and scan headers are read by their fields, not skipped by their declared length; a byte past the end reads
 *  as zero (`undefined` there).
 *  NOT here: which segment comes when (`decode.ts`), the frame's block counts (`frame.ts`). */

import { JpegDataError } from "./errors";
import { buildHuffmanTable, type HuffmanTable } from "./huffman";
import { ZIGZAG_TO_NATURAL } from "./zigzag";

/** A position in the bytes of a JPEG, moved forward by each read. */
export class SegmentCursor {
  constructor(
    readonly data: Uint8Array,
    public offset: number,
  ) {}

  byte(): number {
    const value = this.data[this.offset] ?? 0;
    this.offset += 1;
    return value;
  }

  uint16(): number {
    const value = ((this.data[this.offset] ?? 0) << 8) | (this.data[this.offset + 1] ?? 0);
    this.offset += 2;
    return value;
  }
}

/** The payload of a segment skipped by its length (APPn, COM), cut at the end of the bytes. A length below 2 moves
 *  nothing past it, as in jpeg-js. */
export function readDataBlock(cursor: SegmentCursor): Uint8Array {
  const length = cursor.uint16();
  const block = cursor.data.subarray(cursor.offset, cursor.offset + length - 2);
  cursor.offset += block.length;
  return block;
}

const ADOBE = [0x41, 0x64, 0x6f, 0x62, 0x65, 0]; // "Adobe\0"

/** The transform code of an Adobe APP14 block (Adobe Technical Note #5116): 0 none, 1 YCbCr, 2 YCCK. A block too short
 *  to hold it counts 0 (`undefined` there, false as a flag). `undefined` for any other APP14 block. */
export function adobeTransformOf(block: Uint8Array): number | undefined {
  if (!ADOBE.every((byte, index) => block[index] === byte)) return undefined;
  return block[11] ?? 0;
}

/** Each quantization table of a DQT segment, in natural order, handed to `onTable` with its id (0..15). */
export function readQuantizationTables(cursor: SegmentCursor, onTable: (id: number, table: Int32Array) => void): void {
  const length = cursor.uint16();
  const end = length + cursor.offset - 2;
  while (cursor.offset < end) {
    const spec = cursor.byte();
    const precision = spec >> 4;
    if (precision !== 0 && precision !== 1) throw new JpegDataError("quantization-table");
    const table = new Int32Array(64);
    for (let k = 0; k < 64; k += 1) table[ZIGZAG_TO_NATURAL[k]!] = precision === 0 ? cursor.byte() : cursor.uint16();
    onTable(spec & 15, table);
  }
}

export type HuffmanClass = "dc" | "ac";

/** Each Huffman table of a DHT segment, handed to `onTable` with its class, its id (0..15) and its symbol count. A
 *  class nibble other than 0 counts as AC, as in jpeg-js. */
export function readHuffmanTables(
  cursor: SegmentCursor,
  onTable: (tableClass: HuffmanClass, id: number, table: HuffmanTable, symbols: number) => void,
): void {
  const length = cursor.uint16();
  for (let read = 2; read < length;) {
    const spec = cursor.byte();
    const counts = new Uint8Array(16);
    let symbols = 0;
    for (let i = 0; i < 16; i += 1) {
      counts[i] = cursor.byte();
      symbols += counts[i]!;
    }
    const values = new Uint8Array(symbols);
    for (let i = 0; i < symbols; i += 1) values[i] = cursor.byte();
    read += 17 + symbols;
    onTable(spec >> 4 === 0 ? "dc" : "ac", spec & 15, buildHuffmanTable(counts, values), symbols);
  }
}

export interface FrameComponentHeader {
  readonly id: number;
  readonly h: number;
  readonly v: number;
  readonly quantizationId: number;
}

export interface FrameHeader {
  readonly precision: number;
  readonly height: number;
  readonly width: number;
  readonly components: readonly FrameComponentHeader[];
}

/** A frame header (SOFn), its length field skipped. */
export function readFrameHeader(cursor: SegmentCursor): FrameHeader {
  cursor.uint16();
  const precision = cursor.byte();
  const height = cursor.uint16();
  const width = cursor.uint16();
  const count = cursor.byte();
  const components: FrameComponentHeader[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = cursor.byte();
    const sampling = cursor.byte();
    const quantizationId = cursor.byte();
    const h = sampling >> 4;
    const v = sampling & 15;
    if (h <= 0 || v <= 0) throw new JpegDataError("sampling-factor");
    components.push({ id, h, v, quantizationId });
  }
  return { precision, height, width, components };
}

export interface ScanComponentHeader {
  readonly id: number;
  readonly dcTable: number;
  readonly acTable: number;
}

export interface ScanHeader {
  readonly components: readonly ScanComponentHeader[];
  /** Ss, Se: the first and last zigzag index of a progressive scan (0 and 63 in a sequential one). */
  readonly spectralStart: number;
  readonly spectralEnd: number;
  /** Ah, Al: the successive approximation bit positions, before and in this scan. */
  readonly approximationHigh: number;
  readonly approximationLow: number;
}

/** A scan header (SOS), its length field skipped. A sequential scan does not use the spectral selection and successive
 *  approximation bytes, nor does jpeg-js for one. */
export function readScanHeader(cursor: SegmentCursor): ScanHeader {
  cursor.uint16();
  const count = cursor.byte();
  const components: ScanComponentHeader[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = cursor.byte();
    const tables = cursor.byte();
    components.push({ id, dcTable: tables >> 4, acTable: tables & 15 });
  }
  const spectralStart = cursor.byte();
  const spectralEnd = cursor.byte();
  const approximation = cursor.byte();
  return {
    components,
    spectralStart,
    spectralEnd,
    approximationHigh: approximation >> 4,
    approximationLow: approximation & 15,
  };
}
