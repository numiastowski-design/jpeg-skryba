/** The coefficients of a progressive frame (T.81 G.1: each scan refines a spectral band or a bit plane of every block,
 *  so the coefficients of the whole picture are kept until the last scan), one Int16Array per component over its MCU
 *  grid, as jpeg-js keeps them (128 bytes per block, counted in the memory budget at the frame header).
 *  Decides: the block decoder of each scan from its Ss and Ah (jpeg-js's choice: Ss = 0 a DC scan, else an
 *  AC one; Ah = 0 a first scan, else a refinement), the tables each needs (a DC refinement none), and the hand-over to
 *  the output once every scan is read, unit by unit, dequantized with the LAST table of each id, as there: the rows
 *  of each block that its shape marks (`block-shape.ts`), zeros in its other rows, into a band of one unit, as a
 *  sequential scan fills one; the band is never cleared, each block is written whole as far as the transform reads
 *  it (clearing a band of 32-bit values at every unit cost 5 % of a large progressive decode, measured).
 *  Tried and dropped (02/12/2026, measured on two 2410 x 3340 progressive pictures, output unchanged): the blocks of
 *  a row dequantized by a function of their own, called once per row, where `writeTo`, run once per picture, is
 *  compiled while it runs and leaves that code at the end of a row (378 times in one decode, counted): no gain;
 *  the blocks dequantized 4, 16 or 64 at a time into a small band and transformed at once, while still in the
 *  nearest cache, in place of a unit at a time: no gain (the output phase within 1 % at 64, 1 to 4 % slower at 4).
 *  NOT here: the coding of the blocks (`progressive-blocks.ts`), the loop (`scan-loop.ts`), the output
 *  (`picture-output.ts`). */

import { LAST_ROW, ShapeBit } from "./block-shape";
import { SMOOTHED_COEFFICIENTS, smoothBlock, smoothingApplies, type ScanPrecision } from "./block-smoothing";
import { JpegNotHandledError, type JpegWarning } from "./errors";
import type { Frame } from "./frame";
import type { HuffmanTable } from "./huffman";
import { IntLines } from "./inverse-dct-islow";
import type { PictureOutput } from "./picture-output";
import { decodeScanLeniently } from "./lenient-scan";
import {
  acFirstBlocks,
  acRefineBlocks,
  acRefineBlocksAsLibjpeg,
  dcFirstBlocks,
  dcRefineBlocks,
} from "./progressive-blocks";
import { decodeScan, type BlockDecoder, type ScanMember } from "./scan-loop";
import type { ScanHeader } from "./segments";
import type { DamageReport } from "./sequential-block";

/** What libjpeg takes for the precision of every coefficient before a second scan is read. */
const UNKNOWN = new Int32Array(64).fill(-1);

export interface HuffmanTables {
  readonly dc: readonly (HuffmanTable | undefined)[];
  readonly ac: readonly (HuffmanTable | undefined)[];
}

/** What the tolerant reading hands a scan: who is told what was read through. */
export interface LenientReading {
  readonly warn: (warning: JpegWarning) => void;
  readonly damage: DamageReport;
}

export class ProgressivePicture {
  /** The components named by at least one scan, by their position in the frame. */
  readonly scanned = new Set<number>();
  private readonly coefficients: Int16Array[];
  /** Per component, how far the AC scans have written each block (`ScanMember.extent`). */
  private readonly extent: Uint8Array[];
  /** For the tolerant reading: per component, what its scans gave of its first coefficients (libjpeg's `coef_bits`,
   *  kept as `start_pass_phuff_decoder` of jdphuff.c keeps them), the scans read, and the last row of MCUs the last
   *  scan reached with data. */
  private readonly precision: ScanPrecision[];
  private scansRead = 0;
  private lastGoodRow = 0;
  /** The quantization steps the picture is written with, per component, while it is written. */
  private steps: Int32Array[] = [];

  constructor(private readonly frame: Frame) {
    this.coefficients = frame.components.map(
      (component) => new Int16Array(component.blocksPerLineForMcu * component.blocksPerColumnForMcu * 64),
    );
    this.extent = this.coefficients.map((coefficients) => new Uint8Array(coefficients.length / 64));
    this.precision = frame.components.map(() => ({ bits: new Int32Array(64).fill(-1), previous: new Int32Array(64) }));
  }

  /** Decodes the scan whose coded data starts at `offset`; returns the offset of the marker that ended it. With
   *  `lenient`, the scan is read as libjpeg reads a damaged one (`lenient-scan.ts`). */
  decodeScan(
    data: Uint8Array,
    offset: number,
    header: ScanHeader,
    tables: HuffmanTables,
    resetInterval: number | undefined,
    lenient?: LenientReading,
  ): number {
    const dcScan = header.spectralStart === 0;
    const first = header.approximationHigh === 0;
    const members = header.components.map((selector): ScanMember & { index: number } => {
      const index = this.frame.components.findIndex((component) => component.id === selector.id);
      const component = this.frame.components[index];
      if (component === undefined) throw new JpegNotHandledError("scan-layout");
      const dc = tables.dc[selector.dcTable];
      const ac = tables.ac[selector.acTable];
      if ((dcScan && first && dc === undefined) || (!dcScan && ac === undefined))
        throw new JpegNotHandledError("missing-table");
      return { component, index, dc, ac, band: this.coefficients[index]!, extent: this.extent[index]! };
    });
    if (members.length === 0 || new Set(members.map((member) => member.index)).size !== members.length)
      throw new JpegNotHandledError("scan-layout");
    const plan = { frame: this.frame, members, resetInterval, wholePicture: true, onUnit: () => undefined };
    for (const member of members) this.scanned.add(member.index);
    if (lenient === undefined)
      return decodeScan(data, offset, { ...plan, blocks: blocksOf(header, members.length) }).offset;
    this.notePrecision(header, members);
    const blocks = blocksOf(header, members.length, lenient.damage);
    const result = decodeScanLeniently(data, offset, { ...plan, blocks }, lenient.warn);
    this.lastGoodRow = result.lastGoodRow;
    return result.offset;
  }

  /** What libjpeg notes at the start of a progressive scan (`start_pass_phuff_decoder`): for each component of the
   *  scan, the bit position each coefficient of its band is now known to, and what it was before. A scan whose band
   *  or bit positions libjpeg stops on is read here as the plain reading reads it, its band kept within the block. */
  private notePrecision(header: ScanHeader, members: readonly { readonly index: number }[]): void {
    const { spectralStart: ss, approximationLow: al } = header;
    const se = Math.min(header.spectralEnd, 63);
    this.scansRead += 1;
    for (const { index } of members) {
      const { bits, previous } = this.precision[index]!;
      for (let k = Math.min(ss, 1); k <= Math.max(se, SMOOTHED_COEFFICIENTS - 1); k += 1)
        previous[k] = this.scansRead > 1 ? bits[k]! : 0;
      for (let k = ss; k <= se; k += 1) bits[k] = al;
    }
  }

  /** Writes every component into `output`, dequantized with `quantization` (the tables as they stand at the end),
   *  unit by unit (a block row of a one-component frame, an MCU row otherwise): with a streaming output only a ring
   *  of lines is kept. With `warn` (the tolerant reading), a picture whose scans stopped early is smoothed as libjpeg
   *  smooths it (`block-smoothing.ts`), and `warn` is told. */
  writeTo(
    output: PictureOutput,
    quantization: readonly (Int32Array | undefined)[],
    warn?: (warning: JpegWarning) => void,
  ): void {
    const single = this.frame.components.length === 1;
    const members = this.frame.components.map((component, index) => {
      const steps = quantization[component.quantizationId];
      if (steps === undefined) throw new JpegNotHandledError("missing-table");
      const rows = single ? 1 : component.v;
      const blocks = rows * component.blocksPerLineForMcu;
      const band = new Int32Array(64 * blocks);
      const shapes = new Int32Array(blocks);
      return { component, index, band, shape: shapes, steps, rows };
    });
    const units = single ? this.frame.components[0]!.blocksPerColumn : this.frame.mcusPerColumn;
    this.steps = members.map((member) => member.steps);
    const smoothed = warn !== undefined && smoothingApplies(this.precision, this.steps);
    if (smoothed) warn("coefficients-smoothed");
    const work = new Int16Array(64);
    const window = new Int32Array(25);
    for (let unit = 0; unit < units; unit += 1) {
      // A unit outside the rectangle decoded is neither dequantized nor transformed.
      if (!output.needsUnit(unit, single)) continue;
      for (const { component, index, band, shape, steps, rows } of members) {
        const coefficients = this.coefficients[index]!;
        const extent = this.extent[index]!;
        const perLine = component.blocksPerLineForMcu;
        for (let row = 0; row < rows; row += 1) {
          // The blocks of the MCU padding, past `blocksPerLine`, are never written.
          for (let column = 0; column < component.blocksPerLine; column += 1) {
            const block = row * perLine + column;
            const source = unit * rows * perLine + block;
            if (smoothed) {
              this.smoothInto(work, window, index, unit * rows + row, column);
              shape[block] = dequantizeShaped(work, 0, 63, steps, band, 64 * block);
              continue;
            }
            shape[block] = dequantizeShaped(coefficients, 64 * source, extent[source]!, steps, band, 64 * block);
          }
        }
      }
      output.writeUnit(members, unit, single);
    }
  }

  /** Copies into `work` the block of column `column` of block row `blockRow` of component `index`, its first
   *  coefficients estimated from the first values of the blocks around it (`window`, filled here: a column standing
   *  for the one it lacks at the left and at the right of the component). The rows the last scan did not reach with
   *  data are judged by what was known before that scan (libjpeg's `last_good_iMCU_row`). */
  private smoothInto(work: Int16Array, window: Int32Array, index: number, blockRow: number, column: number): void {
    const component = this.frame.components[index]!;
    const coefficients = this.coefficients[index]!;
    const perLine = component.blocksPerLineForMcu;
    const lastColumn = component.blocksPerLine - 1;
    const rows = neighbourRows(this.frame, component, blockRow);
    for (let i = 0; i < 5; i += 1)
      for (let j = 0; j < 5; j += 1) {
        const at = Math.min(Math.max(column + j - 2, 0), lastColumn);
        window[5 * i + j] = coefficients[64 * (rows[i]! * perLine + at)]!;
      }
    const from = 64 * (blockRow * perLine + column);
    work.set(coefficients.subarray(from, from + 64));
    const precision = this.precision[index]!;
    const reached = Math.floor(blockRow / component.v) <= this.lastGoodRow;
    // Before the second scan, libjpeg holds nothing of what was known earlier: every coefficient counts as unknown.
    const before = this.scansRead > 1 ? precision.previous : UNKNOWN;
    smoothBlock(work, window, reached ? precision.bits : before, this.steps[index]!);
  }
}

/** For `ProgressivePicture.smoothInto`: the block rows libjpeg reads around block row `blockRow` of `component`
 *  (`decompress_smooth_data`: `prev_prev_block_row` to `next_next_block_row`), from two above to two below, a row
 *  standing for the one it lacks at the top and at the bottom of the picture. libjpeg counts the rows of the last
 *  row of MCUs with that row's own count of block rows: kept, for the same neighbours. */
function neighbourRows(frame: Frame, component: Frame["components"][number], blockRow: number): number[] {
  const mcuRow = Math.floor(blockRow / component.v);
  const last = mcuRow >= frame.mcusPerColumn - 1;
  const blockRows = last ? component.blocksPerColumn % component.v || component.v : component.v;
  const counted = mcuRow * blockRows + (blockRow % component.v);
  const total = blockRows * frame.mcusPerColumn;
  const above = counted > 0 ? blockRow - 1 : blockRow;
  const below = counted < total - 1 ? blockRow + 1 : blockRow;
  return [counted > 1 ? blockRow - 2 : above, above, blockRow, below, counted < total - 2 ? blockRow + 2 : below];
}

/** Writes the block of coefficients at `from`, each times its step, into `values` at `to`, as far as the transform
 *  reads a block of its shape, and returns that shape (`block-shape.ts`), read in the same pass: `last` bounds the
 *  zigzag index of the block's last non-zero coefficient, and no row past it is read. The first value alone when
 *  `last` is 0; else the first row, and, once a row under it holds a value, every row, zeros in those that hold
 *  none. A shape with a row under the first carries the word on the size of the values, all seen
 *  (`ShapeBit.RANGE_TOLD`). Each row is read once: the shape read first by `blockShape`, then the rows it marked
 *  read again to be dequantized, took 3 % more of the output of a large progressive picture (measured). */
export function dequantizeShaped(
  c: Int16Array,
  from: number,
  last: number,
  steps: Int32Array,
  values: Int32Array,
  to: number,
): number {
  const first = Math.imul(c[from]!, steps[0]!);
  values[to] = first;
  if (last === 0) return 0;
  let wide = first + IntLines.LIMIT;
  let any = 0;
  for (let i = 1; i < 8; i += 1) {
    const raw = c[from + i]!;
    any |= raw;
    const value = Math.imul(raw, steps[i]!);
    values[to + i] = value;
    wide |= value + IntLines.LIMIT;
  }
  let shape = any === 0 ? 0 : 1;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let c4 = 0;
  let c5 = 0;
  let c6 = 0;
  let c7 = 0;
  const lastRow = LAST_ROW[last]!;
  for (let row = 1, at = 8; row <= lastRow; row += 1, at += 8) {
    const source = from + at;
    const target = to + at;
    const r0 = c[source]!;
    const r1 = c[source + 1]!;
    const r2 = c[source + 2]!;
    const r3 = c[source + 3]!;
    const r4 = c[source + 4]!;
    const r5 = c[source + 5]!;
    const r6 = c[source + 6]!;
    const r7 = c[source + 7]!;
    if ((r0 | r1 | r2 | r3 | r4 | r5 | r6 | r7) === 0) {
      if (shape > 1) for (let i = target; i < target + 8; i += 1) values[i] = 0;
      continue;
    }
    if (shape <= 1) for (let i = to + 8; i < target; i += 1) values[i] = 0;
    shape |= 1 << row;
    c0 |= r0;
    c1 |= r1;
    c2 |= r2;
    c3 |= r3;
    c4 |= r4;
    c5 |= r5;
    c6 |= r6;
    c7 |= r7;
    const w0 = Math.imul(r0, steps[at]!);
    const w1 = Math.imul(r1, steps[at + 1]!);
    const w2 = Math.imul(r2, steps[at + 2]!);
    const w3 = Math.imul(r3, steps[at + 3]!);
    const w4 = Math.imul(r4, steps[at + 4]!);
    const w5 = Math.imul(r5, steps[at + 5]!);
    const w6 = Math.imul(r6, steps[at + 6]!);
    const w7 = Math.imul(r7, steps[at + 7]!);
    values[target] = w0;
    values[target + 1] = w1;
    values[target + 2] = w2;
    values[target + 3] = w3;
    values[target + 4] = w4;
    values[target + 5] = w5;
    values[target + 6] = w6;
    values[target + 7] = w7;
    wide |= (w0 + IntLines.LIMIT) | (w1 + IntLines.LIMIT) | (w2 + IntLines.LIMIT) | (w3 + IntLines.LIMIT);
    wide |= (w4 + IntLines.LIMIT) | (w5 + IntLines.LIMIT) | (w6 + IntLines.LIMIT) | (w7 + IntLines.LIMIT);
  }
  if (shape <= 1) return shape;
  for (let i = to + 8 * (lastRow + 1); i < to + 64; i += 1) values[i] = 0;
  const low = (c0 === 0 ? 0 : 0x100) | (c1 === 0 ? 0 : 0x200) | (c2 === 0 ? 0 : 0x400) | (c3 === 0 ? 0 : 0x800);
  const high = (c4 === 0 ? 0 : 0x1000) | (c5 === 0 ? 0 : 0x2000) | (c6 === 0 ? 0 : 0x4000) | (c7 === 0 ? 0 : 0x8000);
  const range = wide >>> IntLines.SHIFT === 0 ? ShapeBit.RANGE_TOLD : ShapeBit.RANGE_TOLD | ShapeBit.WIDE;
  return shape | low | high | range;
}

/** The coding of the blocks of a scan; with `damage`, read as libjpeg reads a damaged stream. */
function blocksOf(header: ScanHeader, memberCount: number, damage?: DamageReport): BlockDecoder {
  const { spectralStart, spectralEnd, approximationHigh, approximationLow } = header;
  if (spectralStart === 0)
    return approximationHigh === 0
      ? dcFirstBlocks(memberCount, approximationLow, damage)
      : dcRefineBlocks(approximationLow);
  if (approximationHigh === 0) return acFirstBlocks(spectralStart, spectralEnd, approximationLow, damage);
  return damage === undefined
    ? acRefineBlocks(spectralStart, spectralEnd, approximationLow)
    : acRefineBlocksAsLibjpeg(spectralStart, spectralEnd, approximationLow, damage);
}
