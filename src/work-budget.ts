/** CPU TIME. A scan walks every block it covers, over its band Ss..Se, whatever bytes it carries: a progressive
 *  refinement scan of end-of-band runs costs a dozen bytes and still a whole walk of the picture. A stream can line up
 *  hundreds of them (255 refinement scans on 12 MP took 7.5 s in a review of the same guard in docs-scribe, 06/10/2026),
 *  so the scan count bounds nothing: the walk itself is summed, in coefficients, from each scan header, and the scan
 *  that would take it past `MAX_WORK_RATIO` times the picture's coefficients is refused BEFORE it is decoded. The work
 *  done on a refused stream therefore never exceeds the bound.
 *  Decides: the cost of a scan, and the refusal (`work-limit`).
 *  NOT here: reading the scan header (`segments.ts`), decoding the scan (`scan-loop.ts`, `progressive-picture.ts`). */

import { JpegDataError } from "./errors";
import type { Frame } from "./frame";
import type { ScanHeader } from "./segments";

/** Starting value to calibrate, carried over from docs-scribe's decoder: its 12 progressive fixture JPEGs walk 1.03 to
 *  2.66 times their coefficients, the hostile stream of its review 250 times. */
const MAX_WORK_RATIO = 8;

/** Least cost of a scan per block, in coefficients: a DC scan walks one coefficient but pays the per-block cost of the
 *  loop (255 DC refinements on 12 MP 4:4:4 took 3 s under the guard without it, docs-scribe's counter-review of
 *  06/10/2026). Starting value to calibrate: with it docs-scribe's 72 fixture JPEGs walk 1.00 to 2.91. */
const MIN_SCAN_COST = 8;

export class WorkBudget {
  private readonly limit: number;
  private walked = 0;

  constructor(private readonly frame: Frame) {
    const blocks = frame.components.reduce(
      (sum, component) => sum + component.blocksPerLine * component.blocksPerColumn,
      0,
    );
    this.limit = MAX_WORK_RATIO * blocks * 64;
  }

  /** Adds the walk of this scan; refuses it, before any of its data is read, when the total would pass the bound. */
  charge(header: ScanHeader): void {
    const band = Math.max(header.spectralEnd - header.spectralStart + 1, MIN_SCAN_COST);
    this.walked += this.blocksCovered(header) * band;
    if (this.walked > this.limit) throw new JpegDataError("work-limit");
  }

  /** A scan of one component walks that component's blocks; an interleaved scan walks every MCU, each holding H x V
   *  blocks of each of its components. A component the frame does not have costs nothing here: the scan is refused
   *  for it where it is decoded. */
  private blocksCovered(header: ScanHeader): number {
    const { frame } = this;
    const componentOf = (id: number) => frame.components.find((component) => component.id === id);
    if (header.components.length === 1) {
      const component = componentOf(header.components[0]!.id);
      return component === undefined ? 0 : component.blocksPerLine * component.blocksPerColumn;
    }
    const perMcu = header.components.reduce((sum, selector) => {
      const component = componentOf(selector.id);
      return sum + (component === undefined ? 0 : component.h * component.v);
    }, 0);
    return frame.mcusPerLine * frame.mcusPerColumn * perMcu;
  }
}
