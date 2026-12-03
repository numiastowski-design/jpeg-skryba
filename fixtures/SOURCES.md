# Sources of the test pictures in this folder

The JPEG decoder's tests read every `.jpg` file here, and compare its output with the libjpeg-turbo reference
of `src/libjpeg-turbo.fixture.json`: a file added here needs its reference there. The encoder's tests read
`encoder-reference.json`.

| File | Origin | Licence | Attribution to print | Checked | Changes |
|---|---|---|---|---|---|
| ours-420-64x48.jpg | made by the publisher, written by its own JPEG encoder | own | none | 2026-11-19 | none |
| ours-progressive-64x48.jpg | derived: `ours-420-64x48.jpg` decoded and written again as a progressive JPEG by libjpeg-turbo 3.1.4.1 (Pillow 12.3.0, `save(quality=85, subsampling=2, progressive=True)`) | own | none | 2026-12-02 | none |
| encoder-reference.json | derived | own | none | 2026-12-02 | for each picture the encoder's tests build (`src/pictures.test.support.ts`): the sha256 of the file libjpeg-turbo writes for it, which the encoder's bytes must be, and of libjpeg-turbo's RGB reading of that file (Pillow 12.3.0, libjpeg-turbo 3.1.4.1; `src/encode.test.ts` says how) |
