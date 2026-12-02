/** The pixels of a picture, as this package hands them and takes them. */

/** RGB, row by row: `width × height × 3` bytes. */
export interface JpegRgbImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** RGBA, row by row: `width × height × 4` bytes. Decoded, its alpha is 255; the encoder ignores it. */
export interface JpegRgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}
