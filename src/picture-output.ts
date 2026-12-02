/** The output of a decode: each component's decoded lines, and the output rows resampled from them, rendered as
 *  libjpeg renders them: its accurate integer inverse DCT (`inverse-dct-islow.ts`) and its triangle-filter upsampling
 *  of a component subsampled by two (`fancy-upsampling.ts`).
 *  Decides: the shape of the lines kept (a ring of two units when the first scan holds every component, so rows are
 *  written as the scan goes and the peak memory is the output plus a few block rows; a plane per component otherwise),
 *  and the hand-over of each unit's coefficients to the lines. A component at the picture's own resolution, in an
 *  output of the picture's own size, keeps no lines: its blocks are transformed straight into the output, each
 *  sample at its place among the interleaved ones (a sixth of a decode was spent copying them there, measured).
 *  NOT here: the decoding of the coefficients (`scan-loop.ts`, `progressive-picture.ts`), the resampling rule (`resample.ts`). */

import { blockShape, SHAPE_UNKNOWN } from "./block-shape";
import { ComponentLines } from "./component-lines";
import { UpsampledLines } from "./fancy-upsampling";
import type { Frame, FrameComponent } from "./frame";
import { createIslowInverseDct, type InverseDct } from "./inverse-dct-islow";
import { RowEmitter, type LineSource, type ResampleSource } from "./resample";

export interface UnitMember {
  readonly component: FrameComponent;
  /** The component's position in the frame. */
  readonly index: number;
  readonly quantization: Int32Array;
  /** The coefficients of the unit: cleared once written. */
  readonly band: Int16Array;
  /** Per block of `band`, a bound on the zigzag index of its last non-zero coefficient; absent: none known. */
  readonly extent?: Uint8Array;
  /** Per block of `band`, its shape (`block-shape.ts`), when the scan noted it: cleared once written. */
  readonly shape?: Uint16Array;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

/** What stands for the lines of a component written in place: the emitter reads none. */
const NO_LINES: LineSource = { width: 0, lines: new Uint8Array(0), capacity: 0, written: 0, offsetOf: () => 0 };

export class PictureOutput {
  readonly data: Uint8Array;
  /** Per component, its lines; none for a component written in place. */
  private readonly lines: (ComponentLines | undefined)[];
  private readonly emitter: RowEmitter;
  private readonly inverse: InverseDct = createIslowInverseDct();
  /** The samples of a block that crosses the right or bottom edge of the picture, before its visible part is copied. */
  private readonly edgeBlock = new Uint8Array(64);
  /** The shapes of the blocks of a unit of a whole picture, read from its coefficients. */
  private shapes = new Uint16Array(0);

  constructor(
    private readonly frame: Frame,
    /** Whether every component comes in the first scan: the rows are then written unit by unit. */
    private readonly streaming: boolean,
    out: Size,
  ) {
    // A unit is a block row in a one-component frame, V block rows otherwise; two units are held.
    const unitRows = (component: FrameComponent) => (frame.components.length === 1 ? 1 : component.v);
    const ownSize = out.width === frame.width && out.height === frame.height;
    this.lines = frame.components.map((component) => {
      if (ownSize && component.h === frame.maxH && component.v === frame.maxV) return undefined;
      return streaming ? ComponentLines.ring(component, 2 * unitRows(component)) : ComponentLines.plane(component);
    });
    this.data = new Uint8Array(out.width * out.height * frame.components.length);
    const sources = frame.components.map((component, index): ResampleSource => {
      const lines = this.lines[index];
      return lines === undefined
        ? { lines: NO_LINES, scaleX: 1, scaleY: 1, inPlace: true }
        : sourceOf(frame, component, lines);
    });
    this.emitter = new RowEmitter(sources, frame, out, this.data);
  }

  /** Writes unit `unit` of a scan (a block row when `single`, an MCU row otherwise), clears the bands, and writes the
   *  output rows it completes. */
  writeUnit(members: readonly UnitMember[], unit: number, single: boolean): void {
    for (const member of members) {
      const rows = single ? 1 : member.component.v;
      const { band, shape } = member;
      this.writeBand(member, band, shape, unit * rows, rows);
      band.fill(0);
      shape?.fill(0);
    }
    if (this.streaming) this.emitter.emitReady();
  }

  /** Writes a whole picture whose coefficients are all decoded (a progressive frame), unit by unit, leaving the
   *  coefficients as they are: each `band` holds a component's whole MCU grid. Rows are written as their units are,
   *  so with a streaming output only a ring of lines is kept. */
  writeWholePicture(members: readonly UnitMember[]): void {
    const single = this.frame.components.length === 1;
    const units = single ? this.frame.components[0]!.blocksPerColumn : this.frame.mcusPerColumn;
    for (let unit = 0; unit < units; unit += 1) {
      for (const member of members) {
        const { component } = member;
        const rows = single ? 1 : component.v;
        const first = unit * rows * component.blocksPerLineForMcu;
        const band = member.band.subarray(64 * first);
        const shapes = this.shapesOf(band, member.extent, first, rows * component.blocksPerLineForMcu);
        this.writeBand(member, band, shapes, unit * rows, rows);
      }
      if (this.streaming) this.emitter.emitReady();
    }
  }

  /** Writes `blockRows` rows of blocks of a member from `band` (`extent` its blocks' bounds), the first being block
   *  row `firstBlockRow` of the component: into its lines, or in place. */
  private writeBand(
    member: UnitMember,
    band: Int16Array,
    shapes: Uint16Array | undefined,
    firstBlockRow: number,
    blockRows: number,
  ): void {
    const { component, quantization } = member;
    const lines = this.lines[member.index];
    if (lines !== undefined) {
      lines.writeBand(band, firstBlockRow, blockRows, component, quantization, this.inverse, shapes);
      return;
    }
    const { width, height } = this.frame;
    const count = this.frame.components.length;
    for (let row = 0; row < blockRows; row += 1) {
      const y = 8 * (firstBlockRow + row);
      if (y >= height) return;
      const first = row * component.blocksPerLineForMcu;
      for (let column = 0, x = 0; x < width; column += 1, x += 8) {
        const shape = shapes === undefined ? SHAPE_UNKNOWN : shapes[first + column]!;
        const to = (y * width + x) * count + member.index;
        if (x + 8 <= width && y + 8 <= height)
          this.inverse(band, 64 * (first + column), quantization, this.data, to, width * count, shape, count);
        else {
          this.inverse(band, 64 * (first + column), quantization, this.edgeBlock, 0, 8, shape);
          this.copyEdgeBlock(to, Math.min(8, width - x), Math.min(8, height - y));
        }
      }
    }
  }

  /** The shapes of the first `count` blocks of `band`, read from their coefficients; block i of `band` is block
   *  `first + i` of `extent`. */
  private shapesOf(band: Int16Array, extent: Uint8Array | undefined, first: number, count: number): Uint16Array {
    if (this.shapes.length < count) this.shapes = new Uint16Array(count);
    for (let i = 0; i < count; i += 1)
      this.shapes[i] = blockShape(band, 64 * i, extent === undefined ? 63 : extent[first + i]!);
    return this.shapes;
  }

  /** Copies the first `columns` samples of the first `rows` rows of the edge block to the output from `to`. */
  private copyEdgeBlock(to: number, columns: number, rows: number): void {
    const count = this.frame.components.length;
    const stride = this.frame.width * count;
    for (let row = 0; row < rows; row += 1)
      for (let column = 0; column < columns; column += 1)
        this.data[to + row * stride + column * count] = this.edgeBlock[8 * row + column]!;
  }

  /** The output, every row written; refused when a row lacks its lines. */
  finish(): Uint8Array {
    this.emitter.finish();
    return this.data;
  }
}

/** What the emitter reads for a component: for a component subsampled by exactly two horizontally (and by one or two
 *  vertically), or by exactly two vertically only (4:4:0), whose real width exceeds 2 samples, libjpeg-turbo's
 *  conditions for its fancy upsampling (`jinit_upsampler`), the component upsampled to full resolution; otherwise its
 *  lines as decoded, replicated by the emitter. */
function sourceOf(frame: Frame, component: FrameComponent, lines: ComponentLines): ResampleSource {
  const plain = { lines, scaleX: component.h / frame.maxH, scaleY: component.v / frame.maxV };
  const horizontal = component.h * 2 === frame.maxH;
  const vertical = component.v * 2 === frame.maxV;
  if (horizontal ? !vertical && component.v !== frame.maxV : !vertical || component.h !== frame.maxH) return plain;
  const sourceWidth = Math.ceil((frame.width * component.h) / frame.maxH);
  const sourceHeight = Math.ceil((frame.height * component.v) / frame.maxV);
  if (sourceWidth <= 2) return plain;
  const upsampled = new UpsampledLines(lines, frame.width, sourceWidth, sourceHeight, vertical, horizontal);
  return { lines: upsampled, scaleX: 1, scaleY: 1 };
}
