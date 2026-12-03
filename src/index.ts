/** The only entry of `jpeg-skryba`: the decoder (to components, or straight to RGB or RGBA), the colour conversions of
 *  its components, the encoder, the frame-header reading, and the two refusals a caller tells apart (a format this
 *  package does not read, a malformed stream or a limit reached). Nothing else of `src/` is public; `index.test.ts`
 *  pins the list. */

export { convertJpegToCmyk, convertJpegToRgb, convertJpegToRgba } from "./colour";
export { decodeJpeg, type JpegDecodeOptions, type JpegRegion, type RawComponents } from "./decode";
export { decodeJpegToRgb, decodeJpegToRgba } from "./decode-pixels";
export { encodeJpegRgba, type JpegEncodeOptions } from "./encode";
export {
  JpegDataError,
  JpegNotHandledError,
  type JpegDataReason,
  type JpegNotHandledReason,
  type JpegWarning,
} from "./errors";
export type { JpegRgbImage, JpegRgbaImage } from "./image";
export { findJpegFormatRefusal, readJpegFrame, type JpegFormatRefusal, type JpegFrameHeader } from "./format";
