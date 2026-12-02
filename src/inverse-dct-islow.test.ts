/** The inverse DCT with libjpeg's "accurate integer" arithmetic (`jpeg_idct_islow`, jidctint.c). Checked here: a flat
 *  block, the range limit, and closeness to the exact transform (T.81 A.3.3) within one level on seeded blocks. Its
 *  agreement with libjpeg-turbo itself is held on every JPEG of the repository (`decode.fixtures.test.ts`). */
import { describe, expect, it } from "vitest";

import { blockShape, ShapeBit } from "./block-shape";
import { createIslowInverseDct } from "./inverse-dct-islow";
import { ZIGZAG_TO_NATURAL } from "./zigzag";

const FLAT_ONE = new Int32Array(64).fill(1);

/** The values the transform takes: each coefficient times its step. The transform changes them, so each call gets
 *  its own. */
function valuesOf(coefficients: Int16Array, quantization: Int32Array): Int32Array {
  return Int32Array.from(coefficients, (coefficient, at) => Math.imul(coefficient, quantization[at]!));
}

/** The shape of a block as a scan that dequantizes tells it: its marks, and whether a value leaves +-2^13. */
function toldShape(coefficients: Int16Array, quantization: Int32Array): number {
  const wide = valuesOf(coefficients, quantization).some((value) => value < -8192 || value >= 8192);
  return blockShape(coefficients, 0, 63) | ShapeBit.RANGE_TOLD | (wide ? ShapeBit.WIDE : 0);
}

/** The exact inverse DCT of T.81 A.3.3, level-shifted, rounded and clamped. */
function exactInverse(coefficients: Int16Array, quantization: Int32Array): number[] {
  const out: number[] = [];
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let v = 0; v < 8; v += 1) {
        for (let u = 0; u < 8; u += 1) {
          const cu = u === 0 ? Math.SQRT1_2 : 1;
          const cv = v === 0 ? Math.SQRT1_2 : 1;
          const value = coefficients[v * 8 + u]! * quantization[v * 8 + u]!;
          sum +=
            cu * cv * value * Math.cos(((2 * x + 1) * u * Math.PI) / 16) * Math.cos(((2 * y + 1) * v * Math.PI) / 16);
        }
      }
      out.push(Math.min(255, Math.max(0, Math.round(sum / 4 + 128))));
    }
  }
  return out;
}

describe("libjpeg's accurate integer inverse DCT", () => {
  const inverse = createIslowInverseDct();

  it("gives a flat block for a DC-only block: DC 8 at step 1 is 129", () => {
    const block = new Int16Array(64);
    block[0] = 8;
    const out = new Uint8Array(64);
    inverse(valuesOf(block, FLAT_ONE), 0, out);
    expect([...out]).toEqual(Array.from({ length: 64 }, () => 129));
  });

  it("clamps to [0, 255] through libjpeg's range-limit table", () => {
    const block = new Int16Array(64);
    const out = new Uint8Array(64);
    block[0] = 1500;
    inverse(valuesOf(block, FLAT_ONE), 0, out);
    expect(out[0]).toBe(255);
    block[0] = -1500;
    inverse(valuesOf(block, FLAT_ONE), 0, out);
    expect(out[0]).toBe(0);
  });

  it("stays within one level of the exact transform on seeded blocks", () => {
    let state = 12345;
    const next = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0);
    let worst = 0;
    for (let trial = 0; trial < 200; trial += 1) {
      const block = new Int16Array(64);
      for (let k = 0; k < 64; k += 1)
        block[k] = k === 0 ? (next() % 300) - 150 : next() % 4 === 0 ? (next() % 41) - 20 : 0;
      const out = new Uint8Array(64);
      inverse(valuesOf(block, FLAT_ONE), 0, out);
      const exact = exactInverse(block, FLAT_ONE);
      for (let i = 0; i < 64; i += 1) worst = Math.max(worst, Math.abs(out[i]! - exact[i]!));
    }
    expect(worst).toBeLessThanOrEqual(1);
  });

  it("gives jidctint.c's samples whatever the size of the coefficients (32-bit lines and exact sums alike)", () => {
    let state = 2024;
    const next = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0);
    // Small blocks stay within the 32-bit lines; a large DC leaves them, often after the columns only; large blocks
    // never enter them.
    const kinds = [
      { amplitude: 60, step: 4, dc: 100 },
      { amplitude: 60, step: 4, dc: 3000 },
      { amplitude: 2000, step: 16, dc: 2000 },
      { amplitude: 6000, step: 16, dc: 6000 },
      { amplitude: 32_767, step: 255, dc: 32_767 },
    ];
    const differing: string[] = [];
    for (const [kind, { amplitude, step, dc }] of kinds.entries()) {
      for (let trial = 0; trial < 150; trial += 1) {
        const block = new Int16Array(64);
        const quantization = new Int32Array(64);
        const density = 1 + (trial % 4);
        for (let k = 0; k < 64; k += 1) {
          quantization[k] = 1 + (next() % step);
          const size = k === 0 ? dc : amplitude;
          block[k] = k === 0 || next() % density === 0 ? (next() % (2 * size + 1)) - size : 0;
        }
        const out = new Uint8Array(64);
        inverse(valuesOf(block, quantization), 0, out);
        // The same block with the shape a scan tells: its marks, and whether a value leaves the 32-bit lines.
        const told = new Uint8Array(64);
        inverse(valuesOf(block, quantization), 0, told, 0, 8, toldShape(block, quantization));
        const reference = referenceInverse(block, quantization).join();
        if ([...out].join() !== reference || [...told].join() !== reference) differing.push(`${kind}/${trial}`);
      }
    }
    expect(differing).toEqual([]);
  });

  it("reads no row its shape does not mark: the shape of a first value alone gives a flat block", () => {
    const block = new Int16Array(64);
    block[0] = 8;
    block[9] = 50;
    const out = new Uint8Array(64);
    inverse(valuesOf(block, FLAT_ONE), 0, out, 0, 8, 0);
    // With row 1 marked the coefficient at 9 would show: the block would not be flat.
    expect([...out]).toEqual(Array.from({ length: 64 }, () => 129));
  });

  it("writes its samples a given step apart, leaving the samples between them alone", () => {
    let state = 31;
    const next = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0) >>> 8;
    const differing: number[] = [];
    // Blocks of every sparsity: one value, a first row, a first column, a few values, all of them.
    for (let trial = 0; trial < 60; trial += 1) {
      const block = new Int16Array(64);
      const shape = trial % 5;
      for (let k = 0; k < 64; k += 1) {
        const inShape = [k === 0, k < 8, k % 8 === 0, next() % 8 === 0, true][shape]!;
        block[k] = inShape ? (next() % 121) - 60 : 0;
      }
      const together = new Uint8Array(64);
      inverse(valuesOf(block, FLAT_ONE), 0, together);
      // Three samples per pixel, the transform writing the second: rows of 8 pixels and one more.
      const apart = new Uint8Array(3 * 9 * 8).fill(7);
      inverse(valuesOf(block, FLAT_ONE), 0, apart, 1, 27, blockShape(block, 0, 63), 3);
      const expected = new Uint8Array(3 * 9 * 8).fill(7);
      for (let i = 0; i < 64; i += 1) expected[1 + (i >> 3) * 27 + (i & 7) * 3] = together[i]!;
      if (apart.join() !== expected.join()) differing.push(trial);
    }
    expect(differing).toEqual([]);
  });

  it("gives the same samples with the shape of the block as with none known, a zero step or not", () => {
    let state = 77;
    const next = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0) >>> 8;
    const differing: number[] = [];
    for (let trial = 0; trial < 640; trial += 1) {
      // Coefficients up to zigzag index `last` (every bound in turn), the last one never zero.
      const last = trial % 64;
      const block = new Int16Array(64);
      const quantization = new Int32Array(64);
      // One trial in four holds zero steps: a row or a column marked may then give no value.
      for (let k = 0; k < 64; k += 1) quantization[k] = trial % 4 === 3 && next() % 3 === 0 ? 0 : 1 + (next() % 16);
      for (let k = 0; k <= last; k += 1) block[ZIGZAG_TO_NATURAL[k]!] = next() % 3 === 0 ? (next() % 201) - 100 : 0;
      block[ZIGZAG_TO_NATURAL[last]!] = 1 + (next() % 50);
      const shaped = new Uint8Array(64);
      const whole = new Uint8Array(64);
      inverse(valuesOf(block, quantization), 0, shaped, 0, 8, blockShape(block, 0, last));
      inverse(valuesOf(block, quantization), 0, whole);
      if (shaped.join() !== whole.join() || whole.join() !== referenceInverse(block, quantization).join())
        differing.push(trial);
    }
    expect(differing).toEqual([]);
  });
});

const FIX = [2446n, 3196n, 4433n, 6270n, 7373n, 9633n, 12_299n, 15_137n, 16_069n, 16_819n, 20_995n, 25_172n] as const;

/** One line of `jpeg_idct_islow` on unbounded integers: the eight sums before descaling. */
function referenceLine(x: readonly bigint[]): bigint[] {
  const at = (i: number): bigint => x[i]!;
  const z1e = (at(2) + at(6)) * FIX[2];
  const tmp2e = z1e - at(6) * FIX[7];
  const tmp3e = z1e + at(2) * FIX[3];
  const tmp0e = (at(0) + at(4)) << 13n;
  const tmp1e = (at(0) - at(4)) << 13n;
  const even = [tmp0e + tmp3e, tmp1e + tmp2e, tmp1e - tmp2e, tmp0e - tmp3e];
  const z5 = (at(7) + at(3) + at(5) + at(1)) * FIX[5];
  const z1 = (at(7) + at(1)) * -FIX[4];
  const z2 = (at(5) + at(3)) * -FIX[10];
  const z3 = (at(7) + at(3)) * -FIX[8] + z5;
  const z4 = (at(5) + at(1)) * -FIX[1] + z5;
  const odd = [at(1) * FIX[6] + z1 + z4, at(3) * FIX[11] + z2 + z3, at(5) * FIX[9] + z2 + z4, at(7) * FIX[0] + z1 + z3];
  return [...even.map((value, i) => value + odd[i]!), ...even.map((value, i) => value - odd[i]!).reverse()];
}

/** `jpeg_idct_islow` of jidctint.c on unbounded integers, its workspace held in 32 bits, without the shortcuts of the
 *  zero lines (they give what the full line gives). */
function referenceInverse(coefficients: Int16Array, quantization: Int32Array): number[] {
  const descale = (value: bigint, bits: bigint): bigint => (value + (1n << (bits - 1n))) >> bits;
  const workspace = new Array<bigint>(64).fill(0n);
  for (let column = 0; column < 8; column += 1) {
    const inputs = Array.from({ length: 8 }, (_, row) =>
      BigInt(coefficients[row * 8 + column]! * quantization[row * 8 + column]!),
    );
    for (const [row, sum] of referenceLine(inputs).entries())
      workspace[row * 8 + column] = BigInt.asIntN(32, descale(sum, 11n));
  }
  const out: number[] = [];
  for (let row = 0; row < 8; row += 1) {
    for (const sum of referenceLine(workspace.slice(row * 8, row * 8 + 8))) {
      const t = Number(descale(sum, 18n) & 1023n);
      // libjpeg's range limit (`prepare_range_limit_table`): the sample less 128, taken on ten bits.
      if (t < 128) out.push(128 + t);
      else if (t < 512) out.push(255);
      else if (t < 896) out.push(0);
      else out.push(t - 896);
    }
  }
  return out;
}
