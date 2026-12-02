/** The two refusals of our JPEG decoder, with messages we compose (no content of the picture). Either leaves the
 *  picture unread; there is no other decoder behind this one.
 *  - `JpegNotHandledError`: the stream uses something this decoder does not decode (an arithmetic-coded, lossless or
 *    hierarchical frame, a precision other than 8 bits, more than four components, a layout of scans it does not
 *    take).
 *  - `JpegDataError`: the stream is malformed, or a safety limit bites. */

export type JpegNotHandledReason =
  | "frame-type"
  | "precision"
  | "component-count"
  | "duplicate-component"
  | "unknown-marker"
  | "multiple-frames"
  | "scan-before-frame"
  | "scan-layout"
  | "missing-table"
  | "table-redefined"
  | "no-scan"
  | "adobe-marker-missing"
  | "output-size"
  | "resampling-window";

export type JpegDataReason =
  | "start-of-image"
  | "unexpected-marker"
  | "marker-not-found"
  | "invalid-huffman-code"
  | "huffman-table-full"
  | "quantization-table"
  | "sampling-factor"
  | "block-outside-frame"
  | "no-frame"
  | "resolution-limit"
  | "memory-limit"
  | "work-limit";

export class JpegNotHandledError extends Error {
  constructor(readonly reason: JpegNotHandledReason) {
    super(`JPEG stream not handled by our decoder: ${reason}`);
    this.name = "JpegNotHandledError";
  }
}

export class JpegDataError extends Error {
  constructor(readonly reason: JpegDataReason) {
    super(`JPEG stream refused: ${reason}`);
    this.name = "JpegDataError";
  }
}
