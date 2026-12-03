/** A JPEG decoded straight to RGB or RGBA: the colours libjpeg-turbo gives (`colour-rows.ts`), in one buffer. The
 *  decoder writes its components into the pixels' own buffer and converts each row where it lies as soon as it is
 *  complete, as libjpeg converts each group of rows: no buffer of components is built first (36 MB beside the 48 MB
 *  of RGBA for a 12-megapixel picture), and no second pass over the picture.
 *  Decides: what is refused beyond the decoder's own refusals (two components, four), and the one case decoded in
 *  two passes: an Adobe marker that comes after the first scan and changes what the components are, the rows being
 *  already converted.
 *  NOT here: the decoding (`decode.ts`), CMYK and YCCK pictures (`decodeJpeg`, then `convertJpegToCmyk`). */

import { convertJpegToRgb, convertJpegToRgba } from "./colour";
import { ColourDecidedLate, decodeJpeg, decodeJpegPixels, type JpegDecodeOptions, type RawComponents } from "./decode";
import type { JpegWarning } from "./errors";
import type { JpegRgbImage, JpegRgbaImage } from "./image";

function decodeTo(data: Uint8Array, options: JpegDecodeOptions, step: 3 | 4): JpegRgbImage {
  try {
    const decoded = decodeJpegPixels(data, options, step);
    return { width: decoded.width, height: decoded.height, data: decoded.data, ...warningsOf(decoded) };
  } catch (error) {
    if (!(error instanceof ColourDecidedLate)) throw error;
  }
  const raw = decodeJpeg(data, options);
  const pixels = step === 3 ? convertJpegToRgb(raw) : convertJpegToRgba(raw);
  return { width: raw.width, height: raw.height, data: pixels, ...warningsOf(raw) };
}

/** The warnings of a decode, as a property to spread: none at all for a plain reading. */
const warningsOf = (raw: RawComponents): { warnings?: readonly JpegWarning[] } =>
  raw.warnings === undefined ? {} : { warnings: raw.warnings };

/** The RGB of a grey, YCbCr or RGB JPEG, three bytes per pixel, row by row: the bytes of
 *  `convertJpegToRgb(decodeJpeg(data, options))`. Refused as `decodeJpeg` refuses; two or four components are refused
 *  too (`JpegNotHandledError`, reason `component-count`), at the frame header. The memory limit counts the pixels. */
export function decodeJpegToRgb(data: Uint8Array, options: JpegDecodeOptions = {}): JpegRgbImage {
  return decodeTo(data, options, 3);
}

/** The same picture, four bytes per pixel: R, G, B and an alpha of 255. */
export function decodeJpegToRgba(data: Uint8Array, options: JpegDecodeOptions = {}): JpegRgbaImage {
  return decodeTo(data, options, 4);
}
