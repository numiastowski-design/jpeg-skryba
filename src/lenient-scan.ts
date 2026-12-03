/** The loop of one Huffman scan read as libjpeg reads a damaged one, for the tolerant reading (`decode.ts`): where
 *  the strict loop (`scan-loop.ts`) refuses, this one goes on and says what it met.
 *  - Coded data that end before the unit being decoded does (a marker, or the end of the bytes): the missing bits
 *    read as zeros to the end of that unit, and the units left in the restart interval are not decoded, they keep
 *    zero coefficients (`jpeg_fill_bit_buffer` and `decode_mcu`, jdhuff.c and jdphuff.c: `insufficient_data`).
 *  - At each restart interval, the next marker is looked for past whatever bytes are left (`read_restart_marker` and
 *    `next_marker`, jdmarker.c). The restart marker expected is passed; any other is judged as
 *    `jpeg_resync_to_restart` judges it: one of the two restart markers after the expected one, or a marker that is
 *    not a restart, is left where it is and the interval is read as empty; one of the two before it is passed over
 *    for the marker after it; any other restart marker is taken for the expected one.
 *  - After the last unit, the scan ends at the next marker.
 *  The coding of the blocks is the strict loops' own (`sequential-block.ts`, `progressive-blocks.ts`), told to read
 *  an invalid code as libjpeg does. It never meets a marker: it is handed the bytes of one interval at a time, and
 *  reads zeros past them, as the reader does past the end of any bytes (`entropy-reader.ts`).
 *  NOT here: what a caller is told (`decode.ts`), the markers between scans (`decode.ts`). */

import { EntropyReader } from "./entropy-reader";
import type { JpegWarning } from "./errors";
import { decodeMcu, decodeSingleBlock, type ScanPlan } from "./scan-loop";

const RST0 = 0xd0;
const RST7 = 0xd7;
const SOF0 = 0xc0;
const EOI = 0xd9;
const NO_BYTES = new Uint8Array(0);

export interface FoundMarker {
  /** Where the marker starts (its first 0xff), or the end of the bytes when there is none. */
  readonly offset: number;
  /** The byte after the marker's code. */
  readonly after: number;
  /** The marker's second byte; an end of image when the bytes end first, as libjpeg's readers hand one
   *  (`fill_input_buffer`, jdatasrc.c). */
  readonly code: number;
  /** Whether the bytes ended before any marker. */
  readonly ended: boolean;
}

/** The next marker from `from`, as `next_marker` of jdmarker.c finds it: 0xff, any more 0xff, then a byte that is
 *  not zero. A 0xff followed by zero is data. */
export function markerFrom(data: Uint8Array, from: number): FoundMarker {
  for (let at = from; at < data.length; at += 1) {
    if (data[at] !== 0xff) continue;
    let code = at + 1;
    while (code < data.length && data[code] === 0xff) code += 1;
    if (code >= data.length) return { offset: at, after: data.length, code: EOI, ended: true };
    if (data[code] !== 0) return { offset: at, after: code + 1, code: data[code]!, ended: false };
    at = code;
  }
  return { offset: data.length, after: data.length, code: EOI, ended: true };
}

/** The coded bytes `data[from..to)` as the bit reader takes them. Several 0xff before a zero are one 0xff of data
 *  to libjpeg (`jpeg_fill_bit_buffer`): the reader would see a marker there, so such bytes are copied without the
 *  extra 0xff. */
function codedBytes(data: Uint8Array, from: number, to: number): Uint8Array {
  let doubled = false;
  for (let at = from; at + 1 < to && !doubled; at += 1) doubled = data[at] === 0xff && data[at + 1] === 0xff;
  if (!doubled) return data.subarray(from, to);
  const bytes = new Uint8Array(to - from);
  let length = 0;
  for (let at = from; at < to; at += 1) if (data[at] !== 0xff || data[at + 1] !== 0xff) bytes[length++] = data[at]!;
  return bytes.subarray(0, length);
}

/** What `jpeg_resync_to_restart` does of the marker `code` met where restart marker number `expected` was due:
 *  "take" it for the expected one, "skip" it for the marker after it, or "keep" it unread. */
function resyncAction(code: number, expected: number): "take" | "skip" | "keep" {
  if (code < SOF0) return "skip";
  if (code < RST0 || code > RST7) return "keep";
  const number = code - RST0;
  if (number === ((expected + 1) & 7) || number === ((expected + 2) & 7)) return "keep";
  if (number === ((expected - 1) & 7) || number === ((expected - 2) & 7)) return "skip";
  return "take";
}

export interface LenientScanResult {
  /** The offset of the marker that ended the scan (the end of the bytes when none did). */
  readonly offset: number;
  /** The last row of MCUs of the picture in which a unit was started with data left for it
   *  (libjpeg's `last_good_iMCU_row`). */
  readonly lastGoodRow: number;
}

/** Decodes the scan whose coded data starts at `offset`, to its last unit whatever the data. `warn` is told what was
 *  read through. */
export function decodeScanLeniently(
  data: Uint8Array,
  offset: number,
  plan: ScanPlan,
  warn: (warning: JpegWarning) => void,
): LenientScanResult {
  const { frame, members, onUnit } = plan;
  const starter = "runs" in plan ? plan.runs : plan.blocks;
  const single = members.length === 1;
  const first = members[0]!.component;
  const perRow = single ? first.blocksPerLine : frame.mcusPerLine;
  const rows = single ? first.blocksPerColumn : frame.mcusPerColumn;
  // The rows of a one-component scan are block rows: `V` of them to a row of MCUs of the picture.
  const rowsPerMcuRow = single ? first.v : 1;
  const interval = plan.resetInterval ?? 0;

  let marker = markerFrom(data, offset);
  let bytes = codedBytes(data, offset, marker.offset);
  let reader = new EntropyReader(bytes, 0);
  let insufficient = false;
  let restartsToGo = interval;
  let nextRestart = 0;
  let lastGoodRow = 0;

  /** The next marker is due: passes it, or resynchronises. */
  const restart = (): void => {
    if (reader.offset < bytes.length) warn("extraneous-bytes");
    let fresh = marker.code === RST0 + nextRestart;
    if (!fresh) {
      warn("restart-marker-misplaced");
      for (;;) {
        const action = resyncAction(marker.code, nextRestart);
        if (action === "skip") {
          marker = markerFrom(data, marker.after);
          continue;
        }
        fresh = action === "take";
        break;
      }
    }
    nextRestart = (nextRestart + 1) & 7;
    starter.startInterval();
    restartsToGo = interval;
    if (fresh) {
      const from = marker.after;
      marker = markerFrom(data, from);
      bytes = codedBytes(data, from, marker.offset);
      insufficient = false;
    } else bytes = NO_BYTES;
    reader = new EntropyReader(bytes, 0);
  };

  starter.startInterval();
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < perRow; column += 1) {
      if (interval > 0 && restartsToGo === 0) restart();
      if (!insufficient) {
        lastGoodRow = Math.floor(row / rowsPerMcuRow);
        if ("runs" in plan) plan.runs.decodeRun(reader, plan.members, column, 1, single);
        else if (single) decodeSingleBlock(reader, plan, row, column);
        else decodeMcu(reader, plan, row, column);
        // A bit past the bytes was read: `count` bits of the `next - length` zero bytes loaded are still unread.
        if (reader.next > bytes.length && reader.count < 8 * (reader.next - bytes.length)) {
          insufficient = true;
          warn("scan-data-missing");
        }
      }
      restartsToGo -= 1;
    }
    onUnit(row);
  }
  if (!insufficient && reader.offset < bytes.length) warn("extraneous-bytes");
  return { offset: marker.offset, lastGoodRow };
}
