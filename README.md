# jpeg-skryba

Decodes baseline and progressive JPEG to raw components, rendered like libjpeg-turbo, in plain TypeScript with no
dependency.

It is the JPEG decoder of [pdf-skryba](https://github.com/numiastowski-design/pdf-skryba), published on its own.

## Install

```sh
npm install jpeg-skryba
```

ES modules only, for Node.js 24 or later; the types ship with the package. No runtime dependency.

## Example

```ts
import { readFileSync } from "node:fs";
import { decodeJpeg, findJpegFormatRefusal, readJpegFrame } from "jpeg-skryba";

const bytes = new Uint8Array(readFileSync("photo.jpg"));

// Optional: tell from the frame header alone, before decoding, a JPEG this decoder does not read.
const frame = readJpegFrame(bytes);
if (frame !== undefined && findJpegFormatRefusal(frame) !== undefined) throw new Error("format not handled");

const raw = decodeJpeg(bytes);
raw.width; // 640
raw.height; // 480
raw.numComponents; // 3
raw.transform; // true: the data are YCbCr, to convert to RGB yourself
raw.data; // Uint8Array, numComponents bytes per pixel, row by row
```

## API

One entry, `jpeg-skryba`, and its minified twin `jpeg-skryba/min` (the same code).

- `decodeJpeg(data: Uint8Array, options?: JpegDecodeOptions): RawComponents` — the raw components of the picture,
  before any colour conversion. `RawComponents` is `{ width, height, numComponents, transform, ycck, data }`:
  `transform` is true when three components are YCbCr, `ycck` when four components are YCCK. Options:
  - `width`, `height`: the size to resample to (nearest sample); absent or 0, the JPEG's own;
  - `colorTransform`: for three components without an Adobe marker, whether they are YCbCr (default `true`);
  - `maxResolutionInMP` (default 100) and `maxMemoryUsageInMB` (default 512): limits, refused beyond.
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
- a marker it does not know (`unknown-marker`), a zero or unsafe output size (`output-size`);
- a geometry its ring of decoded lines cannot serve while resampling (`resampling-window`), a guard of its bounded
  memory.

It refuses, by `JpegDataError`, a malformed stream and any limit reached: the resolution and memory limits above
(`resolution-limit`, `memory-limit`), and the work its scans would cost (`work-limit`). Each scan walks every block it
covers, however few bytes it carries, so a progressive stream can line up hundreds of tiny refinement scans; the walk
is summed from the scan headers and the scan that would take it past eight times the picture's coefficients is refused
before it is decoded.

It does not convert colours: YCbCr, YCCK, CMYK and RGB come out as the JPEG holds them, with the flags to tell them
apart.

## Same bytes as libjpeg-turbo

The components are rendered as libjpeg renders them: its accurate integer inverse DCT (`jidctint.c`, "islow") and its
fancy upsampling of subsampled components (`jdsample.c`). What the tests prove, byte for byte (sha256 of the
components), against libjpeg-turbo 3.1.4.1 run on its C code (`JSIMD_FORCENONE=1`) through Pillow 12.3.0:

- on 19 JPEGs the tests build — grey, YCbCr 4:2:0, 4:2:2, 4:4:4 and 4:4:0, RGB, CMYK, YCCK, restart intervals,
  non-interleaved scans, extended sequential and progressive frames — at their own size;
- on the JPEG file of `fixtures/`, at its own size.

At another size, the tests compare with libjpeg-turbo's full-size components resampled by this decoder's own
nearest-sample rule: the resampling is not libjpeg's. libjpeg-turbo's x86 SIMD code can give other bytes than its C
code on extreme coefficients.

## Principles

- **Deterministic.** Same bytes, same output.
- **Every input is hostile.** A malformed stream or a limit refuses with a named reason; the tests feed it damaged
  JPEGs and accept nothing but components of the stated size or one of its two errors.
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
