/** The memory budget of a decode (`maxMemoryUsageInMB`), counted as jpeg-js (the decoder ours replaced) counted it,
 *  for the same verdict on every picture: 256 bytes per quantization table, 16 bytes plus one per symbol per Huffman
 *  table, 128 bytes per block of the MCU grid (its coefficient storage), one byte per decoded sample of each component
 *  (its lines), and the output.
 *  🔴 Written rather than disguised: our decoder allocates neither the coefficients of the whole picture nor every line
 *  (a band and a ring of lines, `component-lines.ts`), so this budget counts more than we use. It was kept so our
 *  decoder refused exactly the pictures jpeg-js refused; counting our real allocations instead would decode bigger
 *  pictures, a separate decision.
 *  NOT here: the resolution limit (`decode.ts`), any size cap a caller sets before decoding. */

import { JpegDataError } from "./errors";

export class MemoryBudget {
  private counted = 0;

  constructor(private readonly limitBytes: number) {}

  /** Counts `bytes` more; refused once the total passes the limit. */
  count(bytes: number): void {
    this.counted += bytes;
    if (this.counted > this.limitBytes) throw new JpegDataError("memory-limit");
  }
}
