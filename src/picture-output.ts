/** The output of a decode: each component's decoded lines, and the output rows resampled from them, rendered as
 *  libjpeg renders them: its accurate integer inverse DCT (`inverse-dct-islow.ts`) and its triangle-filter upsampling
 *  of a component subsampled by two (`fancy-upsampling.ts`).
 *  Decides: the shape of the lines kept (a ring of two units when the first scan holds every component, so rows are
 *  written as the scan goes and the peak memory is the output plus a few block rows; a plane per component otherwise),
 *  and the hand-over of each unit's values to the lines. A component at the picture's own resolution, in an
 *  output of the picture's own size, keeps no lines: its blocks are transformed straight into the output, each
 *  sample at its place among the interleaved ones (a sixth of a decode was spent copying them there, measured).
 *  An output pixel may be wider than its components (`step`) and its rows converted where they lie as soon as they
 *  are complete (`convert`): the RGB or RGBA of a picture, with no buffer of components beside it.
 *  NOT here: the conversion itself (`colour-rows.ts`), the decoding of the coefficients (`scan-loop.ts`, `progressive-picture.ts`), the resampling rule (`resample.ts`). */

import { SHAPE_UNKNOWN } from "./block-shape";
import type { RowConverter } from "./colour-rows";
import { ComponentLines } from "./component-lines";
import { UpsampledLines } from "./fancy-upsampling";
import type { Frame, FrameComponent } from "./frame";
import { createIslowInverseDct, type InverseDct } from "./inverse-dct-islow";
import { RowEmitter, type LineSource, type ResampleSource } from "./resample";

export interface UnitMember {
  readonly component: FrameComponent;
  /** The component's position in the frame. */
  readonly index: number;
  /** The dequantized values of the unit: the transform leaves them changed. */
  readonly band: Int32Array;
  /** Per block of `band`, its shape (`block-shape.ts`), when known. */
  readonly shape?: Int32Array;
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
  /** The bytes of an output pixel. */
  private readonly step: number;
  /** The bytes of an output row, and the rows already converted, from the top. */
  private readonly rowBytes: number;
  private readonly rows: number;
  private converted = 0;

  constructor(
    private readonly frame: Frame,
    /** Whether every component comes in the first scan: the rows are then written unit by unit. */
    private readonly streaming: boolean,
    out: Size,
    /** The bytes of an output pixel, when more than its components. */
    step: number = frame.components.length,
    /** What turns complete rows into the pixels asked for, where they lie. */
    private readonly convert?: RowConverter,
  ) {
    this.step = step;
    this.rowBytes = out.width * step;
    this.rows = out.height;
    // A unit is a block row in a one-component frame, V block rows otherwise; two units are held.
    const unitRows = (component: FrameComponent) => (frame.components.length === 1 ? 1 : component.v);
    const ownSize = out.width === frame.width && out.height === frame.height;
    this.lines = frame.components.map((component) => {
      if (ownSize && component.h === frame.maxH && component.v === frame.maxV) return undefined;
      return streaming ? ComponentLines.ring(component, 2 * unitRows(component)) : ComponentLines.plane(component);
    });
    this.data = new Uint8Array(out.width * out.height * step);
    const sources = frame.components.map((component, index): ResampleSource => {
      const lines = this.lines[index];
      return lines === undefined
        ? { lines: NO_LINES, scaleX: 1, scaleY: 1, inPlace: true }
        : sourceOf(frame, component, lines);
    });
    this.emitter = new RowEmitter(sources, frame, out, this.data, step);
  }

  /** Writes unit `unit` of a picture (a block row when `single`, an MCU row otherwise), and the output rows it
   *  completes. The bands are the caller's to clear or to fill again. */
  writeUnit(members: readonly UnitMember[], unit: number, single: boolean): void {
    for (const member of members) {
      const rows = single ? 1 : member.component.v;
      this.writeBand(member, member.band, member.shape, unit * rows, rows);
    }
    if (!this.streaming) return;
    this.emitter.emitReady();
    // A row is complete once the emitter has written it and the samples written in place have reached it: those
    // come 8 lines per block row, and a component written in place has every block row of the unit.
    if (this.convert !== undefined) this.convertUpTo((unit + 1) * 8 * (single ? 1 : this.frame.maxV));
  }

  /** Converts the rows not yet converted that the emitter has written, below row `limit`. */
  private convertUpTo(limit: number): void {
    const ready = Math.min(this.emitter.rowsEmitted, limit, this.rows);
    if (ready <= this.converted) return;
    this.convert!(this.data, this.converted * this.rowBytes, ready * this.rowBytes);
    this.converted = ready;
  }

  /** Writes `blockRows` rows of blocks of a member from `band` (`shapes` its blocks' shapes), the first being block
   *  row `firstBlockRow` of the component: into its lines, or in place. */
  private writeBand(
    member: UnitMember,
    band: Int32Array,
    shapes: Int32Array | undefined,
    firstBlockRow: number,
    blockRows: number,
  ): void {
    const { component } = member;
    const lines = this.lines[member.index];
    if (lines !== undefined) {
      lines.writeBand(band, firstBlockRow, blockRows, component, this.inverse, shapes);
      return;
    }
    const { width, height } = this.frame;
    const count = this.step;
    for (let row = 0; row < blockRows; row += 1) {
      const y = 8 * (firstBlockRow + row);
      if (y >= height) return;
      const first = row * component.blocksPerLineForMcu;
      for (let column = 0, x = 0; x < width; column += 1, x += 8) {
        const shape = shapes === undefined ? SHAPE_UNKNOWN : shapes[first + column]!;
        const to = (y * width + x) * count + member.index;
        if (x + 8 <= width && y + 8 <= height)
          this.inverse(band, 64 * (first + column), this.data, to, width * count, shape, count);
        else {
          this.inverse(band, 64 * (first + column), this.edgeBlock, 0, 8, shape);
          this.copyEdgeBlock(to, Math.min(8, width - x), Math.min(8, height - y));
        }
      }
    }
  }

  /** Copies the first `columns` samples of the first `rows` rows of the edge block to the output from `to`. */
  private copyEdgeBlock(to: number, columns: number, rows: number): void {
    const count = this.step;
    const stride = this.frame.width * count;
    for (let row = 0; row < rows; row += 1)
      for (let column = 0; column < columns; column += 1)
        this.data[to + row * stride + column * count] = this.edgeBlock[8 * row + column]!;
  }

  /** The output, every row written; refused when a row lacks its lines. */
  finish(): Uint8Array {
    this.emitter.finish();
    if (this.convert !== undefined) this.convertUpTo(this.rows);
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
