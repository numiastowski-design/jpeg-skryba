# Changelog

All notable changes to `jpeg-skryba` are written here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): before 1.0, a minor version may break the published
surface (`jpeg-skryba` and `jpeg-skryba/min`), a patch never does. Dates are the publication dates on the npm
registry (UTC).

## [0.5.0] - 2026-12-02

### Added

- Option `tolerant` of the three decodings: a damaged or truncated JPEG read as libjpeg reads it, in place of a
  refusal, with the list of what was read through in `warnings` (type `JpegWarning`: `truncated`,
  `scan-data-missing`, `invalid-huffman-code`, `coefficient-overrun`, `restart-marker-misplaced`,
  `extraneous-bytes`, `component-missing`, `coefficients-smoothed`). Missing data leave grey, as in libjpeg
  (`insufficient_data`, jdhuff.c and jdphuff.c); restart markers are resynchronised as `jpeg_resync_to_restart` does
  (jdmarker.c); an incomplete progressive picture is smoothed as `decompress_smooth_data` does (jdcoefct.c). Past
  libjpeg: a segment the bytes end within stops the reading, and the picture of what came before is given. Proved
  on 187 damaged copies of the built JPEGs and of a progressive file: libjpeg-turbo's components, byte for byte.
  Measured on 1561 damaged copies of the 260 real pictures: 1534 identical to libjpeg-turbo, 25 read where Pillow
  gives up, 2 refused by both, none different; the one file of the set the plain reading refuses
  (`marker-not-found`) is read, to libjpeg-turbo's bytes. A sound stream gives the plain reading's bytes and no
  warning (the 260 files), 8 % slower. The limits and the formats refused are the same. Without the option, nothing
  changes.

- Option `region` of the three decodings (`{ x, y, width, height }`, type `JpegRegion`): one rectangle of the output
  decoded alone, as libjpeg's `jpeg_crop_scanline` and `jpeg_skip_scanlines` do (jdapistd.c). Its bytes are those of
  the same rectangle of the whole decode (held on every built layout at every size, and measured on 3008 rectangles
  of the 260 real files, none differing). Only the blocks that hold one of its samples, or one that the upsampling of
  its edges reads, are transformed; the rest is neither upsampled nor converted, and the output and the memory limit
  are the rectangle's. The coded data are read to the end. Measured over the 260 files, for the central quarter of
  each picture: 0.58 of the time of the whole decode to components, 0.45 to RGBA; a 600 x 800 rectangle of a
  2410 x 3340 CMYK picture: 71 ms against 124, 7 MB against 32. A region outside the output is refused, reason
  `output-size`.

### Changed

- Decoder: the output at every size smaller than the picture changes. A size of a half, a quarter or an eighth of
  the picture (rounded up) is now decoded straight at that size by libjpeg's reduced inverse DCTs (`jidctred.c`,
  4 x 4, 2 x 2 and 1 x 1 samples per block, each component at the block size `jdmaster.c` gives it), in place of the
  full decode then one sample kept in two, four or eight: the bytes are libjpeg-turbo's scaled decode
  (`scale_num/scale_denom`, Pillow's `draft()`), proved on the 19 built JPEGs and the fixture file of the tests, and
  measured on the 259 real pictures of the set (962 decodes, all identical). Any other smaller size is decoded at
  the nearest of those sizes above it, then resampled by the same nearest-sample rule as before. The full size and
  larger sizes are unchanged, byte for byte. Measured on the 260-file set: half size in 0.64 of the time, a quarter
  in 0.51, an eighth in 0.41; at half size 16.6 % of the samples change, by 0.73 level on average, and the picture is
  closer to the 2 x 2 mean of the full decode (54.6 dB against 34.2 dB, 72 pictures with even sides). Memory: the
  same output; the lines kept while decoding shrink with the size.

- Encoder: the bytes of every encoded picture change. `encodeJpegRgba` now writes the file libjpeg-turbo writes for
  the same pixels, quality, 4:2:0 sampling and choice of tables, byte for byte: libjpeg's accurate integer forward
  DCT (`jfdctint.c`, its default) and libjpeg-turbo's quantisation (`jcdctmgr.c`) in place of the float DCT kept from
  jpeg-js, its chroma averaging and edges (`jcsample.c`, `jcprepct.c`), its blocks past the picture (`jccoefct.c`),
  one DQT and one DHT segment per table (`jcmarker.c`). Proved against Pillow 12.3.0 over libjpeg-turbo 3.1.4.1 on
  the 21 pictures of the tests, and measured on 76 real pictures at four settings: 304 files of 304 identical. Size
  against 0.4.0 on those pictures: +0.02 % at quality 80 (−0.01 % with the example tables), +0.9 % at 50, +0.5 % at
  95; mean PSNR 43.78 dB against 43.80 at quality 80. Same speed. The encoder holds the three components beside its
  blocks: 4.5 bytes per pixel besides its output, where it held 3.

## [0.4.0] - 2026-12-02

### Added

- Colour conversion of the decoder's components, as libjpeg-turbo renders it (`jdcolor.c`): `convertJpegToRgb(raw)`
  and `convertJpegToRgba(raw)` for grey, YCbCr and untransformed RGB (three or four bytes per pixel, alpha 255),
  `convertJpegToCmyk(raw)` for four components (YCCK converted, CMYK copied). On every picture the tests read, the
  RGB of one and three components and the CMYK of a YCCK picture are libjpeg-turbo 3.1.4.1's, byte for byte. CMYK to
  RGB is not converted. A component count a conversion does not take is refused, `JpegNotHandledError` reason
  `component-count`.
- `decodeJpegToRgb(data, options?)` and `decodeJpegToRgba(data, options?)`: a grey, YCbCr or RGB JPEG decoded straight
  to pixels, the same bytes as its components converted. Each row is converted where it lies as soon as the decoder
  completes it, as libjpeg converts each group of rows: one buffer, where decoding then converting holds the
  components and the pixels at once (36 MB and 48 MB for 12 megapixels of RGBA). Types `JpegRgbImage`,
  `JpegRgbaImage`.
- `encodeJpegRgba(image, quality, options?)`: a baseline 4:2:0 JPEG of RGBA pixels, with Huffman tables built for the
  image; option `fixedTables` for the standard's example tables. It is the encoder of `docs-scribe`, moved here: the
  same bytes for the same pixels. Type `JpegEncodeOptions`.

### Fixed

- Encoder (a defect of the encoder as `docs-scribe` carried it): symbol counts whose Huffman tree is deeper than 32
  bits made a table that missed a symbol, and a corrupt stream. Such an image is now written with the example tables.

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
