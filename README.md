# jpeg-skryba

Decodes baseline and progressive JPEG, rendered like libjpeg-turbo, converts its colours and encodes baseline JPEG,
in plain TypeScript with no dependency.

It is the JPEG decoder of [pdf-skryba](https://github.com/numiastowski-design/pdf-skryba), published on its own.

## Install

```sh
npm install jpeg-skryba
```

ES modules only, for Node.js 24 or later; the types ship with the package. No runtime dependency.

## Example

```ts
import { readFileSync } from "node:fs";
import { decodeJpeg, decodeJpegToRgba, encodeJpegRgba, findJpegFormatRefusal, readJpegFrame } from "jpeg-skryba";

const bytes = new Uint8Array(readFileSync("photo.jpg"));

// Optional: tell from the frame header alone, before decoding, a JPEG this decoder does not read.
const frame = readJpegFrame(bytes);
if (frame !== undefined && findJpegFormatRefusal(frame) !== undefined) throw new Error("format not handled");

const raw = decodeJpeg(bytes);
raw.width; // 640
raw.height; // 480
raw.numComponents; // 3
raw.transform; // true: the data are YCbCr
raw.data; // Uint8Array, numComponents bytes per pixel, row by row

// Or straight to the colours libjpeg-turbo gives: R, G, B and an alpha of 255 per pixel.
const image = decodeJpegToRgba(bytes);

// A baseline 4:2:0 JPEG of those pixels, at quality 80.
const jpeg = encodeJpegRgba(image, 80);
jpeg.length; // bytes
```

## API

One entry, `jpeg-skryba`, and its minified twin `jpeg-skryba/min` (the same code).

- `decodeJpeg(data: Uint8Array, options?: JpegDecodeOptions): RawComponents` — the raw components of the picture,
  before any colour conversion. `RawComponents` is `{ width, height, numComponents, transform, ycck, data }`, and `warnings` when the tolerant
  reading was asked for: `transform` is true when three components are YCbCr, `ycck` when four components are YCCK.
  Options:
  - `width`, `height`: the size asked for; absent or 0, the JPEG's own. A half, a quarter or an eighth of the
    picture's size, rounded up, is decoded straight at that size by smaller transforms, as libjpeg-turbo scales
    (`scale_num/scale_denom`): its bytes, in less time. Any other smaller size is decoded at the nearest of those
    sizes above it, then resampled (nearest sample); a larger size is resampled from the full size;
  - `region`: `{ x, y, width, height }` (`JpegRegion`), a rectangle of the output, in pixels of the size asked for.
    It alone is returned (`width` and `height` of the result are its own), with the bytes it has in the whole
    output; the blocks outside it are neither transformed, upsampled nor converted, and the memory limit counts its
    pixels, not the picture's. The coded data are still read to the end: a JPEG has no index of its blocks;
  - `tolerant`: read the stream as libjpeg reads it, damaged or truncated ones included, in place of refusing
    those (see "Damaged and truncated streams"); the result then carries `warnings`, a list of `JpegWarning`, empty
    for a sound stream;
  - `colorTransform`: for three components without an Adobe marker, whether they are YCbCr (default `true`);
  - `maxResolutionInMP` (default 100) and `maxMemoryUsageInMB` (default 512): limits, refused beyond.
- `decodeJpegToRgb(data: Uint8Array, options?: JpegDecodeOptions): JpegRgbImage` and
  `decodeJpegToRgba(data, options?): JpegRgbaImage` — the picture as `{ width, height, data }`, three bytes per pixel
  (R, G, B) or four (alpha 255), for a grey, YCbCr or RGB JPEG. The decoder converts each row as it completes it, in
  the buffer it returns: no buffer of components is built beside the pixels. Same options as `decodeJpeg`; the memory
  limit counts the pixels.
- `convertJpegToRgb(raw: RawComponents): Uint8Array` — the RGB of components already decoded (grey, YCbCr or
  untransformed RGB), three bytes per pixel, in a new array: the same bytes as `decodeJpegToRgb`.
- `convertJpegToRgba(raw: RawComponents): Uint8Array` — the same colours, four bytes per pixel, alpha 255.
- `convertJpegToCmyk(raw: RawComponents): Uint8Array` — the CMYK of a four-component picture, in a new array: a YCCK
  picture converted, a CMYK one copied, in the JPEG's own convention (an Adobe file holds the values inverted).
- `encodeJpegRgba(image: JpegRgbaImage, quality: number, options?: JpegEncodeOptions): Uint8Array` — a baseline JPEG
  of RGBA pixels (`{ width, height, data }`, alpha ignored): 4:2:0, a JFIF header, Huffman tables built for the image.
  `quality` is an integer from 1 to 100, on libjpeg's scale. Option `fixedTables`: write the example tables of the
  JPEG standard instead (a larger file, the same pixels).
- `readJpegFrame(data: Uint8Array): JpegFrameHeader | undefined` — the frame header (`marker`, `precision`,
  `components`, `width`, `height`), read without decoding; `undefined` when none comes before the first scan.
- `findJpegFormatRefusal(frame: JpegFrameHeader): JpegFormatRefusal | undefined` — why the decoder does not read this
  format (`"frame-type"`, `"precision"` or `"component-count"`), or `undefined` when it does.
- `JpegNotHandledError` — thrown for a stream that uses something this decoder does not decode; its `reason`
  (`JpegNotHandledReason`) names what.

- `JpegDataError` — thrown for a malformed stream, or when a limit is reached; its `reason` names what.

## What it refuses

There is no other decoder behind this one. It refuses, by `JpegNotHandledError`:

- arithmetic-coded, lossless and hierarchical frames: only Huffman baseline (SOF0), extended sequential (SOF1) and
  progressive (SOF2) are read (`frame-type`);
- a precision other than 8 bits (`precision`);
- no component, or more than four (`component-count`), or two with the same id (`duplicate-component`);
- four components without an Adobe APP14 marker, which alone tells CMYK from YCCK (`adobe-marker-missing`);
- a layout of scans it does not take: a component never scanned, or scanned twice in a sequential frame
  (`scan-layout`, `no-scan`); a scan before the frame (`scan-before-frame`); a second frame (`multiple-frames`);
- a table missing where it is needed (`missing-table`), or redefined after its scan in a sequential frame
  (`table-redefined`);
- a marker it does not know (`unknown-marker`), a zero or unsafe output size, or a region that is not a rectangle of
  whole pixels inside the output (`output-size`);
- a geometry its ring of decoded lines cannot serve while resampling (`resampling-window`), a guard of its bounded
  memory.

It refuses, by `JpegDataError`, a malformed stream and any limit reached: the resolution and memory limits above
(`resolution-limit`, `memory-limit`), and the work its scans would cost (`work-limit`). Each scan walks every block it
covers, however few bytes it carries, so a progressive stream can line up hundreds of tiny refinement scans; the walk
is summed from the scan headers and the scan that would take it past eight times the picture's coefficients is refused
before it is decoded.

The decoder does not convert colours: YCbCr, YCCK, CMYK and RGB come out as the JPEG holds them, with the flags to
tell them apart. The conversions are separate calls, and refuse by `JpegNotHandledError` (`component-count`) a
component count they do not convert: `decodeJpegToRgb`, `decodeJpegToRgba`, `convertJpegToRgb` and
`convertJpegToRgba` take one or three components (the two decodings refuse at the frame header, before any scan is
decoded), `convertJpegToCmyk` four. Two components have no colour reading. CMYK to RGB is not converted: libjpeg does not do
it, and each reader has its own rule. Components shorter than the size they state are refused by a `RangeError`.

The encoder refuses, by a `RangeError` whose message holds nothing of the picture: a width or a height that is not an
integer from 1 to 65 535, pixels that are not exactly width × height × 4 bytes, a quality that is not an integer from
1 to 100. It allocates 4.5 bytes per pixel besides its output.

## Damaged and truncated streams

By default a stream the decoder cannot follow is refused. With `tolerant: true` it is read as libjpeg reads it, and
the picture comes with the list of what was read through, `warnings`: never a damaged picture without a word.

- Coded data that end early, on a marker or with the bytes: the block being read is finished on zeros, the blocks
  left in the restart interval stay grey, or keep what the earlier scans of a progressive picture gave them
  (`scan-data-missing`). The end of the bytes counts as the end-of-image marker (`truncated`).
- A restart marker missing, doubled or out of order: the reading goes on from the next one libjpeg trusts
  (`restart-marker-misplaced`).
- Bits that are no code (`invalid-huffman-code`), a coefficient past the end of its block (`coefficient-overrun`),
  bytes that belong to nothing (`extraneous-bytes`), a component no scan carries (`component-missing`).
- A progressive picture whose scans stop before its first coefficients are exact is smoothed as libjpeg smooths it
  (`coefficients-smoothed`).

- A segment the bytes end within is not read: the picture is what came before it (`truncated`). libjpeg has no
  picture there.

A sound stream read tolerantly gives the bytes of the plain reading and an empty list, in about 8 % more time
(measured on 260 real pictures). A changed stream that is still whole and well formed cannot be told from a sound
one: it is read without a warning, by libjpeg too. The limits refuse as in the plain reading, and so does a format the
decoder does not take; a stream cut before its first scan has no picture and is refused.

What the tests prove against libjpeg-turbo 3.1.4.1 (C code, through Pillow 12.3.0): on 183 damaged copies of the 19
built JPEGs (cut at three places, bytes changed, zeroed or removed, a marker dropped in, restart markers removed,
renumbered, doubled, intervals emptied) and 4 cuts of a progressive file libjpeg-turbo wrote, the tolerant reading
gives libjpeg-turbo's components, byte for byte; 5 more cuts of that file, which Pillow gives up on, give a picture
and say it is cut. Measured when it was written, on 1561 damaged copies of the 260 real pictures (cut at a quarter, a
half and three quarters, one bit changed, 24 bytes randomised): 1534 read to libjpeg-turbo's bytes, 25 read here
that Pillow refuses, 2 refused by both, none read to other bytes.

## Same bytes as libjpeg-turbo

The components are rendered as libjpeg renders them: its accurate integer inverse DCT (`jidctint.c`, "islow") and its
fancy upsampling of subsampled components (`jdsample.c`); the colours are converted as it converts them (`jdcolor.c`:
its fixed-point YCbCr to RGB, grey to RGB, YCCK to CMYK). What the tests prove, byte for byte (sha256 of the
components, of the RGB of one and three components, of the CMYK of a YCCK picture), against libjpeg-turbo 3.1.4.1 run
on its C code (`JSIMD_FORCENONE=1`) through Pillow 12.3.0:

- on 19 JPEGs the tests build — grey, YCbCr 4:2:0, 4:2:2, 4:4:4 and 4:4:0, RGB, CMYK, YCCK, restart intervals,
  non-interleaved scans, extended sequential and progressive frames — at their own size;
- on the two JPEG files of `fixtures/`, one baseline, one progressive with successive approximation, at their own
  size.

At a half, a quarter and an eighth of their size, rounded up, the same 19 JPEGs and the files give libjpeg-turbo's
scaled decode, byte for byte (its reduced inverse DCTs, `jidctred.c`, and its choice of a block size per component,
`jdmaster.c`): Pillow's `draft()` sizes. So did the 259 real pictures of the measurement set this decoder reads, at
those three sizes and at half their size rounded down, when the reduced decoding was written (962 decodes). The other
reduced sizes libjpeg-turbo offers (3/8, 5/8, 6/8, 7/8) are not decoded directly: Pillow does not ask for them, so
there was no reference to hold them to.

At any other size, the tests compare with libjpeg-turbo's components, at the reduced size the decoder starts from or
at full size, resampled by this decoder's own nearest-sample rule: the resampling is not libjpeg's. libjpeg-turbo's
x86 SIMD code can give other bytes than its C code on extreme coefficients.

## The encoder

Baseline (SOF0), YCbCr 4:2:0, written as libjpeg-turbo writes it: its colour conversion, its chroma averaging and
edges (`jccolor.c`, `jcsample.c`, `jcprepct.c`), its accurate integer forward DCT (`jfdctint.c`, "islow", libjpeg's
default) and its quantisation (`jcdctmgr.c`), its headers, and Huffman tables built from each image's own symbol
counts (its `optimize_coding`) or the standard's example tables. The file is libjpeg-turbo's, byte for byte, for the
same pixels, quality and choice of tables: the tests hold 21 built pictures to the files Pillow 12.3.0 writes over
libjpeg-turbo 3.1.4.1 (`Image.save(quality=…, subsampling=2, optimize=…)`, with its SIMD code and without), and 76
real pictures at four settings gave the same 304 files when it was written. When an image's counts would need, while a
table is built, a code longer than the 32 bits libjpeg allows there, the image is written with the standard's example
tables, where libjpeg stops.

## Principles

- **Deterministic.** Same bytes, same output.
- **Every input is hostile.** A malformed stream or a limit refuses with a named reason; the tests feed the decoder
  damaged JPEGs and accept nothing but components of the stated size or one of its two errors, in the plain reading
  and in the tolerant one.
- **It talks to nobody.** No network, no filesystem.

## Versioning

The package follows [Semantic Versioning](https://semver.org): while it is `0.x`, a minor version may break the
published surface, and a patch never does. Each release is described in `CHANGELOG.md`, shipped in the package.

## Contributing and security

See `CONTRIBUTING.md` and `SECURITY.md` in the [repository](https://github.com/numiastowski-design/jpeg-skryba). A
contribution is received under the MIT licence of the repository. Author: Miksumia.

## Licence

MIT (`LICENSE`). The bundle carries third-party material under its own notices (`THIRD-PARTY.md`): this software is
based in part on the work of the Independent JPEG Group. The test pictures of the repository are not part of the
package; each keeps its own licence, written in `fixtures/SOURCES.md`.
