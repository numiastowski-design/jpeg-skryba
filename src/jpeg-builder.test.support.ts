/** A tiny baseline JPEG writer for the tests of `codecs/jpeg/`: it takes the QUANTIZED DCT coefficients of every block
 *  (no forward DCT, no colour conversion) and writes the markers and the Huffman-coded scans around them (T.81 Annex B
 *  and F.1.2). What it lets a test choose: the frame size, the components and their sampling factors, the scans
 *  (interleaved or one component each), a restart interval, an Adobe APP14 marker, the precision and the frame marker.
 *  Its Huffman tables are fixed-length codes, not the Annex K ones: 12 DC symbols on 4 bits, 162 AC symbols on 8 bits
 *  (both leave the all-ones codes unused, as T.81 C requires). The block grid of a one-component scan follows
 *  jpeg-js's own count (`ceil(ceil(X / 8) * H / Hmax)` blocks per line); a test that wants it to agree with
 *  T.81 A.2.2 picks sizes where both counts are equal. */

export interface BuiltComponent {
  readonly id: number;
  readonly h: number;
  readonly v: number;
  readonly tq: number;
}

export interface BuiltJpeg {
  readonly width: number;
  readonly height: number;
  readonly components: readonly BuiltComponent[];
  /** Quantization tables by id, 64 values in zigzag order, written with 8-bit precision. */
  readonly quantTables: ReadonlyMap<number, readonly number[]>;
  /** The scans, each as the list of its component ids. Default: one scan holding every component. */
  readonly scans?: readonly (readonly number[])[];
  readonly restartInterval?: number;
  /** When set, an Adobe APP14 marker with this transform code is written. */
  readonly adobeTransform?: number;
  readonly precision?: number;
  /** The second byte of the frame marker (default 0xc0, baseline). */
  readonly frameMarker?: number;
  /** A progressive frame (SOF2) by spectral selection only: a DC scan of every component, then one AC scan (indexes
   *  1..63) per component, no successive approximation, no end-of-band run longer than one block. */
  readonly progressive?: boolean;
  /** The quantized coefficient at zigzag index `k` of a block. */
  readonly coefficient: (component: number, blockRow: number, blockCol: number, k: number) => number;
}

const DC_SYMBOLS = 12;
const AC_SYMBOLS: readonly number[] = [
  0x00,
  0xf0,
  ...Array.from({ length: 16 }, (_, run) => Array.from({ length: 10 }, (_, size) => (run << 4) | (size + 1))).flat(),
];

/** Writes bits MSB first, a zero byte stuffed after each 0xff (T.81 F.1.2.3), padded with ones at the end. */
export class BitWriter {
  readonly bytes: number[] = [];
  private current = 0;
  private count = 0;

  write(value: number, length: number): void {
    for (let bit = length - 1; bit >= 0; bit -= 1) {
      this.current = (this.current << 1) | ((value >> bit) & 1);
      this.count += 1;
      if (this.count === 8) this.flushByte();
    }
  }

  align(): void {
    while (this.count !== 0) this.write(1, 1);
  }

  private flushByte(): void {
    this.bytes.push(this.current);
    if (this.current === 0xff) this.bytes.push(0);
    this.current = 0;
    this.count = 0;
  }
}

/** The magnitude category of a value (T.81 F.1.2.1): the number of bits of its absolute value. */
function category(value: number): number {
  let magnitude = Math.abs(value);
  let bits = 0;
  while (magnitude > 0) {
    bits += 1;
    magnitude >>= 1;
  }
  return bits;
}

/** The additional bits of a value of category `size`: the value itself, or for a negative one its ones' complement. */
function additionalBits(value: number, size: number): number {
  return value >= 0 ? value : value + (1 << size) - 1;
}

type ScanPart = "all" | "dc" | "ac";

function encodeBlock(writer: BitWriter, zigzag: readonly number[], predictor: { value: number }, part: ScanPart): void {
  if (part !== "ac") encodeDc(writer, zigzag, predictor);
  if (part !== "dc") encodeAc(writer, zigzag);
}

function encodeDc(writer: BitWriter, zigzag: readonly number[], predictor: { value: number }): void {
  const diff = zigzag[0]! - predictor.value;
  predictor.value = zigzag[0]!;
  const dcSize = category(diff);
  writer.write(dcSize, 4);
  writer.write(additionalBits(diff, dcSize), dcSize);
}

function encodeAc(writer: BitWriter, zigzag: readonly number[]): void {
  let run = 0;
  for (let k = 1; k < 64; k += 1) {
    const value = zigzag[k]!;
    if (value === 0) {
      run += 1;
      continue;
    }
    while (run > 15) {
      writer.write(AC_SYMBOLS.indexOf(0xf0), 8);
      run -= 16;
    }
    const size = category(value);
    writer.write(AC_SYMBOLS.indexOf((run << 4) | size), 8);
    writer.write(additionalBits(value, size), size);
    run = 0;
  }
  if (run > 0) writer.write(AC_SYMBOLS.indexOf(0x00), 8);
}

const segment = (marker: number, payload: readonly number[]): number[] => [
  0xff,
  marker,
  (payload.length + 2) >> 8,
  (payload.length + 2) & 0xff,
  ...payload,
];

/** The builder's two Huffman tables: code-length counts (16) and symbol values, as a DHT segment carries them. */
export const BUILDER_TABLES = {
  dcCounts: Array.from({ length: 16 }, (_, length) => (length === 3 ? DC_SYMBOLS : 0)),
  dcValues: Array.from({ length: DC_SYMBOLS }, (_, value) => value),
  acCounts: Array.from({ length: 16 }, (_, length) => (length === 7 ? AC_SYMBOLS.length : 0)),
  acValues: AC_SYMBOLS,
};

function huffmanSegment(): number[] {
  const { dcCounts, dcValues, acCounts, acValues } = BUILDER_TABLES;
  return segment(0xc4, [0x00, ...dcCounts, ...dcValues, 0x10, ...acCounts, ...acValues]);
}

/** The offset of the first byte of coded data of scan number `scan` (0-based) of a built JPEG. */
export function scanDataOffset(bytes: Uint8Array, scan: number): number {
  let seen = 0;
  for (let offset = 2; offset + 3 < bytes.length; offset += 1) {
    if (bytes[offset] !== 0xff || bytes[offset + 1] !== 0xda) continue;
    if (seen === scan) return offset + 2 + ((bytes[offset + 2]! << 8) | bytes[offset + 3]!);
    seen += 1;
  }
  throw new Error(`scan ${scan} not found`);
}

interface Geometry {
  readonly maxH: number;
  readonly maxV: number;
  readonly mcusPerLine: number;
  readonly mcusPerColumn: number;
}

function geometryOf(spec: BuiltJpeg): Geometry {
  const maxH = Math.max(...spec.components.map((component) => component.h));
  const maxV = Math.max(...spec.components.map((component) => component.v));
  return {
    maxH,
    maxV,
    mcusPerLine: Math.ceil(spec.width / 8 / maxH),
    mcusPerColumn: Math.ceil(spec.height / 8 / maxV),
  };
}

function zigzagOf(spec: BuiltJpeg, component: number, blockRow: number, blockCol: number): number[] {
  return Array.from({ length: 64 }, (_, k) => spec.coefficient(component, blockRow, blockCol, k));
}

/** The units of a scan, in order: each unit is the list of blocks (component index, row, column) it codes. */
function scanUnits(spec: BuiltJpeg, geometry: Geometry, members: readonly number[]): [number, number, number][][] {
  const units: [number, number, number][][] = [];
  if (members.length === 1) {
    const index = members[0]!;
    const component = spec.components[index]!;
    const perLine = Math.ceil((Math.ceil(spec.width / 8) * component.h) / geometry.maxH);
    const perColumn = Math.ceil((Math.ceil(spec.height / 8) * component.v) / geometry.maxV);
    for (let row = 0; row < perColumn; row += 1)
      for (let col = 0; col < perLine; col += 1) units.push([[index, row, col]]);
    return units;
  }
  for (let mcuRow = 0; mcuRow < geometry.mcusPerColumn; mcuRow += 1) {
    for (let mcuCol = 0; mcuCol < geometry.mcusPerLine; mcuCol += 1) {
      const unit: [number, number, number][] = [];
      for (const index of members) {
        const { h, v } = spec.components[index]!;
        for (let j = 0; j < v; j += 1)
          for (let k = 0; k < h; k += 1) unit.push([index, mcuRow * v + j, mcuCol * h + k]);
      }
      units.push(unit);
    }
  }
  return units;
}

function scanData(spec: BuiltJpeg, geometry: Geometry, members: readonly number[], part: ScanPart): number[] {
  const writer = new BitWriter();
  const predictors = spec.components.map(() => ({ value: 0 }));
  const units = scanUnits(spec, geometry, members);
  const interval = spec.restartInterval ?? 0;
  units.forEach((unit, index) => {
    if (interval > 0 && index > 0 && index % interval === 0) {
      writer.align();
      writer.bytes.push(0xff, 0xd0 + ((((index / interval) | 0) - 1) % 8));
      for (const predictor of predictors) predictor.value = 0;
    }
    for (const [component, row, col] of unit)
      encodeBlock(writer, zigzagOf(spec, component, row, col), predictors[component]!, part);
  });
  writer.align();
  return writer.bytes;
}

/** The scans of `spec`: its own list, or for a progressive one the DC scan then one AC scan per component. */
function scansOf(spec: BuiltJpeg): [readonly number[], ScanPart][] {
  const ids = spec.components.map((component) => component.id);
  if (spec.progressive) return [[ids, "dc"], ...ids.map((id): [number[], ScanPart] => [[id], "ac"])];
  return (spec.scans ?? [ids]).map((scan) => [scan, "all"]);
}

/** The bytes of the JPEG `spec` describes. */
export function buildJpeg(spec: BuiltJpeg): Uint8Array {
  const geometry = geometryOf(spec);
  const bytes: number[] = [0xff, 0xd8];
  if (spec.adobeTransform !== undefined)
    bytes.push(...segment(0xee, [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, spec.adobeTransform]));
  for (const [id, table] of spec.quantTables) bytes.push(...segment(0xdb, [id, ...table]));
  const frame = [spec.precision ?? 8, spec.height >> 8, spec.height & 0xff, spec.width >> 8, spec.width & 0xff];
  frame.push(spec.components.length);
  for (const component of spec.components) frame.push(component.id, (component.h << 4) | component.v, component.tq);
  bytes.push(...segment(spec.frameMarker ?? (spec.progressive ? 0xc2 : 0xc0), frame), ...huffmanSegment());
  if (spec.restartInterval !== undefined)
    bytes.push(...segment(0xdd, [spec.restartInterval >> 8, spec.restartInterval & 0xff]));
  for (const [scan, part] of scansOf(spec)) {
    const members = scan.map((id) => spec.components.findIndex((component) => component.id === id));
    const [start, end] = part === "all" ? [0, 63] : part === "dc" ? [0, 0] : [1, 63];
    const header = [members.length, ...members.flatMap((index) => [spec.components[index]!.id, 0x00]), start, end, 0];
    bytes.push(...segment(0xda, header), ...scanData(spec, geometry, members, part));
  }
  bytes.push(0xff, 0xd9);
  return new Uint8Array(bytes);
}

/** A deterministic coefficient source: a linear congruential sequence keyed by block and index, with DC values in
 *  [-200, 200] and a few small AC values, zero elsewhere (most AC coefficients of a real picture are zero). */
export function seededCoefficients(seed: number): BuiltJpeg["coefficient"] {
  return (component, blockRow, blockCol, k) => {
    let state =
      (seed * 7919 + component * 104_729 + blockRow * 1_299_709 + blockCol * 15_485_863 + k * 32_452_843) >>> 0;
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) >>> 0) ^ (state >>> 13);
    state = Math.imul(state, 3_266_489_917) >>> 0;
    if (k === 0) return (state % 401) - 200;
    if (k > 20 || state % 3 !== 0) return 0;
    return ((state >>> 8) % 61) - 30;
  };
}

/** A flat quantization table (every step equal to `step`). */
export const flatQuantTable = (step: number): number[] => Array.from({ length: 64 }, () => step);

/** A quantization table with growing steps, as real tables have (small for low frequencies). */
export const rampQuantTable = (): number[] => Array.from({ length: 64 }, (_, k) => 2 + ((k * 3) >> 1));
