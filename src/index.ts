/** The only entry of `jpeg-skryba`: the decoder, the colour conversions of its components, the encoder, the
 *  frame-header reading, and the two refusals a caller tells apart (a format this package does not read, a malformed
 *  stream or a limit reached). Nothing else of `src/` is public; `index.test.ts` pins the list. */

export { convertJpegToCmyk, convertJpegToRgb, convertJpegToRgba } from "./colour";
export { decodeJpeg, type JpegDecodeOptions, type RawComponents } from "./decode";
export { encodeJpegRgba, type JpegEncodeOptions, type JpegRgbaImage } from "./encode";
export { JpegDataError, JpegNotHandledError, type JpegDataReason, type JpegNotHandledReason } from "./errors";
export { findJpegFormatRefusal, readJpegFrame, type JpegFormatRefusal, type JpegFrameHeader } from "./format";
