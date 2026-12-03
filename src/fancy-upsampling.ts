/** The "fancy" upsampling of a component subsampled by two, as libjpeg-turbo does it (jdsample.c,
 *  `h2v1_fancy_upsample`, `h2v2_fancy_upsample` and `h1v2_fancy_upsample`; T.81 leaves upsampling to the decoder): a
 *  triangle filter, each output sample 3/4 of the nearer input and 1/4 of the farther, with libjpeg's alternating
 *  rounding (+1/+2 for h2v1, +8/+7 for h2v2, +1 above and +2 below for h1v2).
 *  - `UpsampledLines` presents a component as full-resolution lines, computed one at a time from its decoded lines;
 *    libjpeg's context rows are reproduced: above the first line, the first; below the last real line (not the MCU
 *    padding), the last. A line is computed into a line of its own, or straight among the interleaved samples of
 *    an output (`writeInto`), which spares the copy.
 *  NOT here: which components are upsampled so (`picture-output.ts`). */

import type { ComponentLines } from "./component-lines";
import { JpegNotHandledError } from "./errors";

/** One output line of width `outWidth` from `width` input samples at `lines[offset..]`: h2v1 when `neighbour` is
 *  undefined, h2v2 otherwise (`neighbour[neighbourOffset..]` the nearer line above or below). `width` is at least 1.
 *  Sample x of the line is written at `out[start + x * step]`. */
export function upsampleH2(
  lines: Uint8Array,
  offset: number,
  neighbour: Uint8Array | undefined,
  neighbourOffset: number,
  width: number,
  out: Uint8Array,
  outWidth: number,
  start = 0,
  step = 1,
): void {
  if (outWidth <= 0) return;
  // Input sample i gives outputs 2i and 2i + 1; the loop writes them in pairs (2i + 1, 2i + 2), as many as fit.
  const pairs = Math.min(width - 1, (outWidth - 1) >> 1);
  const last = start + (2 * pairs + 1) * step;
  const hasLast = 2 * pairs + 1 < outWidth;
  if (neighbour === undefined) {
    let current = lines[offset]!;
    out[start] = current;
    for (let i = 0, to = start + step; i < pairs; i += 1, to += 2 * step) {
      const next = lines[offset + i + 1]!;
      out[to] = (3 * current + next + 2) >> 2;
      out[to + step] = (3 * next + current + 1) >> 2;
      current = next;
    }
    // Either the last sample, kept, or an inside sample whose pair does not fit.
    if (hasLast) out[last] = pairs < width - 1 ? (3 * current + lines[offset + pairs + 1]! + 2) >> 2 : current;
    return;
  }
  // The column sums: 3/4 of the line and 1/4 of its neighbour, times 4.
  let current = 3 * lines[offset]! + neighbour[neighbourOffset]!;
  out[start] = (current * 4 + 8) >> 4;
  for (let i = 0, to = start + step; i < pairs; i += 1, to += 2 * step) {
    const next = 3 * lines[offset + i + 1]! + neighbour[neighbourOffset + i + 1]!;
    out[to] = (3 * current + next + 7) >> 4;
    out[to + step] = (3 * next + current + 8) >> 4;
    current = next;
  }
  if (!hasLast) return;
  if (pairs < width - 1) {
    const next = 3 * lines[offset + pairs + 1]! + neighbour[neighbourOffset + pairs + 1]!;
    out[last] = (3 * current + next + 7) >> 4;
  } else out[last] = (current * 4 + 7) >> 4;
}

/** One output line of `width` samples of a component subsampled by two vertically only (h1v2): 3/4 of the nearer
 *  line `lines[offset..]`, 1/4 of `neighbour[neighbourOffset..]`, the line above (`bias` 1) or below (`bias` 2).
 *  Sample x of the line is written at `out[start + x * step]`. */
export function upsampleV2(
  lines: Uint8Array,
  offset: number,
  neighbour: Uint8Array,
  neighbourOffset: number,
  width: number,
  out: Uint8Array,
  bias: 1 | 2,
  start = 0,
  step = 1,
): void {
  for (let i = 0, to = start; i < width; i += 1, to += step)
    out[to] = (3 * lines[offset + i]! + neighbour[neighbourOffset + i]! + bias) >> 2;
}

/** A component subsampled by two horizontally (and vertically when `vertical`), or vertically only (`horizontal`
 *  false), seen as full-resolution lines of the picture's width. Same shape as `ComponentLines` for the row emitter: `written`, `capacity`, `offsetOf`, `lines`. */
export class UpsampledLines {
  readonly lines: Uint8Array;
  /** No ring of its own: `offsetOf` checks that the source still holds the lines it needs. */
  readonly capacity = Number.POSITIVE_INFINITY;
  private computed = -1;
  /** The part of a line that is computed: `count` source samples from `first`, written from sample `from` of the
   *  full-resolution line. The whole line, until `need` says which samples are read. */
  private first = 0;
  private count: number;
  private from = 0;
  private outCount: number;

  constructor(
    private readonly source: ComponentLines,
    readonly width: number,
    /** The component's real samples per line and lines (`ceil(X * H / Hmax)`, `ceil(Y * V / Vmax)`). */
    private readonly sourceWidth: number,
    private readonly sourceHeight: number,
    private readonly vertical: boolean,
    private readonly horizontal = true,
  ) {
    this.lines = new Uint8Array(width);
    this.count = horizontal ? sourceWidth : width;
    this.outCount = width;
  }

  /** Only the samples of columns `firstColumn..lastColumn` of lines `firstLine..lastLine` will be read: a line is
   *  computed over those columns and one source sample more on each side, so the first and last samples computed,
   *  which `upsampleH2` writes as the edges of a line, are never among the samples read unless they are the line's
   *  own edges; the source is told the samples that takes, with the line above and the line below. */
  need(firstColumn: number, lastColumn: number, firstLine: number, lastLine: number): void {
    if (this.horizontal) {
      this.first = Math.max(0, (firstColumn >> 1) - 1);
      const end = Math.min(this.sourceWidth, (lastColumn >> 1) + 2);
      this.count = end - this.first;
      this.from = 2 * this.first;
      this.outCount = Math.min(this.width, 2 * end) - this.from;
    } else {
      this.first = firstColumn;
      this.from = firstColumn;
      this.count = lastColumn - firstColumn + 1;
      this.outCount = this.count;
    }
    const top = this.vertical ? Math.max(0, (firstLine >> 1) - 1) : firstLine;
    const bottom = this.vertical ? Math.min(this.sourceHeight - 1, (lastLine >> 1) + 1) : lastLine;
    this.source.need(this.first, this.first + this.count - 1, top, bottom);
  }

  /** The full-resolution lines computable from the source lines decoded so far. */
  get written(): number {
    const decoded = this.source.written;
    if (!this.vertical) return Math.min(decoded, this.sourceHeight);
    if (decoded >= this.sourceHeight) return 2 * this.sourceHeight;
    return Math.max(0, 2 * decoded - 1);
  }

  /** Computes full-resolution line `line` into `lines`; its offset there is 0. */
  offsetOf(line: number): number {
    if (line !== this.computed) {
      this.writeInto(line, this.lines, 0, 1);
      this.computed = line;
    }
    return 0;
  }

  /** Computes full-resolution line `line` into `out`, its sample x at `to + x * step`. */
  writeInto(line: number, out: Uint8Array, to: number, step: number): void {
    const row = this.vertical ? line >> 1 : line;
    const near = this.vertical ? Math.min(this.sourceHeight - 1, Math.max(0, line & 1 ? row + 1 : row - 1)) : row;
    const oldest = this.source.written - this.source.capacity;
    if (Math.min(row, near) < oldest) throw new JpegNotHandledError("resampling-window");
    const samples = this.source.lines;
    const first = this.first;
    const start = to + this.from * step;
    if (!this.horizontal) {
      upsampleV2(
        samples,
        this.source.offsetOf(row) + first,
        samples,
        this.source.offsetOf(near) + first,
        this.outCount,
        out,
        line & 1 ? 2 : 1,
        start,
        step,
      );
      return;
    }
    const neighbour = this.vertical ? samples : undefined;
    upsampleH2(
      samples,
      this.source.offsetOf(row) + first,
      neighbour,
      this.source.offsetOf(near) + first,
      this.count,
      out,
      this.outCount,
      start,
      step,
    );
  }
}
