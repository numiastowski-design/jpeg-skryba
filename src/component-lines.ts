/** The decoded sample lines of one component (T.81 A.1.1: a component is a rectangular array of samples).
 *  Decides: where the samples of a band of coefficient blocks go, and how many lines are kept. The width is the
 *  component's visible blocks times 8 (times the samples a side of a block, fewer than 8 in a picture decoded at a
 *  reduced size), as jpeg-js's lines are; the blocks of the MCU padding (to the right
 *  and below) are decoded but never written. Two shapes:
 *  - a plane holds every line, for a picture whose components come in separate scans (resampled once all are read);
 *  - a ring holds the last `capacity` lines, for a picture whose single scan holds every component (resampled band by
 *    band, so the memory is a few block rows, not the picture).
 *  NOT here: the transform of a block (`inverse-dct-islow.ts`), the output rows (`resample.ts`). */

import { SHAPE_UNKNOWN } from "./block-shape";
import type { FrameComponent } from "./frame";
import type { InverseDct } from "./inverse-dct-islow";

export class ComponentLines {
  readonly width: number;
  readonly lines: Uint8Array;
  /** The lines decoded so far, from the top: line `written` is the next to come. */
  written = 0;
  /** The lines held: the newest `capacity` lines are readable. Whole block rows, so the lines of a block row
   *  follow one another in `lines`. */
  readonly capacity: number;
  /** The blocks transformed: columns `firstColumn` to `endColumn` (excluded) of block rows `firstRow` to `endRow`
   *  (excluded). All of them, until `need` says which samples are read. */
  private firstColumn = 0;
  private endColumn: number;
  private firstRow = 0;
  private endRow: number;

  private constructor(
    component: FrameComponent,
    blockRows: number,
    /** The samples a side of a transformed block: 8, or fewer for a picture decoded at a reduced size. */
    private readonly blockSize: number,
  ) {
    this.width = component.blocksPerLine * blockSize;
    this.capacity = blockRows * blockSize;
    this.endColumn = component.blocksPerLine;
    this.endRow = component.blocksPerColumn;
    this.lines = new Uint8Array(this.width * this.capacity);
  }

  /** Every line of the component. */
  static plane(component: FrameComponent, blockSize = 8): ComponentLines {
    return new ComponentLines(component, component.blocksPerColumn, blockSize);
  }

  /** The lines of the last `blockRows` block rows of the component. */
  static ring(component: FrameComponent, blockRows: number, blockSize = 8): ComponentLines {
    return new ComponentLines(component, blockRows, blockSize);
  }

  /** Only the samples of columns `firstColumn..lastColumn` of lines `firstLine..lastLine` will be read: the blocks
   *  that hold none of them are not transformed, and their samples in `lines` are whatever was there. */
  need(firstColumn: number, lastColumn: number, firstLine: number, lastLine: number): void {
    const size = this.blockSize;
    this.firstColumn = Math.floor(firstColumn / size);
    this.endColumn = Math.min(this.endColumn, Math.floor(lastColumn / size) + 1);
    this.firstRow = Math.floor(firstLine / size);
    this.endRow = Math.min(this.endRow, Math.floor(lastLine / size) + 1);
  }

  /** Whether one of the `count` block rows from `firstBlockRow` holds a sample that is read. */
  needsBlockRows(firstBlockRow: number, count: number): boolean {
    return firstBlockRow < this.endRow && firstBlockRow + count > this.firstRow;
  }

  /** Where line `line` starts in `lines`. */
  offsetOf(line: number): number {
    return (line % this.capacity) * this.width;
  }

  /** Writes `blockRows` rows of blocks from `band` (each row `blocksPerLineForMcu` blocks of 64 dequantized values,
   *  which the transform leaves changed), the
   *  first being block row `firstBlockRow` of the component. Rows below the picture are skipped. `extent`, when
   *  given, bounds the zigzag index of the last non-zero coefficient of each block of `band`. */
  writeBand(
    band: Int32Array,
    firstBlockRow: number,
    blockRows: number,
    component: FrameComponent,
    inverse: InverseDct,
    shapes?: Int32Array,
  ): void {
    const size = this.blockSize;
    for (let row = 0; row < blockRows; row += 1) {
      const blockRow = firstBlockRow + row;
      if (blockRow >= component.blocksPerColumn) return;
      this.written = (blockRow + 1) * size;
      if (blockRow < this.firstRow || blockRow >= this.endRow) continue;
      const first = row * component.blocksPerLineForMcu;
      const from = 64 * first;
      const to = this.offsetOf(blockRow * size);
      for (let column = this.firstColumn, end = this.endColumn; column < end; column += 1) {
        const shape = shapes === undefined ? SHAPE_UNKNOWN : shapes[first + column]!;
        inverse(band, from + 64 * column, this.lines, to + size * column, this.width, shape);
      }
    }
  }
}
