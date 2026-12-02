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

/** What the tolerant reading read through, where the plain reading refuses (`JpegDecodeOptions.tolerant`): the
 *  picture it gives is the one libjpeg gives of the same bytes, and each of these says what it is missing.
 *  - `truncated`: the bytes end before the end-of-image marker;
 *  - `scan-data-missing`: the coded data of a scan end before its last block; the blocks left without data are grey
 *    (zero coefficients), or keep what earlier scans of a progressive picture gave them;
 *  - `invalid-huffman-code`: bits that are no code of the table, read as a zero;
 *  - `coefficient-overrun`: a coefficient placed past the 64th of its block, written at the 64th;
 *  - `restart-marker-misplaced`: a restart marker missing, doubled or out of order; the reading went on from the
 *    next one it could trust;
 *  - `extraneous-bytes`: bytes that belong to nothing, between two segments or after the coded data of a restart
 *    interval, passed over;
 *  - `component-missing`: a component no scan carries, left grey;
 *  - `coefficients-smoothed`: a progressive picture whose scans stop before its first coefficients are exact; they
 *    are estimated from the neighbouring blocks, as libjpeg smooths them. */
export type JpegWarning =
  | "truncated"
  | "scan-data-missing"
  | "invalid-huffman-code"
  | "coefficient-overrun"
  | "restart-marker-misplaced"
  | "extraneous-bytes"
  | "component-missing"
  | "coefficients-smoothed";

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
