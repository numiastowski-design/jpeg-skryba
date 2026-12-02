/** A JPEG's format, read from its frame header alone (T.81 B.2.2), without decoding: the frame marker, the precision,
 *  the component count and the size.
 *  Decides: which formats our decoder does not read (`findJpegFormatRefusal`), so that a caller can tell, before any
 *  decoding, a JPEG it will not get pixels for. The reasons are the decoder's own (`decode.ts`), and a test holds both
 *  readings together (`format.test.ts`).
 *  NOT here: a malformed stream, a layout of scans or a missing table, found only by decoding. */

import type { JpegNotHandledReason } from "./errors";

export interface JpegFrameHeader {
  /** The second byte of the frame marker: 0xc0 (baseline) to 0xcf. */
  readonly marker: number;
  readonly precision: number;
  readonly components: number;
  readonly width: number;
  readonly height: number;
}

export type JpegFormatRefusal = Extract<JpegNotHandledReason, "frame-type" | "precision" | "component-count">;

/** The frame header a JPEG declares, or `undefined` when none is found before the first scan. */
export function readJpegFrame(raw: Uint8Array): JpegFrameHeader | undefined {
  // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC): a frame header is FF Cn, length, precision, height, width, Nf.
  let offset = 2;
  while (offset + 4 <= raw.length) {
    if (raw[offset] !== 0xff) return undefined;
    const marker = raw[offset + 1]!;
    if (marker === 0xda || marker === 0xd9) return undefined; // start of scan or end of image: no frame header before it
    const length = (raw[offset + 2]! << 8) | raw[offset + 3]!;
    if (length < 2) return undefined;
    if (isStartOfFrameMarker(marker)) {
      if (offset + 10 > raw.length) return undefined;
      const height = (raw[offset + 5]! << 8) | raw[offset + 6]!;
      const width = (raw[offset + 7]! << 8) | raw[offset + 8]!;
      return { marker, precision: raw[offset + 4]!, components: raw[offset + 9]!, width, height };
    }
    offset += 2 + length;
  }
  return undefined;
}

/** Whether a JPEG marker is a start of frame: the range SOF0..SOF15 (C0..CF), less the three markers of that range
 *  that are not frame headers, DHT (C4), JPG (C8) and DAC (CC). */
function isStartOfFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** Why our decoder does not read this frame's format, or `undefined` when it does: a frame other than Huffman
 *  sequential or progressive (arithmetic-coded, lossless, hierarchical), a precision other than 8 bits, a component
 *  count outside 1..4. */
export function findJpegFormatRefusal(frame: JpegFrameHeader): JpegFormatRefusal | undefined {
  if (frame.marker !== 0xc0 && frame.marker !== 0xc1 && frame.marker !== 0xc2) return "frame-type";
  if (frame.precision !== 8) return "precision";
  if (frame.components < 1 || frame.components > 4) return "component-count";
  return undefined;
}
