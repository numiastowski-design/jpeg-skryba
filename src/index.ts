/** The only entry of `jpeg-skryba`: the decoder, the frame-header reading, and the refusal a caller tells apart.
 *  Nothing else of `src/` is public; `index.test.ts` pins the list. */

export { decodeJpeg, type JpegDecodeOptions, type RawComponents } from "./decode";
export { JpegNotHandledError, type JpegNotHandledReason } from "./errors";
export { findJpegFormatRefusal, readJpegFrame, type JpegFormatRefusal, type JpegFrameHeader } from "./format";
