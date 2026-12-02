/** The coefficients of a progressive frame (T.81 G.1: each scan refines a spectral band or a bit plane of every block,
 *  so the coefficients of the whole picture are kept until the last scan), one Int16Array per component over its MCU
 *  grid, as jpeg-js keeps them (128 bytes per block, counted in the memory budget at the frame header).
 *  Decides: the block decoder of each scan from its Ss and Ah (jpeg-js's choice: Ss = 0 a DC scan, else an
 *  AC one; Ah = 0 a first scan, else a refinement), the tables each needs (a DC refinement none), and the hand-over to
 *  the output once every scan is read, dequantized with the LAST table of each id, as there.
 *  NOT here: the coding of the blocks (`progressive-blocks.ts`), the loop (`scan-loop.ts`), the output
 *  (`picture-output.ts`). */

import { JpegNotHandledError } from "./errors";
import type { Frame } from "./frame";
import type { HuffmanTable } from "./huffman";
import type { PictureOutput, UnitMember } from "./picture-output";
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

  /** Writes every component into `output`, dequantized with `quantization` (the tables as they stand at the end). */
  writeTo(output: PictureOutput, quantization: readonly (Int32Array | undefined)[]): void {
    const members: UnitMember[] = this.frame.components.map((component, index) => {
      const table = quantization[component.quantizationId];
      if (table === undefined) throw new JpegNotHandledError("missing-table");
      return { component, index, quantization: table, band: this.coefficients[index]!, extent: this.extent[index]! };
    });
    output.writeWholePicture(members);
  }
}

function blocksOf(header: ScanHeader, memberCount: number): BlockDecoder {
  const { spectralStart, spectralEnd, approximationHigh, approximationLow } = header;
  if (spectralStart === 0)
    return approximationHigh === 0 ? dcFirstBlocks(memberCount, approximationLow) : dcRefineBlocks(approximationLow);
  return approximationHigh === 0
    ? acFirstBlocks(spectralStart, spectralEnd, approximationLow)
    : acRefineBlocks(spectralStart, spectralEnd, approximationLow);
}
