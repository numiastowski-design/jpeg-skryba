/** The block geometry of a JPEG frame (T.81 A.2.2 to A.2.4): the MCU grid and, for each component, its blocks, counted
 *  with jpeg-js's formulas (its `prepareComponents`), floating-point steps included, for the same grid:
 *  - MCUs per line `ceil(X / 8 / Hmax)`, per column `ceil(Y / 8 / Vmax)`;
 *  - a component's visible blocks per line `ceil(ceil(X / 8) * H / Hmax)`, per column likewise with Y and V;
 *  - its blocks in the MCU grid, `MCUs per line * H` by `MCUs per column * V`.
 *  Hmax and Vmax start at 1.
 *  NOT here: reading the frame header (`segments.ts`). */

import type { FrameComponentHeader, FrameHeader } from "./segments";

export interface FrameComponent extends FrameComponentHeader {
  readonly blocksPerLine: number;
  readonly blocksPerColumn: number;
  readonly blocksPerLineForMcu: number;
  readonly blocksPerColumnForMcu: number;
}

export interface Frame {
  readonly width: number;
  readonly height: number;
  readonly components: readonly FrameComponent[];
  readonly maxH: number;
  readonly maxV: number;
  readonly mcusPerLine: number;
  readonly mcusPerColumn: number;
}

export function frameGeometry(header: FrameHeader): Frame {
  let maxH = 1;
  let maxV = 1;
  for (const component of header.components) {
    maxH = Math.max(maxH, component.h);
    maxV = Math.max(maxV, component.v);
  }
  const mcusPerLine = Math.ceil(header.width / 8 / maxH);
  const mcusPerColumn = Math.ceil(header.height / 8 / maxV);
  const components = header.components.map((component) => ({
    ...component,
    blocksPerLine: Math.ceil((Math.ceil(header.width / 8) * component.h) / maxH),
    blocksPerColumn: Math.ceil((Math.ceil(header.height / 8) * component.v) / maxV),
    blocksPerLineForMcu: mcusPerLine * component.h,
    blocksPerColumnForMcu: mcusPerColumn * component.v,
  }));
  return { width: header.width, height: header.height, components, maxH, maxV, mcusPerLine, mcusPerColumn };
}
