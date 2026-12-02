/** RGBA pixels encoded to a baseline JPEG. One frame, 4:2:0 YCbCr (Y at full resolution, Cb and Cr at half resolution
 *  in both directions, the libjpeg default: T.81 A.1.1, A.2.3), Huffman tables built per image from its symbol counts
 *  (T.81 annex K.2, libjpeg's `optimize_coding`), a JFIF APP0, no EXIF, no comment.
 *  Decides: what is refused of the input, the colour conversion and the chroma averaging, which items a block codes,
 *  the headers.
 *  NOT here: the forward DCT and the quantisation (`forward-dct.ts`), the Huffman tables (`encode-huffman.ts`), the
 *  output buffer (`byte-writer.ts`), which quality to use and when to encode (the caller's).
 *
 *  TRIED AND SET ASIDE (06/10/2026, mozjpeg's ideas, measured on 72 JPEGs of real documents at quality 80, 4:2:0,
 *  optimised tables; mozjpeg through @jsquash/jpeg, WASM): progressive writing, the only real gain (4.7 % fewer bytes
 *  at equal PSNR, 36.99 against 36.93 dB; written here too, 4.2 %), set aside for its cost: 2.1× the encoding time,
 *  seconds more on a 12 MP picture; mozjpeg's quantisation tables (quant_table 3): 5.8 % smaller but PSNR 36.29
 *  against 36.93 dB, a lower quality rather than a gain; trellis quantisation (multipass, opt zero, opt table): no
 *  gain (4 310 022 against 4 309 219 bytes) for 2.7× the time. 4:4:4 was written until the same day: 4:2:0 measured
 *  14.7 % smaller on those pictures. */

import { ByteWriter } from "./byte-writer";
import { FIXED_TABLES, optimalHuffmanSpec, tableSet, type TableSet } from "./encode-huffman";
import { forwardDctQuantise, quantTables, type QuantTables } from "./forward-dct";
import { NATURAL_TO_ZIGZAG } from "./zigzag";

export interface JpegRgbaImage {
  readonly width: number;
  readonly height: number;
  /** RGBA, row by row, `width × height × 4` bytes; alpha is ignored. */
  readonly data: Uint8Array;
}

/** Number of bits of |value| (the "SSSS" category of T.81 F.1.2.1). */
const category = (value: number): number => (value === 0 ? 0 : 32 - Math.clz32(value < 0 ? -value : value));

/** Every coded item of one block in zig-zag order at `zz[start..start + 63]` (T.81 F.1.2.1 and F.1.2.2), the single
 *  place that decides what is coded, for the counting pass and the writing pass alike. `emit` gets the table
 *  (false DC, true AC), the symbol, and the extra bits (value, count). Returns the new DC predictor. */
const walkBlock = (
  zz: Int16Array,
  start: number,
  predictor: number,
  emit: (ac: boolean, symbol: number, extra: number, extraBits: number) => void,
): number => {
  const diff = zz[start]! - predictor;
  const dcSize = category(diff);
  // Negative values are written as value - 1 in `size` bits (F.1.2.1).
  emit(false, dcSize, diff < 0 ? diff - 1 : diff, dcSize);
  let last = 63;
  while (last > 0 && zz[start + last] === 0) last--;
  let run = 0;
  for (let k = 1; k <= last; k++) {
    const value = zz[start + k]!;
    if (value === 0) {
      run++;
      continue;
    }
    for (; run >= 16; run -= 16) emit(true, 0xf0, 0, 0);
    const size = category(value);
    emit(true, (run << 4) | size, value < 0 ? value - 1 : value, size);
    run = 0;
  }
  if (last !== 63) emit(true, 0x00, 0, 0);
  return zz[start]!;
};

/** Headers: SOI, APP0 (JFIF 1.01, aspect 1:1, no
 *  thumbnail, T.871), DQT, SOF0, DHT, SOS. */
const writeHeaders = (
  writer: ByteWriter,
  width: number,
  height: number,
  tables: QuantTables,
  huffman: TableSet,
): void => {
  writer.word(0xffd8);
  writer.word(0xffe0);
  writer.word(16);
  writer.bytes([0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0]);
  writer.word(1);
  writer.word(1);
  writer.bytes([0, 0]);

  writer.word(0xffdb);
  writer.word(132);
  writer.byte(0);
  writer.bytes(tables.luminance);
  writer.byte(1);
  writer.bytes(tables.chrominance);

  // Three components: Y sampled 2×2 (4:2:0) on table 0, Cb and Cr 1×1 on table 1.
  writer.word(0xffc0);
  writer.word(17);
  writer.byte(8);
  writer.word(height);
  writer.word(width);
  writer.bytes([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);

  writer.word(0xffc4);
  // Length: itself (2), then per table its class and id (1), 16 counts and the values (B.2.4.2).
  writer.word(2 + huffman.specs.reduce((sum, spec) => sum + 17 + spec.values.length, 0));
  for (const [index, classAndId] of [0x00, 0x10, 0x01, 0x11].entries()) {
    writer.byte(classAndId);
    writer.bytes(huffman.specs[index]!.counts);
    writer.bytes(huffman.specs[index]!.values);
  }

  writer.word(0xffda);
  writer.word(12);
  writer.bytes([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
};

export interface JpegEncodeOptions {
  /** Write the example tables of T.81 annex K.3 to K.6 instead of tables built for the image: a larger file, the same
   *  pixels. The reference the tests compare the per-image tables to. */
  readonly fixedTables?: boolean;
}

/**
 * The 4:2:0 baseline JPEG of `image` at `quality`. Refused, by a `RangeError` whose message holds nothing of the
 * picture:
 * - a width or a height that is not an integer in 1..65 535 (16 bits in SOF0, T.81 B.2.2);
 * - `data` that is not exactly width × height × 4 bytes (anything else would read past it);
 * - a quality that is not an integer in 1..100 (no silent clamping).
 *
 * TWO PASSES (T.81 K.2 needs the counts before the tables, hence before the first code). The first pass does the DCT
 * and the quantisation and keeps every quantised block (zig-zag order, 16-bit) so that the second pass, which writes,
 * does not repeat them: 64 × 2 bytes per block, 6 blocks per 256 pixels, 3 bytes per pixel, on top of the 4 bytes per
 * pixel of the input.
 */
export const encodeJpegRgba = (image: JpegRgbaImage, quality: number, options: JpegEncodeOptions = {}): Uint8Array => {
  const { width, height, data } = image;
  const side = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= 65_535;
  if (!side(width) || !side(height))
    throw new RangeError("encodeJpegRgba: width and height must be integers in 1..65535");
  if (data.length !== width * height * 4)
    throw new RangeError("encodeJpegRgba: data must hold width × height × 4 bytes");
  if (!Number.isInteger(quality) || quality < 1 || quality > 100)
    throw new RangeError("encodeJpegRgba: quality must be an integer in 1..100");

  const tables = quantTables(quality);

  // One MCU is 16×16 pixels: four Y blocks, then one Cb and one Cr block, each chroma sample the
  // average of a 2×2 group of pixels (T.81 A.2.3 orders the blocks of a 2×2-sampled component first).
  const mcusAcross = Math.ceil(width / 16);
  const mcusDown = Math.ceil(height / 16);
  const coefficients = new Int16Array(mcusAcross * mcusDown * 6 * 64);
  const yFull = new Float64Array(256);
  const cbFull = new Float64Array(256);
  const crFull = new Float64Array(256);
  const yBlock = new Float64Array(64);
  const cb = new Float64Array(64);
  const cr = new Float64Array(64);
  const quantised = new Int32Array(64);
  let at = 0;
  /** The block just quantised (natural order), stored in zig-zag order. */
  const keep = (): void => {
    for (let i = 0; i < 64; i++) coefficients[at + NATURAL_TO_ZIGZAG[i]!] = quantised[i]!;
    at += 64;
  };
  for (let top = 0; top < height; top += 16) {
    for (let left = 0; left < width; left += 16) {
      for (let pos = 0; pos < 256; pos++) {
        // Past the right or bottom edge, the last column or row is repeated.
        const row = Math.min(top + (pos >> 4), height - 1);
        const col = Math.min(left + (pos & 15), width - 1);
        const p = (row * width + col) * 4;
        const r = data[p]!;
        const g = data[p + 1]!;
        const b = data[p + 2]!;
        // Fixed-point RGB → YCbCr (16 fractional bits): the constants of T.871 §7, with libjpeg-turbo's rounding (`jccolor.c`:
        // ONE_HALF on luma, ONE_HALF - 1 on chroma).
        yFull[pos] = ((19595 * r + 38470 * g + 7471 * b + 0x8000) >> 16) - 128;
        cbFull[pos] = ((-11059 * r - 21709 * g + 32768 * b + 0x807fff) >> 16) - 128;
        crFull[pos] = ((32768 * r + 0x807fff - 27439 * g - 5329 * b) >> 16) - 128;
      }
      for (let block = 0; block < 4; block++) {
        const originRow = (block >> 1) * 8;
        const originCol = (block & 1) * 8;
        for (let pos = 0; pos < 64; pos++) yBlock[pos] = yFull[(originRow + (pos >> 3)) * 16 + originCol + (pos & 7)]!;
        forwardDctQuantise(yBlock, tables.luminanceDivisors, quantised);
        keep();
      }
      for (let pos = 0; pos < 64; pos++) {
        const i = (pos >> 3) * 32 + (pos & 7) * 2;
        cb[pos] = (cbFull[i]! + cbFull[i + 1]! + cbFull[i + 16]! + cbFull[i + 17]!) * 0.25;
        cr[pos] = (crFull[i]! + crFull[i + 1]! + crFull[i + 16]! + crFull[i + 17]!) * 0.25;
      }
      forwardDctQuantise(cb, tables.chrominanceDivisors, quantised);
      keep();
      forwardDctQuantise(cr, tables.chrominanceDivisors, quantised);
      keep();
    }
  }

  // Each block of an MCU is (component, predictor slot): Y Y Y Y Cb Cr, the Y blocks sharing a predictor.
  const mcuCount = mcusAcross * mcusDown;
  let huffman = FIXED_TABLES;
  if (!options.fixedTables) {
    // Counting pass: how often each DC category and each AC (run, size) symbol occurs, per table.
    const frequencies = [
      new Float64Array(256),
      new Float64Array(256),
      new Float64Array(256),
      new Float64Array(256),
    ] as const;
    const predictors = [0, 0, 0];
    for (let mcu = 0; mcu < mcuCount; mcu++) {
      for (let block = 0; block < 6; block++) {
        const slot = block < 4 ? 0 : block - 3;
        const chroma = block < 4 ? 0 : 2;
        const dcFrequencies = frequencies[chroma];
        const acFrequencies = frequencies[chroma + 1]!;
        predictors[slot] = walkBlock(coefficients, (mcu * 6 + block) * 64, predictors[slot]!, (ac, symbol) => {
          (ac ? acFrequencies : dcFrequencies)[symbol]!++;
        });
      }
    }
    huffman = tableSet([
      optimalHuffmanSpec(frequencies[0]),
      optimalHuffmanSpec(frequencies[1]),
      optimalHuffmanSpec(frequencies[2]),
      optimalHuffmanSpec(frequencies[3]),
    ]);
  }

  const writer = new ByteWriter(Math.min(Math.max(1024, width * height), 1 << 24));
  writeHeaders(writer, width, height, tables, huffman);
  const predictors = [0, 0, 0];
  for (let mcu = 0; mcu < mcuCount; mcu++) {
    for (let block = 0; block < 6; block++) {
      const slot = block < 4 ? 0 : block - 3;
      const dc = block < 4 ? huffman.dcLuminance : huffman.dcChrominance;
      const ac = block < 4 ? huffman.acLuminance : huffman.acChrominance;
      predictors[slot] = walkBlock(
        coefficients,
        (mcu * 6 + block) * 64,
        predictors[slot]!,
        (isAc, symbol, extra, extraBits) => {
          const codes = isAc ? ac : dc;
          writer.bits(codes.code[symbol]!, codes.length[symbol]!);
          if (extraBits) writer.bits(extra, extraBits);
        },
      );
    }
  }
  writer.padToByte();
  writer.word(0xffd9);
  return writer.result();
};
