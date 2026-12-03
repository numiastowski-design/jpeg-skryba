/** The public surface of the package: the values the entry exports, by name, and nothing more. A new export is a
 *  decision, written here first. The types are held by `npm run typecheck` on this file's type imports. */
import { describe, expect, it } from "vitest";

import * as entry from "./index";
import type {
  JpegDecodeOptions,
  JpegEncodeOptions,
  JpegFormatRefusal,
  JpegFrameHeader,
  JpegNotHandledReason,
  JpegRegion,
  JpegRgbImage,
  JpegRgbaImage,
  JpegWarning,
  RawComponents,
} from "./index";

describe("the entry of jpeg-skryba", () => {
  it("exports exactly the decoder, its direct readings to RGB and RGBA, the colour conversions, the encoder, the frame-header reading, the format refusal and the two errors", () => {
    expect(Object.keys(entry).sort()).toEqual([
      "JpegDataError",
      "JpegNotHandledError",
      "convertJpegToCmyk",
      "convertJpegToRgb",
      "convertJpegToRgba",
      "decodeJpeg",
      "decodeJpegToRgb",
      "decodeJpegToRgba",
      "encodeJpegRgba",
      "findJpegFormatRefusal",
      "readJpegFrame",
    ]);
  });

  it("names the types the signatures need", () => {
    const region: JpegRegion = { x: 0, y: 0, width: 1, height: 1 };
    const limits = { maxMemoryUsageInMB: 1, maxResolutionInMP: 1 };
    const options: JpegDecodeOptions = { width: 1, height: 1, region, tolerant: true, ...limits };
    const warning: JpegWarning = "truncated";
    const warned: Pick<RawComponents, "warnings"> & Pick<JpegRgbImage, "warnings"> = { warnings: [warning] };
    expect(warned.warnings).toEqual(["truncated"]);
    const refusal: JpegFormatRefusal = "precision";
    const reason: JpegNotHandledReason = refusal;
    const header: JpegFrameHeader = { marker: 0xc0, precision: 8, components: 1, width: 1, height: 1 };
    const raw: Pick<RawComponents, "numComponents"> = { numComponents: header.components };
    const image: JpegRgbaImage = { width: 1, height: 1, data: new Uint8Array(4) };
    const rgb: JpegRgbImage = { width: 1, height: 1, data: new Uint8Array(3) };
    expect(rgb.data.length).toBe(3);
    const encoding: JpegEncodeOptions = { fixedTables: true };
    expect([options.width, reason, raw.numComponents]).toEqual([1, "precision", 1]);
    expect([image.data.length, encoding.fixedTables]).toEqual([4, true]);
  });
});
