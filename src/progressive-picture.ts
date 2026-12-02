/** The coefficients of a progressive frame (T.81 G.1: each scan refines a spectral band or a bit plane of every block,
 *  so the coefficients of the whole picture are kept until the last scan), one Int16Array per component over its MCU
 *  grid, as jpeg-js keeps them (128 bytes per block, counted in the memory budget at the frame header).
 *  Decides: the block decoder of each scan from its Ss and Ah (jpeg-js's choice: Ss = 0 a DC scan, else an
 *  AC one; Ah = 0 a first scan, else a refinement), the tables each needs (a DC refinement none), and the hand-over to
 *  the output once every scan is read, unit by unit, dequantized with the LAST table of each id, as there: the rows
 *  of each block that its shape marks (`block-shape.ts`), zeros in its other rows, into a band of one unit, as a
 *  sequential scan fills one; the band is never cleared, each block is written whole as far as the transform reads
 *  it (clearing a band of 32-bit values at every unit cost 5 % of a large progressive decode, measured).
 *  NOT here: the coding of the blocks (`progressive-blocks.ts`), the loop (`scan-loop.ts`), the output
 *  (`picture-output.ts`). */

import { blockShape, ShapeBit } from "./block-shape";
import { JpegNotHandledError } from "./errors";
import type { Frame } from "./frame";
import type { HuffmanTable } from "./huffman";
import { IntLines } from "./inverse-dct-islow";
import type { PictureOutput } from "./picture-output";
import { acFirstBlocks, acRefineBlocks, dcFirstBlocks, dcRefineBlocks } from "./progressive-blocks";
import { decodeScan, type BlockDecoder, type ScanMember } from "./scan-loop";
import type { ScanHeader } from "./segments";

export interface HuffmanTables {
  readonly dc: readonly (HuffmanTable | undefined)[];
  readonly ac: readonly (HuffmanTable | undefined)[];
}

export class ProgressivePicture {
  /** The components named by at least one scan, by their position in the frame. */
  readonly scanned = new Set<number>();
  private readonly coefficients: Int16Array[];
  /** Per component, how far the AC scans have written each block (`ScanMember.extent`). */
  private readonly extent: Uint8Array[];

  constructor(private readonly frame: Frame) {
    this.coefficients = frame.components.map(
      (component) => new Int16Array(component.blocksPerLineForMcu * component.blocksPerColumnForMcu * 64),
    );
    this.extent = this.coefficients.map((coefficients) => new Uint8Array(coefficients.length / 64));
  }

  /** Decodes the scan whose coded data starts at `offset`; returns the offset of the marker that ended it. */
  decodeScan(
    data: Uint8Array,
    offset: number,
    header: ScanHeader,
    tables: HuffmanTables,
    resetInterval: number | undefined,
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
    const result = decodeScan(data, offset, {
      frame: this.frame,
      members,
      resetInterval,
      blocks: blocksOf(header, members.length),
      wholePicture: true,
      onUnit: () => undefined,
    });
    for (const member of members) this.scanned.add(member.index);
    return result.offset;
  }

  /** Writes every component into `output`, dequantized with `quantization` (the tables as they stand at the end),
   *  unit by unit (a block row of a one-component frame, an MCU row otherwise): with a streaming output only a ring
   *  of lines is kept. */
  writeTo(output: PictureOutput, quantization: readonly (Int32Array | undefined)[]): void {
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
    for (let unit = 0; unit < units; unit += 1) {
      for (const { component, index, band, shape, steps, rows } of members) {
        const coefficients = this.coefficients[index]!;
        const extent = this.extent[index]!;
        const perLine = component.blocksPerLineForMcu;
        for (let row = 0; row < rows; row += 1) {
          // The blocks of the MCU padding, past `blocksPerLine`, are never written.
          for (let column = 0; column < component.blocksPerLine; column += 1) {
            const block = row * perLine + column;
            const source = unit * rows * perLine + block;
            const marks = blockShape(coefficients, 64 * source, extent[source]!);
            shape[block] = dequantizeBlock(coefficients, 64 * source, steps, marks, band, 64 * block);
          }
        }
      }
      output.writeUnit(members, unit, single);
    }
  }
}

/** Writes the block of coefficients at `from`, each times its step, into `values` at `to`, as far as the transform
 *  reads a block of that shape: the first value alone when `shape` marks nothing; the first row when it marks no row
 *  under it; else every row, zeros in those it does not mark. Returns the shape, with the word on the size of the
 *  values where every one was seen (`ShapeBit.RANGE_TOLD`). */
function dequantizeBlock(
  coefficients: Int16Array,
  from: number,
  steps: Int32Array,
  shape: number,
  values: Int32Array,
  to: number,
): number {
  const first = Math.imul(coefficients[from]!, steps[0]!);
  values[to] = first;
  if (shape === 0) return shape;
  // `wide` gathers the values, each plus the limit of the 32-bit lines: shifted once at the end.
  let wide = first + IntLines.LIMIT;
  for (let i = 1; i < 8; i += 1) {
    const value = Math.imul(coefficients[from + i]!, steps[i]!);
    values[to + i] = value;
    wide |= value + IntLines.LIMIT;
  }
  if ((shape & ShapeBit.ROWS_UNDER_FIRST) === 0) return shape;
  for (let row = 1, at = 8; row < 8; row += 1, at += 8) {
    const target = to + at;
    if (((shape >> row) & 1) === 0) {
      for (let i = target; i < target + 8; i += 1) values[i] = 0;
      continue;
    }
    const source = from + at;
    const w0 = Math.imul(coefficients[source]!, steps[at]!);
    const w1 = Math.imul(coefficients[source + 1]!, steps[at + 1]!);
    const w2 = Math.imul(coefficients[source + 2]!, steps[at + 2]!);
    const w3 = Math.imul(coefficients[source + 3]!, steps[at + 3]!);
    const w4 = Math.imul(coefficients[source + 4]!, steps[at + 4]!);
    const w5 = Math.imul(coefficients[source + 5]!, steps[at + 5]!);
    const w6 = Math.imul(coefficients[source + 6]!, steps[at + 6]!);
    const w7 = Math.imul(coefficients[source + 7]!, steps[at + 7]!);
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
  return shape | (wide >>> IntLines.SHIFT === 0 ? ShapeBit.RANGE_TOLD : ShapeBit.RANGE_TOLD | ShapeBit.WIDE);
}

function blocksOf(header: ScanHeader, memberCount: number): BlockDecoder {
  const { spectralStart, spectralEnd, approximationHigh, approximationLow } = header;
  if (spectralStart === 0)
    return approximationHigh === 0 ? dcFirstBlocks(memberCount, approximationLow) : dcRefineBlocks(approximationLow);
  return approximationHigh === 0
    ? acFirstBlocks(spectralStart, spectralEnd, approximationLow)
    : acRefineBlocks(spectralStart, spectralEnd, approximationLow);
}
