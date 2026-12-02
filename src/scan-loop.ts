/** The loop of one Huffman scan, sequential or progressive: T.81 A.2 for the order of the blocks, E.2.4 and F.2.2.5
 *  for the restart intervals, B.2.5 for the end of the scan. The coding of the blocks is a `BlockDecoder`'s, a block
 *  at a time (`progressive-blocks.ts`), or a `RunDecoder`'s, a run of units of one row at a time
 *  (`sequential-block.ts`).
 *  Decides: the order of the blocks, where each block's coefficients go, the restart markers, and the end of the scan.
 *  Every rule is jpeg-js's (its `decodeScan`), for the same coefficients and the same verdicts on a
 *  malformed stream:
 *  - a one-component scan counts its blocks over the component's visible blocks per line and does not stop at the
 *    last block within an interval: a block row past the MCU grid is refused;
 *  - after the last MCU, bytes are skipped up to the next marker; after an interval, the marker must follow at once;
 *  - a restart marker of any number continues the scan, any other marker ends it, wherever the scan is.
 *  Two places for the coefficients: a band holding one unit (an MCU row, or a block row for a one-component scan),
 *  handed to `onUnit` when complete, for a sequential picture written as it is decoded, its values dequantized
 *  (`RunMember`); or the coefficients of the whole picture (`wholePicture`), as coded, for a progressive one, whose
 *  scans each refine every block (`ScanMember`).
 *  NOT here: the bits (`entropy-reader.ts`), the codes (`huffman.ts`), the transform (`inverse-dct-islow.ts`). */

import { EntropyReader } from "./entropy-reader";
import { JpegDataError } from "./errors";
import type { Frame, FrameComponent } from "./frame";
import type { HuffmanTable } from "./huffman";

export interface ScanMember {
  readonly component: FrameComponent;
  /** The tables the scan names; a progressive scan uses only one of them (or none, a DC refinement). */
  readonly dc: HuffmanTable | undefined;
  readonly ac: HuffmanTable | undefined;
  /** Natural-order coefficients, rows of `blocksPerLineForMcu` blocks: the unit being decoded (`V` block rows, one
   *  for a one-component scan; zero at its start, `onUnit` clears it), or the whole MCU grid (`wholePicture`). */
  readonly band: Int16Array;
  /** One byte per block of `band`: the zigzag index of the last coefficient written in the block (0: none after the
   *  first), so nothing past it needs reading, by a refinement or by the transform. Kept by the AC scans of a
   *  progressive picture, which only raise it. */
  readonly extent?: Uint8Array;
}

/** A member of a scan decoded a run at a time: a sequential scan, which needs both tables. */
export interface RunMember {
  readonly component: FrameComponent;
  readonly dc: HuffmanTable;
  readonly ac: HuffmanTable;
  /** The steps of the component, natural order: each coefficient is written times its step. */
  readonly quantization: Int32Array;
  /** Natural-order dequantized values, rows of `blocksPerLineForMcu` blocks: the unit being decoded (`V` block rows,
   *  one for a one-component scan; zero at its start, `onUnit` clears it). */
  readonly band: Int32Array;
  /** One shape per block of `band` (`block-shape.ts`), noted at each block. */
  readonly shape?: Int32Array;
}

/** The coding of the blocks of one scan. */
export interface BlockDecoder {
  /** At the start of each restart interval (and of the scan): predictions and end-of-band runs start again. */
  startInterval(): void;
  /** One block of member `index` into its band at `offset`. */
  decode(reader: EntropyReader, member: ScanMember, offset: number, index: number): void;
}

/** The coding of the blocks of one scan, a run of units at a time, into bands of values holding one unit. */
export interface RunDecoder {
  /** As `BlockDecoder.startInterval`. */
  startInterval(): void;
  /** `count` units of one row, from unit `column`: MCUs, each member's `V` rows of `H` blocks in the order of the
   *  scan, or, when `single`, blocks of the one member. */
  decodeRun(reader: EntropyReader, members: readonly RunMember[], column: number, count: number, single: boolean): void;
}

export interface ScanResult {
  /** The offset of the marker that ended the scan. */
  readonly offset: number;
  /** The units handed to `onUnit`, from the first. */
  readonly unitsCompleted: number;
}

interface PlanOfScan {
  readonly frame: Frame;
  /** The DRI value in force (absent or 0: none). */
  readonly resetInterval: number | undefined;
  readonly onUnit: (unit: number) => void;
}

/** A scan decoded a block at a time. */
export interface BlockPlan extends PlanOfScan {
  readonly members: readonly ScanMember[];
  readonly blocks: BlockDecoder;
  /** Whether the bands hold the whole MCU grid (progressive) rather than one unit. */
  readonly wholePicture: boolean;
}

/** A scan decoded a run of units at a time. */
export interface RunPlan extends PlanOfScan {
  readonly members: readonly RunMember[];
  readonly runs: RunDecoder;
}

export type ScanPlan = BlockPlan | RunPlan;

const RST0 = 0xffd0;
const RST7 = 0xffd7;

/** One block of a one-component scan: block `column` of block row `blockRow` of the component. */
export function decodeSingleBlock(reader: EntropyReader, plan: BlockPlan, blockRow: number, column: number): void {
  const member = plan.members[0]!;
  const component = member.component;
  const row = plan.wholePicture ? blockRow : 0;
  plan.blocks.decode(reader, member, 64 * (row * component.blocksPerLineForMcu + column), 0);
}

/** The blocks of one MCU of an interleaved scan: each member's `V` rows of `H` blocks, in the order of the scan. */
export function decodeMcu(reader: EntropyReader, plan: BlockPlan, mcuRow: number, mcuColumn: number): void {
  const { members, blocks, wholePicture } = plan;
  for (let index = 0; index < members.length; index += 1) {
    const member = members[index]!;
    const { h, v, blocksPerLineForMcu } = member.component;
    const firstRow = wholePicture ? mcuRow * v : 0;
    for (let row = 0; row < v; row += 1) {
      const rowStart = 64 * ((firstRow + row) * blocksPerLineForMcu + mcuColumn * h);
      for (let column = 0; column < h; column += 1) blocks.decode(reader, member, rowStart + 64 * column, index);
    }
  }
}

/** Decodes the scan whose coded data starts at `offset`. */
export function decodeScan(data: Uint8Array, offset: number, plan: ScanPlan): ScanResult {
  const { frame, members, onUnit } = plan;
  const starter = "runs" in plan ? plan.runs : plan.blocks;
  const reader = new EntropyReader(data, offset);
  const single = members.length === 1;
  const first = members[0]!.component;
  // The blocks (one-component scan) or MCUs of one unit, and of the scan.
  const perUnit = single ? first.blocksPerLine : frame.mcusPerLine;
  const expected = perUnit * (single ? first.blocksPerColumn : frame.mcusPerColumn);
  const interval = plan.resetInterval || expected;
  let unitsCompleted = 0;
  let mcu = 0;
  let row = 0;
  let column = 0;
  let run = 0;

  while (mcu < expected) {
    starter.startInterval();
    for (let n = 0; n < interval; n += run) {
      // A run: the units left in the row, or in the interval when it ends first.
      run = Math.min(interval - n, perUnit - column);
      if (single && row >= first.blocksPerColumnForMcu) throw new JpegDataError("block-outside-frame");
      if ("runs" in plan) plan.runs.decodeRun(reader, plan.members, column, run, single);
      else if (single) for (let i = 0; i < run; i += 1) decodeSingleBlock(reader, plan, row, column + i);
      else for (let i = 0; i < run; i += 1) decodeMcu(reader, plan, row, column + i);
      mcu += run;
      column += run;
      if (column === perUnit) {
        column = 0;
        row += 1;
        onUnit(unitsCompleted++);
      }
      if (!single && mcu === expected) break;
    }
    if (mcu === expected) reader.offset = nextMarkerOffset(data, reader.offset);
    reader.discardBits();
    const marker = ((data[reader.offset] ?? 0) << 8) | (data[reader.offset + 1] ?? 0);
    if (marker < 0xff00) throw new JpegDataError("marker-not-found");
    if (marker < RST0 || marker > RST7) break;
    reader.offset += 2;
  }
  return { offset: reader.offset, unitsCompleted };
}

/** The offset of the next marker (0xff then anything but 0) from `offset`, moving at least one byte, and stopping two
 *  bytes before the end: jpeg-js's skip of the bytes after a scan's last MCU. */
function nextMarkerOffset(data: Uint8Array, offset: number): number {
  let position = offset;
  do {
    if (data[position] === 0xff && data[position + 1] !== 0x00) break;
    position += 1;
  } while (position < data.length - 2);
  return position;
}
