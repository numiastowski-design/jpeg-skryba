/** The colour conversions of the decoder's raw components, as libjpeg-turbo's `jdcolor.c` renders them:
 *  - grey to RGB (`gray_rgb_convert`): the sample written three times;
 *  - YCbCr to RGB (`ycc_rgb_convert`, tables of `build_ycc_rgb_table`): 16-bit fixed point, Cr → R and Cb → B rounded
 *    by an added half, the two green terms summed with one half then shifted, every result clamped to 0..255;
 *  - RGB that the JPEG holds untransformed: copied;
 *  - YCCK to CMYK (`ycck_cmyk_convert`): 255 less the RGB of the Y, Cb and Cr, clamped; K unchanged.
 *  RGBA is the RGB with an alpha of 255, as libjpeg-turbo's RGBA output.
 *  These convert components a caller already holds, into a second buffer. A caller that wants only the RGB or the RGBA
 *  of a JPEG asks the decoder for it (`decode-pixels.ts`): one buffer, converted row by row.
 *  NOT here: CMYK to RGB, which libjpeg does not do: each caller keeps its own rule; the tables (`colour-rows.ts`). */

import { CB_B, CB_G, CR_G, CR_R, Ycc } from "./colour-rows";
import type { RawComponents } from "./decode";
import { JpegNotHandledError } from "./errors";

/** The pixel count of `raw`, once its data are known to hold every sample it states. */
function countPixels(raw: RawComponents): number {
  const pixels = raw.width * raw.height;
  if (!(raw.data.length >= pixels * raw.numComponents))
    throw new RangeError("jpeg-skryba: data shorter than width × height × numComponents");
  return pixels;
}

/** The colours of a grey, YCbCr or RGB picture, `step` bytes per pixel: R, G, B, and for a step of four an alpha the
 *  caller has already filled. */
function writeRgb(raw: RawComponents, out: Uint8Array, step: 3 | 4): void {
  const { data, numComponents } = raw;
  const end = raw.width * raw.height * numComponents;
  if (numComponents === 1) {
    for (let from = 0, to = 0; from < end; from += 1, to += step) {
      const grey = data[from]!;
      out[to] = grey;
      out[to + 1] = grey;
      out[to + 2] = grey;
    }
    return;
  }
  if (!raw.transform) {
    for (let from = 0, to = 0; from < end; from += 3, to += step) {
      out[to] = data[from]!;
      out[to + 1] = data[from + 1]!;
      out[to + 2] = data[from + 2]!;
    }
    return;
  }
  for (let from = 0, to = 0; from < end; from += 3, to += step) {
    const y = data[from]!;
    const cb = data[from + 1]!;
    const cr = data[from + 2]!;
    const red = y + CR_R[cr]!;
    const green = y + ((CB_G[cb]! + CR_G[cr]!) >> Ycc.SCALEBITS);
    const blue = y + CB_B[cb]!;
    out[to] = red < 0 ? 0 : red > 255 ? 255 : red;
    out[to + 1] = green < 0 ? 0 : green > 255 ? 255 : green;
    out[to + 2] = blue < 0 ? 0 : blue > 255 ? 255 : blue;
  }
}

/** One or three components, or the refusal of any other count. */
function countColourPixels(raw: RawComponents): number {
  if (raw.numComponents !== 1 && raw.numComponents !== 3) throw new JpegNotHandledError("component-count");
  return countPixels(raw);
}

/** The RGB of a grey, YCbCr or RGB picture, three bytes per pixel, row by row, in a new array. Any other component
 *  count is refused (`JpegNotHandledError`, reason `component-count`): two components have no colour reading, and four
 *  go through `convertJpegToCmyk`. */
export function convertJpegToRgb(raw: RawComponents): Uint8Array {
  const out = new Uint8Array(countColourPixels(raw) * 3);
  writeRgb(raw, out, 3);
  return out;
}

/** The same colours as `convertJpegToRgb`, four bytes per pixel: R, G, B and an alpha of 255. */
export function convertJpegToRgba(raw: RawComponents): Uint8Array {
  const out = new Uint8Array(countColourPixels(raw) * 4).fill(255);
  writeRgb(raw, out, 4);
  return out;
}

/** The CMYK of a four-component picture, four bytes per pixel, row by row, in a new array: a YCCK picture converted,
 *  a CMYK one copied. The values keep the JPEG's own convention (an Adobe file holds them inverted). Any other
 *  component count is refused (`JpegNotHandledError`, reason `component-count`). */
export function convertJpegToCmyk(raw: RawComponents): Uint8Array {
  if (raw.numComponents !== 4) throw new JpegNotHandledError("component-count");
  const end = countPixels(raw) * 4;
  const { data } = raw;
  if (!raw.ycck) return data.slice(0, end);
  const out = new Uint8Array(end);
  for (let at = 0; at < end; at += 4) {
    const y = data[at]!;
    const cb = data[at + 1]!;
    const cr = data[at + 2]!;
    const cyan = 255 - (y + CR_R[cr]!);
    const magenta = 255 - (y + ((CB_G[cb]! + CR_G[cr]!) >> Ycc.SCALEBITS));
    const yellow = 255 - (y + CB_B[cb]!);
    out[at] = cyan < 0 ? 0 : cyan > 255 ? 255 : cyan;
    out[at + 1] = magenta < 0 ? 0 : magenta > 255 ? 255 : magenta;
    out[at + 2] = yellow < 0 ? 0 : yellow > 255 ? 255 : yellow;
    out[at + 3] = data[at + 3]!;
  }
  return out;
}
