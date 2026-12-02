/** The output rows of a decode: each component's lines, of the picture at the size it is decoded at (its own, or a
 *  reduced one, `scaled-picture.ts`), resampled to the output size and interleaved, one byte per
 *  component per pixel. The rule is jpeg-js's (its `getData`, kept from the decoder ours replaced): the sample of
 *  output pixel (x, y) in a component is line `0 | (y * (V / Vmax) * (H / outH))`, column
 *  `0 | (x * (H / Hmax) * (W / outW))`, the products taken left to right in floating point. No filtering here: a
 *  component subsampled by two comes already upsampled (`fancy-upsampling.ts`), any other subsampled component is
 *  replicated, a smaller output drops samples.
 *  Decides: which rows can be written once some lines are decoded (a ring keeps only the newest lines), and the
 *  refusal when a row needs a line no longer or not yet held when the decode ends. The output may be a rectangle of
 *  the picture at the size asked for (`window`): its rows and columns alone are written, each with the sample it has
 *  in the whole output, and each source is told the samples they read (`need`), so nothing else is decoded.
 *  NOT here: the decoding of the lines (`component-lines.ts`). */

import { JpegNotHandledError } from "./errors";

/** Lines of samples the emitter reads: `ComponentLines`, or a component upsampled on the fly (`fancy-upsampling.ts`). */
export interface LineSource {
  readonly width: number;
  readonly lines: Uint8Array;
  /** The newest `capacity` lines are readable. */
  readonly capacity: number;
  /** The lines available so far, from the top. */
  readonly written: number;
  offsetOf(line: number): number;
  /** For a source whose lines are computed when asked: computes line `line` straight into `out`, its sample x at
   *  `to + x * step`, in place of `offsetOf` and a copy. */
  writeInto?(line: number, out: Uint8Array, to: number, step: number): void;
  /** Told once, before any line is read: only the samples of columns `firstColumn..lastColumn` of lines
   *  `firstLine..lastLine` will be read. */
  need?(firstColumn: number, lastColumn: number, firstLine: number, lastLine: number): void;
}

/** A rectangle of the output: the rows and columns written. */
export interface OutputWindow {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ResampleSource {
  readonly lines: LineSource;
  /** H / Hmax of the component. */
  readonly scaleX: number;
  /** V / Vmax of the component. */
  readonly scaleY: number;
  /** Whether the component's samples are written into the output as they are decoded: the emitter passes it. */
  readonly inPlace?: boolean;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

export class RowEmitter {
  /** The output rows written so far, from the top. */
  rowsEmitted = 0;
  private readonly columns: Int32Array[];
  /** Per component: whether the output columns read samples that follow one another (no horizontal resampling). */
  private readonly direct: boolean[];
  private readonly window: OutputWindow;
  /** Per component: whether its source writes its own lines into the output (it can, and is not resampled
   *  horizontally); `rowLines` then holds the line, not its offset. */
  private readonly selfWritten: boolean[];
  private readonly rowLines: Int32Array;
  private readonly scaleY: number;

  constructor(
    private readonly sources: readonly ResampleSource[],
    image: Size,
    private readonly out: Size,
    private readonly output: Uint8Array,
    /** The bytes of an output pixel: the component count, or more when the pixel keeps room past its components. */
    private readonly step: number = sources.length,
    /** The rectangle of the output that `output` holds; absent, the whole of it. */
    window?: OutputWindow,
  ) {
    const scaleX = image.width / out.width;
    this.scaleY = image.height / out.height;
    this.window = window ?? { x: 0, y: 0, width: out.width, height: out.height };
    const { x: left, y: top, width, height } = this.window;
    this.columns = sources.map((source) => {
      if (source.inPlace) return new Int32Array(0);
      const columns = new Int32Array(width);
      for (let x = 0; x < width; x += 1) {
        const column = 0 | ((left + x) * source.scaleX * scaleX);
        // Past the line jpeg-js read `undefined`, not a throw: not reproduced, refused instead.
        if (column >= source.lines.width) throw new JpegNotHandledError("resampling-window");
        columns[x] = column;
      }
      return columns;
    });
    this.direct = this.columns.map((columns) => columns.every((column, x) => column === columns[0]! + x));
    // A source writes its own line among the output's samples when the output holds whole lines.
    this.selfWritten = sources.map(
      (source, index) => window === undefined && this.direct[index]! && source.lines.writeInto !== undefined,
    );
    this.rowLines = new Int32Array(sources.length);
    if (window === undefined) return;
    for (const [index, source] of sources.entries()) {
      if (source.inPlace) continue;
      const columns = this.columns[index]!;
      const firstLine = 0 | (top * source.scaleY * this.scaleY);
      const lastLine = 0 | ((top + height - 1) * source.scaleY * this.scaleY);
      source.lines.need?.(columns[0]!, columns[width - 1]!, firstLine, lastLine);
    }
  }

  /** Writes every next row whose lines are all decoded. */
  emitReady(): void {
    while (this.rowsEmitted < this.window.height) {
      if (!this.locateRow(this.window.y + this.rowsEmitted)) return;
      this.writeRow(this.rowsEmitted);
      this.rowsEmitted += 1;
    }
  }

  /** Writes the rows left; refused when one of them lacks a line. */
  finish(): void {
    this.emitReady();
    if (this.rowsEmitted < this.window.height) throw new JpegNotHandledError("resampling-window");
  }

  /** Whether row `y` of the whole output has its line of every component decoded (its offsets then in `rowLines`).
   *  Refused when a line is already dropped from a ring. */
  private locateRow(y: number): boolean {
    for (let index = 0; index < this.sources.length; index += 1) {
      const source = this.sources[index]!;
      if (source.inPlace) continue;
      const line = 0 | (y * source.scaleY * this.scaleY);
      if (line >= source.lines.written) return false;
      if (line < source.lines.written - source.lines.capacity) throw new JpegNotHandledError("resampling-window");
      this.rowLines[index] = this.selfWritten[index] ? line : source.lines.offsetOf(line);
    }
    return true;
  }

  /** One pass per component over the row. Tried and dropped (02/12/2026, measured, output unchanged): one pass over
   *  the row writing the three or four samples of each pixel together, no gain. */
  private writeRow(y: number): void {
    const count = this.sources.length;
    const step = this.step;
    const width = this.window.width;
    const output = this.output;
    const rowStart = y * width * step;
    for (let index = 0; index < count; index += 1) {
      const source = this.sources[index]!;
      if (source.inPlace) continue;
      const samples = source.lines.lines;
      const lineStart = this.rowLines[index]!;
      let target = rowStart + index;
      if (this.selfWritten[index]) {
        source.lines.writeInto!(lineStart, output, target, step);
        continue;
      }
      const columns = this.columns[index]!;
      if (this.direct[index]) {
        const from = lineStart + columns[0]!;
        for (let x = 0; x < width; x += 1, target += step) output[target] = samples[from + x]!;
        continue;
      }
      for (let x = 0; x < width; x += 1, target += step) output[target] = samples[lineStart + columns[x]!]!;
    }
  }
}
