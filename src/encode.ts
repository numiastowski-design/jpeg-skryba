/** RGBA pixels encoded to a baseline JPEG. One frame, 4:2:0 YCbCr (Y at full resolution, Cb and Cr at half resolution
 *  in both directions, the libjpeg default: T.81 A.1.1, A.2.3), Huffman tables built per image from its symbol counts
 *  (T.81 annex K.2, libjpeg's `optimize_coding`; the example tables of annex K.3 to K.6 when asked, or when the counts
 *  give no table), a JFIF APP0, no EXIF, no comment.
 *  The file is libjpeg-turbo's, byte for byte, for the same pixels, quality, 4:2:0 sampling and choice of tables
 *  (`encode.test.ts` holds it to Pillow's files): its colour conversion (`rgb_ycc_convert`, jccolor.c), its edges
 *  (`expand_right_edge`, jcsample.c; `expand_bottom_edge`, jcprepct.c), its chroma averaging (`h2v2_downsample`,
 *  jcsample.c), its blocks past the picture (`compress_data` and `compress_first_pass`, jccoefct.c), its transform and
 *  quantisation (`forward-dct.ts`), its headers (`write_file_header`, `write_frame_header`, `write_scan_header`,
 *  jcmarker.c: one DQT and one DHT segment per table).
 *  Decides: what is refused of the input, which items a block codes.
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
import { FIXED_TABLES, optimalTableSet, type TableSet } from "./encode-huffman";
import { forwardDctQuantise, quantTables, type Divisors, type QuantTables } from "./forward-dct";
import type { JpegRgbaImage } from "./image";
import { NATURAL_TO_ZIGZAG } from "./zigzag";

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

/** Headers, in libjpeg's order and cut: SOI, APP0 (JFIF 1.01, aspect 1:1, no thumbnail, T.871), one DQT per table,
 *  SOF0, one DHT per table, SOS. */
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

  for (const [id, table] of [tables.luminance, tables.chrominance].entries()) {
    writer.word(0xffdb);
    writer.word(67);
    writer.byte(id);
    writer.bytes(table);
  }

  // Three components: Y sampled 2×2 (4:2:0) on table 0, Cb and Cr 1×1 on table 1.
  writer.word(0xffc0);
  writer.word(17);
  writer.byte(8);
  writer.word(height);
  writer.word(width);
  writer.bytes([3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);

  for (const [index, classAndId] of [0x00, 0x10, 0x01, 0x11].entries()) {
    const spec = huffman.specs[index]!;
    writer.word(0xffc4);
    // Length: itself (2), the class and id (1), 16 counts and the values (B.2.4.2).
    writer.word(19 + spec.values.length);
    writer.byte(classAndId);
    writer.bytes(spec.counts);
    writer.bytes(spec.values);
  }

  writer.word(0xffda);
  writer.word(12);
  writer.bytes([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
};

/** The three components of a picture as the blocks are cut from them: Y over whole 8×8 blocks, Cb and Cr at half
 *  resolution over whole blocks. */
interface Planes {
  readonly y: Uint8Array;
  readonly yWidth: number;
  readonly cb: Uint8Array;
  readonly cr: Uint8Array;
  readonly chromaWidth: number;
}

/** One row of pixels converted (`rgb_ycc_convert`, jccolor.c: 16 fractional bits, half added on luma, half less one
 *  on chroma): Y into `y` from `yAt`, Cb and Cr into `cb` and `cr`, each row carried on to its buffer's width by its
 *  last sample (`expand_right_edge`). */
const convertRow = (
  data: Uint8Array,
  from: number,
  width: number,
  y: Uint8Array,
  yAt: number,
  yWidth: number,
  cb: Uint8Array,
  cr: Uint8Array,
): void => {
  for (let x = 0, p = from; x < width; x++, p += 4) {
    const r = data[p]!;
    const g = data[p + 1]!;
    const b = data[p + 2]!;
    y[yAt + x] = (19595 * r + 38470 * g + 7471 * b + 0x8000) >> 16;
    cb[x] = (-11059 * r - 21709 * g + 32768 * b + 0x807fff) >> 16;
    cr[x] = (32768 * r + 0x807fff - 27439 * g - 5329 * b) >> 16;
  }
  y.fill(y[yAt + width - 1]!, yAt + width, yAt + yWidth);
  cb.fill(cb[width - 1]!, width);
  cr.fill(cr[width - 1]!, width);
};

/** The planes of `image`. A chroma sample is the sum of its 2×2 pixels plus 1 (even columns) or 2 (odd ones), over 4
 *  (`h2v2_downsample`); an odd last row of pixels counts twice (`expand_bottom_edge` on the pixels). Below the
 *  picture each plane repeats its own last row (`expand_bottom_edge` on the components). */
const planesOf = ({ width, height, data }: JpegRgbaImage): Planes => {
  const yWidth = Math.ceil(width / 8) * 8;
  const yHeight = Math.ceil(height / 8) * 8;
  const chromaWidth = Math.ceil(width / 16) * 8;
  const chromaHeight = Math.ceil(height / 16) * 8;
  const y = new Uint8Array(yWidth * yHeight);
  const cb = new Uint8Array(chromaWidth * chromaHeight);
  const cr = new Uint8Array(chromaWidth * chromaHeight);
  // Two rows of full-resolution chroma, and a row of luma that is not kept (the odd last row counted twice).
  const cbRows = [new Uint8Array(2 * chromaWidth), new Uint8Array(2 * chromaWidth)] as const;
  const crRows = [new Uint8Array(2 * chromaWidth), new Uint8Array(2 * chromaWidth)] as const;
  const spare = new Uint8Array(yWidth);
  const chromaRows = (height + 1) >> 1;
  for (let row = 0; row < chromaRows; row++) {
    for (let half = 0; half < 2; half++) {
      const line = 2 * row + half;
      if (line < height)
        convertRow(data, line * width * 4, width, y, line * yWidth, yWidth, cbRows[half]!, crRows[half]!);
      else convertRow(data, (height - 1) * width * 4, width, spare, 0, yWidth, cbRows[half]!, crRows[half]!);
    }
    for (let x = 0, at = row * chromaWidth; x < chromaWidth; x++, at++) {
      const bias = 1 + (x & 1);
      cb[at] = (cbRows[0][2 * x]! + cbRows[0][2 * x + 1]! + cbRows[1][2 * x]! + cbRows[1][2 * x + 1]! + bias) >> 2;
      cr[at] = (crRows[0][2 * x]! + crRows[0][2 * x + 1]! + crRows[1][2 * x]! + crRows[1][2 * x + 1]! + bias) >> 2;
    }
  }
  for (let row = height; row < yHeight; row++) y.copyWithin(row * yWidth, (height - 1) * yWidth, height * yWidth);
  const lastChroma = (chromaRows - 1) * chromaWidth;
  for (let row = chromaRows; row < chromaHeight; row++) {
    cb.copyWithin(row * chromaWidth, lastChroma, lastChroma + chromaWidth);
    cr.copyWithin(row * chromaWidth, lastChroma, lastChroma + chromaWidth);
  }
  return { y, yWidth, cb, cr, chromaWidth };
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
 * does not repeat them: 64 × 2 bytes per block, 6 blocks per 256 pixels, 3 bytes per pixel, and the three components
 * (`planesOf`), 1.5 bytes per pixel, on top of the 4 bytes per pixel of the input.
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

  // One MCU is 16×16 pixels: four Y blocks, then one Cb and one Cr block (T.81 A.2.3 orders the blocks of a
  // 2×2-sampled component first).
  const mcusAcross = Math.ceil(width / 16);
  const mcusDown = Math.ceil(height / 16);
  const yBlocksAcross = Math.ceil(width / 8);
  const yBlocksDown = Math.ceil(height / 8);
  const planes = planesOf(image);
  const coefficients = new Int16Array(mcusAcross * mcusDown * 6 * 64);
  const samples = new Int32Array(64);
  const quantised = new Int32Array(64);
  let at = 0;
  /** The block of `plane` whose first sample is at `from`, transformed, quantised and stored in zig-zag order. */
  const keep = (plane: Uint8Array, from: number, stride: number, divisors: Divisors): void => {
    for (let row = 0, source = from; row < 8; row++, source += stride)
      for (let column = 0; column < 8; column++) samples[8 * row + column] = plane[source + column]! - 128;
    forwardDctQuantise(samples, divisors, quantised);
    for (let i = 0; i < 64; i++) coefficients[at + NATURAL_TO_ZIGZAG[i]!] = quantised[i]!;
    at += 64;
  };
  for (let mcuRow = 0; mcuRow < mcusDown; mcuRow++) {
    for (let mcuColumn = 0; mcuColumn < mcusAcross; mcuColumn++) {
      for (let block = 0; block < 4; block++) {
        const blockRow = 2 * mcuRow + (block >> 1);
        const blockColumn = 2 * mcuColumn + (block & 1);
        if (blockRow < yBlocksDown && blockColumn < yBlocksAcross)
          keep(planes.y, (blockRow * planes.yWidth + blockColumn) * 8, planes.yWidth, tables.luminanceDivisors);
        else {
          // A block past the picture, as libjpeg fills it: no AC, the DC of the block before it in the MCU.
          coefficients[at] = coefficients[at - 64]!;
          at += 64;
        }
      }
      const chroma = (mcuRow * planes.chromaWidth + mcuColumn) * 8;
      keep(planes.cb, chroma, planes.chromaWidth, tables.chrominanceDivisors);
      keep(planes.cr, chroma, planes.chromaWidth, tables.chrominanceDivisors);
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
    huffman = optimalTableSet(frequencies);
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
