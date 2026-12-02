/** The only entry of `jpeg-skryba`: the decoder, the frame-header reading, and the two refusals a caller tells apart
 *  (a format this decoder does not read, a malformed stream or a limit reached). Nothing else of `src/` is public;
 *  `index.test.ts` pins the list. */

export { decodeJpeg, type JpegDecodeOptions, type RawComponents } from "./decode";
export { JpegDataError, JpegNotHandledError, type JpegDataReason, type JpegNotHandledReason } from "./errors";
export { findJpegFormatRefusal, readJpegFrame, type JpegFormatRefusal, type JpegFrameHeader } from "./format";
