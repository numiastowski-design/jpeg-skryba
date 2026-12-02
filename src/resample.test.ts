/** The output rows: each component's lines resampled to the output size and interleaved, with jpeg-js's
 *  nearest-sample rule (its `getData`): line `0 | (y * v / Vmax * H / outH)`, column likewise. */
import { describe, expect, it } from "vitest";

import { ComponentLines } from "./component-lines";
import type { FrameComponent } from "./frame";
import { RowEmitter } from "./resample";

function componentOf(blocksPerLine: number, blocksPerColumn: number): FrameComponent {
  return {
    id: 1,
    h: 1,
    v: 1,
    quantizationId: 0,
    blocksPerLine,
    blocksPerColumn,
    blocksPerLineForMcu: blocksPerLine,
    blocksPerColumnForMcu: blocksPerColumn,
  };
}

/** A plane whose sample at (line, column) is `line * 16 + column`, every line written. */
function numberedPlane(component: FrameComponent): ComponentLines {
  const lines = ComponentLines.plane(component);
  for (let line = 0; line < component.blocksPerColumn * 8; line += 1)
    for (let column = 0; column < lines.width; column += 1)
      lines.lines[lines.offsetOf(line) + column] = (line * 16 + column) & 0xff;
  lines.written = component.blocksPerColumn * 8;
  return lines;
}

describe("the output rows", () => {
  it("copies one full-size component sample for sample", () => {
    const plane = numberedPlane(componentOf(1, 1));
    const output = new Uint8Array(8 * 8);
    const emitter = new RowEmitter(
      [{ lines: plane, scaleX: 1, scaleY: 1 }],
      { width: 8, height: 8 },
      { width: 8, height: 8 },
      output,
    );
    emitter.finish();
    expect(output[3 * 8 + 5]).toBe(3 * 16 + 5);
  });

  it("interleaves the components and reads a subsampled one at half the position", () => {
    const full = numberedPlane(componentOf(2, 2));
    const half = numberedPlane(componentOf(1, 1));
    const output = new Uint8Array(16 * 16 * 2);
    const emitter = new RowEmitter(
      [
        { lines: full, scaleX: 1, scaleY: 1 },
        { lines: half, scaleX: 0.5, scaleY: 0.5 },
      ],
      { width: 16, height: 16 },
      { width: 16, height: 16 },
      output,
    );
    emitter.finish();
    const pixel = (11 * 16 + 9) * 2;
    expect([output[pixel], output[pixel + 1]]).toEqual([(11 * 16 + 9) & 0xff, 5 * 16 + 4]);
  });

  it("resamples to another output size by the nearest earlier sample", () => {
    const plane = numberedPlane(componentOf(1, 1));
    const output = new Uint8Array(3 * 2);
    new RowEmitter(
      [{ lines: plane, scaleX: 1, scaleY: 1 }],
      { width: 8, height: 8 },
      { width: 3, height: 2 },
      output,
    ).finish();
    // Columns 0 | (x * 8 / 3) = 0, 2, 5; lines 0 | (y * 4) = 0, 4.
    expect([...output]).toEqual([0, 2, 5, 64, 66, 69]);
  });

  it("emits a row as soon as its lines are written, and no sooner", () => {
    const component = componentOf(1, 2);
    const ring = ComponentLines.ring(component, 1);
    const output = new Uint8Array(8 * 16);
    const emitter = new RowEmitter(
      [{ lines: ring, scaleX: 1, scaleY: 1 }],
      { width: 8, height: 16 },
      { width: 8, height: 16 },
      output,
    );
    ring.lines.fill(7);
    ring.written = 8;
    emitter.emitReady();
    expect(emitter.rowsEmitted).toBe(8);
    ring.lines.fill(9);
    ring.written = 16;
    emitter.finish();
    expect([output[7 * 8], output[8 * 8]]).toEqual([7, 9]);
  });

  it("refuses to finish while rows lack their lines", () => {
    const ring = ComponentLines.ring(componentOf(1, 2), 1);
    const emitter = new RowEmitter(
      [{ lines: ring, scaleX: 1, scaleY: 1 }],
      { width: 8, height: 16 },
      { width: 8, height: 16 },
      new Uint8Array(128),
    );
    ring.written = 8;
    expect(() => emitter.finish()).toThrow(/resampling-window/);
  });

  it("lets a source that can write its own lines write them among the samples of the output", () => {
    const plane = numberedPlane(componentOf(1, 1));
    const asked: number[][] = [];
    const writer = {
      width: 8,
      lines: new Uint8Array(8),
      capacity: Number.POSITIVE_INFINITY,
      written: 8,
      offsetOf: () => 0,
      writeInto(line: number, out: Uint8Array, to: number, step: number): void {
        asked.push([line, to, step]);
        for (let x = 0; x < 8; x += 1) out[to + x * step] = 200 + line;
      },
    };
    const output = new Uint8Array(8 * 8 * 2);
    new RowEmitter(
      [
        { lines: plane, scaleX: 1, scaleY: 1 },
        { lines: writer, scaleX: 1, scaleY: 1 },
      ],
      { width: 8, height: 8 },
      { width: 8, height: 8 },
      output,
    ).finish();
    expect(asked[3]).toEqual([3, 3 * 16 + 1, 2]);
    expect([...output.subarray(3 * 16, 3 * 16 + 4)]).toEqual([3 * 16, 203, 3 * 16 + 1, 203]);
  });
});
