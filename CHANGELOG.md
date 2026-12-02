# Changelog

All notable changes to `jpeg-skryba` are written here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): before 1.0, a minor version may break the published
surface (`jpeg-skryba` and `jpeg-skryba/min`), a patch never does. Dates are the publication dates on the npm
registry (UTC).

## [0.3.0] - 2026-12-02

### Security

- A work limit on the scans: the walk every scan costs (its blocks times its band, at least 8 coefficients per
  block) is summed from the scan headers, and the scan that would take it past 8 times the picture's coefficients is
  refused before it is decoded, `JpegDataError` reason `work-limit`. A progressive stream of hundreds of tiny refinement
  scans no longer costs seconds of CPU. None of the 260 real JPEGs of the measurement set reaches it.

### Changed

- A progressive picture reads each block's shape while it dequantizes it, in one pass instead of two: its output
  phase is faster, its output byte-identical.

## [0.2.0] - 2026-12-02

Faster decoding, output unchanged: every decoded picture is byte-identical to 0.1.0's, at native and reduced size,
and every refusal is the same. No change to the published surface.

### Changed

- The scan notes which rows and columns of each block hold a value, and the inverse DCT computes only those.
- A sequential scan decodes a run of MCUs with the bit reader's state held locally.
- A sequential scan dequantizes the coefficients as it decodes them, and the inverse DCT works in place.

### Added

- A repository test that type-checks the README's code example against the public entry and runs it.

## [0.1.0] - 2026-12-02

First version: the JPEG decoder of `pdf-skryba`, published on its own, its output unchanged.

### Added

- `decodeJpeg(data, options?)`: the raw components of a Huffman JPEG, baseline (SOF0), extended sequential (SOF1)
  or progressive (SOF2), 8-bit, one to four components, rendered with libjpeg's accurate integer inverse DCT and
  fancy upsampling, resampled to a requested size by nearest sample. Limits `maxResolutionInMP` (default 100) and
  `maxMemoryUsageInMB` (default 512).
- `readJpegFrame(data)` and `findJpegFormatRefusal(frame)`: the frame header, and why its format is not read, without
  decoding.
- `JpegNotHandledError`: the refusal of a stream this decoder does not decode, with its `reason`.
- `JpegDataError`: the refusal of a malformed stream, or of a limit reached, with its `reason`.
- Types `JpegDecodeOptions`, `RawComponents`, `JpegFrameHeader`, `JpegFormatRefusal`, `JpegNotHandledReason`,
  `JpegDataReason`.
