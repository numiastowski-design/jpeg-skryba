/** The output of a decode: each component's decoded lines, and the output rows resampled from them, rendered as
 *  libjpeg renders them: its accurate integer inverse DCT (`inverse-dct-islow.ts`) and its triangle-filter upsampling
 *  of a component subsampled by two (`fancy-upsampling.ts`).
 *  Decides: the shape of the lines kept (a ring of two units when the first scan holds every component, so rows are
 *  written as the scan goes and the peak memory is the output plus a few block rows; a plane per component otherwise),
 *  and the hand-over of each unit's values to the lines. The picture is decoded at its own size or, by smaller
 *  transforms, at a half, a quarter or an eighth of it (`scaled-picture.ts`). A component at the picture's own
 *  resolution, in an output of the size the picture is decoded at, keeps no lines: its blocks are transformed straight into the output, each
 *  sample at its place among the interleaved ones (a sixth of a decode was spent copying them there, measured).
 *  An output pixel may be wider than its components (`step`) and its rows converted where they lie as soon as they
 *  are complete (`convert`): the RGB or RGBA of a picture, with no buffer of components beside it.
 *  Tried and dropped (03/12/2026, branch `platitude`): filling the flat units of a picture (an MCU whose blocks hold
 *  their first coefficient only) with their colour, neither transformed, upsampled nor converted. Bytes unchanged
 *  (1572 outputs on 262 files) and 0.90 of the time to RGBA over 260 JPEGs, 0.68 over 30 mostly flat ones; but on 8
 *  real documents where the decode weighs up to 71 % of the reading, the gap was −2.4 % to +2.5 %, inside the noise,
 *  for 1 200 lines of code. Not taken.
 *  NOT here: the conversion itself (`colour-rows.ts`), the decoding of the coefficients (`scan-loop.ts`, `progressive-picture.ts`), the resampling rule (`resample.ts`). */

import { SHAPE_UNKNOWN } from "./block-shape";
import type { RowConverter } from "./colour-rows";
import { ComponentLines } from "./component-lines";
import { UpsampledLines } from "./fancy-upsampling";
import type { Frame, FrameComponent } from "./frame";
import { createIslowInverseDct, type InverseDct } from "./inverse-dct-islow";
import { createReducedInverseDct } from "./inverse-dct-reduced";
import { RowEmitter, type LineSource, type OutputWindow, type ResampleSource } from "./resample";
import { scaledPicture, type BlockSize, type ScaledComponent, type ScaledPicture } from "./scaled-picture";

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
  /** Per component, its transform: one for all at full size, so that its calls see one function. */
  private readonly inverses: InverseDct[];
  /** The picture as it is decoded: at its own size, or at a reduced one (`scaled-picture.ts`). */
  private readonly picture: ScaledPicture;
  /** The samples of a block that crosses the right or bottom edge of the picture, before its visible part is copied. */
  private readonly edgeBlock = new Uint8Array(64);
  /** The bytes of an output pixel. */
  private readonly step: number;
  /** The bytes of an output row, and the rows already converted, from the top. */
  private readonly rowBytes: number;
  private readonly rows: number;
  private converted = 0;
  /** Whether a component is written in place: its samples then lag the rows the emitter has written. */
  private readonly anyInPlace: boolean;

  constructor(
    private readonly frame: Frame,
    /** Whether every component comes in the first scan: the rows are then written unit by unit. */
    private readonly streaming: boolean,
    out: Size,
    /** The bytes of an output pixel, when more than its components. */
    step: number = frame.components.length,
    /** What turns complete rows into the pixels asked for, where they lie. */
    private readonly convert?: RowConverter,
    /** The samples a side of a block of a component at the picture's resolution: 8, or fewer to decode the picture
     *  at a half, a quarter or an eighth of its size. */
    blockSize: BlockSize = 8,
    /** The rectangle of `out` to decode, when not the whole of it: the output holds it alone. */
    window?: OutputWindow,
  ) {
    const held = window ?? { x: 0, y: 0, ...out };
    this.step = step;
    this.rowBytes = held.width * step;
    this.rows = held.height;
    // A unit is a block row in a one-component frame, V block rows otherwise; two units are held.
    const unitRows = (component: FrameComponent) => (frame.components.length === 1 ? 1 : component.v);
    const picture = scaledPicture(frame, blockSize);
    this.picture = picture;
    const transforms = new Map<number, InverseDct>();
    this.inverses = picture.components.map((scaled) => {
      const size = scaled.blockSize;
      if (!transforms.has(size))
        transforms.set(size, size === 8 ? createIslowInverseDct() : createReducedInverseDct(size));
      return transforms.get(size)!;
    });
    // In place: the output is the whole picture at the size it is decoded at.
    const ownSize = window === undefined && out.width === picture.width && out.height === picture.height;
    this.lines = frame.components.map((component, index) => {
      const scaled = picture.components[index]!;
      if (ownSize && scaled.scaleX === 1 && scaled.scaleY === 1) return undefined;
      return streaming
        ? ComponentLines.ring(component, 2 * unitRows(component), scaled.blockSize)
        : ComponentLines.plane(component, scaled.blockSize);
    });
    this.anyInPlace = this.lines.includes(undefined);
    this.data = new Uint8Array(held.width * held.height * step);
    const sources = frame.components.map((component, index): ResampleSource => {
      const lines = this.lines[index];
      return lines === undefined
        ? { lines: NO_LINES, scaleX: 1, scaleY: 1, inPlace: true }
        : sourceOf(picture, picture.components[index]!, lines);
    });
    this.emitter = new RowEmitter(sources, picture, out, this.data, step, window);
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
    // come a block's lines per block row, and a component written in place has every block row of the unit.
    if (this.convert === undefined) return;
    const inPlace = (unit + 1) * this.picture.blockSize * (single ? 1 : this.frame.maxV);
    this.convertUpTo(this.anyInPlace ? inPlace : this.rows);
  }

  /** Whether unit `unit` holds a sample the output reads: false only for a unit wholly outside the rectangle
   *  decoded, which needs no writing. */
  needsUnit(unit: number, single: boolean): boolean {
    return this.frame.components.some((component, index) => {
      const rows = single ? 1 : component.v;
      return this.lines[index]?.needsBlockRows(unit * rows, rows) ?? true;
    });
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
    const inverse = this.inverses[member.index]!;
    if (lines !== undefined) {
      lines.writeBand(band, firstBlockRow, blockRows, component, inverse, shapes);
      return;
    }
    const { width, height } = this.picture;
    const size = this.picture.components[member.index]!.blockSize;
    const count = this.step;
    for (let row = 0; row < blockRows; row += 1) {
      const y = size * (firstBlockRow + row);
      if (y >= height) return;
      const first = row * component.blocksPerLineForMcu;
      for (let column = 0, x = 0; x < width; column += 1, x += size) {
        const shape = shapes === undefined ? SHAPE_UNKNOWN : shapes[first + column]!;
        const to = (y * width + x) * count + member.index;
        if (x + size <= width && y + size <= height)
          inverse(band, 64 * (first + column), this.data, to, width * count, shape, count);
        else {
          inverse(band, 64 * (first + column), this.edgeBlock, 0, 8, shape);
          this.copyEdgeBlock(to, Math.min(size, width - x), Math.min(size, height - y));
        }
      }
    }
  }

  /** Copies the first `columns` samples of the first `rows` rows of the edge block to the output from `to`. */
  private copyEdgeBlock(to: number, columns: number, rows: number): void {
    const count = this.step;
    const stride = this.picture.width * count;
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
 *  conditions for its fancy upsampling (`jinit_upsampler`), the component upsampled to the picture's resolution;
 *  otherwise its lines as decoded, replicated by the emitter. A picture decoded with blocks of one sample is never
 *  upsampled so: libjpeg keeps no rows of context at that size (`jinit_upsampler`, `do_fancy`). */
function sourceOf(picture: ScaledPicture, component: ScaledComponent, lines: ComponentLines): ResampleSource {
  const plain = { lines, scaleX: component.scaleX, scaleY: component.scaleY };
  const horizontal = component.scaleX === 0.5;
  const vertical = component.scaleY === 0.5;
  if (picture.blockSize === 1) return plain;
  if (horizontal ? !vertical && component.scaleY !== 1 : !vertical || component.scaleX !== 1) return plain;
  if (component.width <= 2) return plain;
  const upsampled = new UpsampledLines(lines, picture.width, component.width, component.height, vertical, horizontal);
  return { lines: upsampled, scaleX: 1, scaleY: 1 };
}
