/** This package's JPEG decoder, for Huffman frames, sequential (T.81 baseline SOF0, extended SOF1) and
 *  progressive (SOF2), 8-bit: the raw components of a picture, before colour conversion, rendered as libjpeg renders
 *  them (`picture-output.ts`; byte-identical to libjpeg-turbo on the JPEGs the tests build, `decode.test.ts`, and on
 *  the JPEG files of `fixtures/`, `decode.fixtures.test.ts`), resampled to a requested size.
 *  Decides: the order of the markers (T.81 B.2: SOI, then tables, frame, scans, EOI) and what it refuses by
 *  `JpegNotHandledError`, with no other decoder behind it: a lossless, hierarchical or arithmetic-coded frame, a
 *  precision other than 8, more than four components, a component never scanned (or, sequential, scanned twice), a
 *  table missing where it is needed or (sequential) redefined after its scan, any marker not listed here.
 *  Where T.81 leaves a malformed stream or a limit open, the rules are those of jpeg-js, the decoder this one replaced
 *  (01/12/2026), to which it was byte-identical before taking libjpeg's rendering: a frame or scan header read by its
 *  fields, the last APP14 Adobe marker deciding the transform, fill bytes (0xffff) and 0xff00 between segments
 *  passed, the same limits.
 *  Memory: a baseline scan holds no coefficient of the whole picture; when its first scan holds every component, rows
 *  are written as each MCU row is decoded (`picture-output.ts`). A progressive frame keeps its coefficients until its
 *  last scan (`progressive-picture.ts`), then writes its rows through the same ring of lines.
 *  Asked to be tolerant, it reads a stream as libjpeg reads a damaged one, one rule at a time where the two differ
 *  (`lenient-scan.ts` for the coded data, `readSegmentsLeniently` for the markers, `block-smoothing.ts` for a
 *  progressive picture left incomplete), and returns what it read through with the picture: a sound stream gives the
 *  bytes of the plain reading (held on every layout, `decode-tolerant.test.ts`).
 *  NOT here: the scans (`scan-loop.ts`), the segments (`segments.ts`), the budget (`memory-budget.ts`). */

import { rowConverterOf } from "./colour-rows";
import { decodeScan, type RunMember } from "./scan-loop";
import { sequentialBlocks, type DamageReport } from "./sequential-block";
import { JpegDataError, JpegNotHandledError, type JpegWarning } from "./errors";
import { frameGeometry, type Frame } from "./frame";
import type { HuffmanTable } from "./huffman";
import { decodeScanLeniently, markerFrom } from "./lenient-scan";
import { MemoryBudget } from "./memory-budget";
import { PictureOutput, type UnitMember } from "./picture-output";
import { blockSizeFor } from "./scaled-picture";
import { ProgressivePicture } from "./progressive-picture";
import { WorkBudget } from "./work-budget";
import {
  adobeTransformOf,
  readDataBlock,
  readFrameHeader,
  readHuffmanTables,
  readQuantizationTables,
  readScanHeader,
  SegmentCursor,
  type ScanComponentHeader,
} from "./segments";

export interface JpegDecodeOptions {
  /** For three components without an Adobe marker: whether the data are YCbCr (default true). For four components it
   *  is not used: the Adobe marker is needed there, as jpeg-js needed it. */
  readonly colorTransform?: boolean;
  /** The size asked for; absent or 0: the JPEG's own. A half, a quarter or an eighth of the picture, rounded up, is
   *  decoded at that size (`scaled-picture.ts`); another size is resampled, from the nearest of those above it. */
  readonly width?: number;
  readonly height?: number;
  /** A rectangle of the output, in pixels of the size asked for: it alone is decoded and returned (`width` and
   *  `height` of the result are its own), with the bytes it has in the whole output. Outside the output: refused,
   *  `JpegNotHandledError` reason `output-size`. */
  readonly region?: JpegRegion;
  /** Read the stream as libjpeg reads it, damaged or truncated ones included, in place of refusing those: the
   *  picture comes with a list of `warnings` (empty for a sound stream, whose bytes are the plain reading's), grey
   *  where data are missing. The limits refuse as without it. */
  readonly tolerant?: boolean;
  readonly maxResolutionInMP?: number;
  readonly maxMemoryUsageInMB?: number;
}

/** A rectangle of pixels: its top-left corner and its size. */
export interface JpegRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The raw components of a JPEG, `numComponents` bytes per pixel, before any colour conversion. */
export interface RawComponents {
  readonly width: number;
  readonly height: number;
  readonly numComponents: number;
  /** Four components with a colour transform: the data are YCCK. */
  readonly ycck: boolean;
  /** Three components: true when the data are YCbCr, to convert to RGB. */
  readonly transform: boolean;
  readonly data: Uint8Array;
  /** Present when the tolerant reading was asked for: what it read through, each named once, in the order met;
   *  empty when the stream is sound. */
  readonly warnings?: readonly JpegWarning[];
}

/** How wide a pixel the decode writes: 0 for the raw components, 3 for RGB, 4 for RGBA. */
export type PixelStep = 0 | 3 | 4;

/** Thrown by a decode to RGB or RGBA whose rows were converted before the stream said, by a later Adobe marker, that
 *  its components are something else: the caller decodes again, the components first (`decode-pixels.ts`). */
export class ColourDecidedLate extends Error {}

/** A member of a sequential scan: what the scan decodes into, and what the output writes from. */
type SequentialMember = RunMember & UnitMember & { readonly shape: Int32Array };

const SOI = 0xffd8;
const EOI = 0xffd9;
const DEFAULT_MAX_RESOLUTION_MP = 100;
const DEFAULT_MAX_MEMORY_MB = 512;

/** Whether a marker is an APPn (0xffe0..0xffef) or a comment (0xfffe): a block skipped by its length. */
const isSkippedBlock = (marker: number): boolean => (marker >= 0xffe0 && marker <= 0xffef) || marker === 0xfffe;

/** Whether a marker is a start of frame this decoder does not take: SOF3, SOF5..7, SOF9..11, SOF13..15. */
const isOtherFrame = (marker: number): boolean =>
  marker >= 0xffc3 && marker <= 0xffcf && marker !== 0xffc4 && marker !== 0xffc8 && marker !== 0xffcc;

/** The bytes the segment of marker `code` takes from `offset`, its length field included: the bytes its fields
 *  hold for a frame or scan header, which are read by their fields (`segments.ts`), its declared length otherwise. */
function segmentBytes(data: Uint8Array, offset: number, code: number): number {
  if (code === 0xda) return 6 + 2 * (data[offset + 2] ?? 0);
  if (code === 0xdd || code === 0xdc) return 4;
  if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc)
    return 8 + 3 * (data[offset + 7] ?? 0);
  return ((data[offset] ?? 0) << 8) | (data[offset + 1] ?? 0);
}

class JpegDecode {
  private readonly quantization: (Int32Array | undefined)[] = [];
  private readonly usedQuantization = new Set<number>();
  private readonly dcTables: (HuffmanTable | undefined)[] = [];
  private readonly acTables: (HuffmanTable | undefined)[] = [];
  private readonly scanned = new Set<number>();
  private readonly budget: MemoryBudget;
  private frame: Frame | undefined;
  private output: PictureOutput | undefined;
  private outSize = { width: 0, height: 0 };
  private resetInterval: number | undefined;
  private adobeTransform: number | undefined;
  private progressive: ProgressivePicture | undefined;
  private work: WorkBudget | undefined;
  /** The transform the rows were converted with, once the output is started for RGB or RGBA. */
  private convertedAs: boolean | undefined;
  /** What a tolerant reading read through, each once. */
  private readonly warnings: JpegWarning[] = [];
  private readonly warn = (warning: JpegWarning): void => {
    if (!this.warnings.includes(warning)) this.warnings.push(warning);
  };
  private readonly damage: DamageReport = {
    badCode: () => this.warn("invalid-huffman-code"),
    overrun: () => this.warn("coefficient-overrun"),
  };
  /** Whether the stream is read as libjpeg reads a damaged one (`JpegDecodeOptions.tolerant`). */
  private readonly lenient: boolean;

  constructor(
    private readonly cursor: SegmentCursor,
    private readonly options: JpegDecodeOptions,
    private readonly pixelStep: PixelStep = 0,
  ) {
    this.lenient = options.tolerant === true;
    this.budget = new MemoryBudget((options.maxMemoryUsageInMB ?? DEFAULT_MAX_MEMORY_MB) * 1024 * 1024);
  }

  run(): RawComponents {
    if (this.cursor.uint16() !== SOI) throw new JpegDataError("start-of-image");
    if (this.lenient) this.readSegmentsLeniently();
    else
      for (let marker = this.cursor.uint16(); marker !== EOI; marker = this.cursor.uint16()) this.readSegment(marker);
    return this.result();
  }

  /** The segments as libjpeg finds them in a damaged stream (`read_markers` and `next_marker`, jdmarker.c): bytes
   *  that are no marker are passed over, a restart marker outside a scan too, and the end of the bytes ends the
   *  picture as an end-of-image marker does. */
  private readSegmentsLeniently(): void {
    const cursor = this.cursor;
    for (;;) {
      const marker = markerFrom(cursor.data, cursor.offset);
      if (marker.offset > cursor.offset) this.warn("extraneous-bytes");
      if (marker.ended) this.warn("truncated");
      cursor.offset = marker.after;
      if (marker.ended || marker.code === (EOI & 0xff)) return;
      const parameterless = (marker.code >= 0xd0 && marker.code <= 0xd7) || marker.code === 0x01;
      if (parameterless) continue;
      // A segment the bytes end within is not read: what came before it is the picture. libjpeg has no rule of its
      // own here: its reader is handed an end-of-image marker for the bytes that are missing (`fill_input_buffer`,
      // jdatasrc.c), and reads it as the segment's own.
      if (cursor.offset + segmentBytes(cursor.data, cursor.offset, marker.code) > cursor.data.length) {
        this.warn("truncated");
        return;
      }
      this.readSegment(0xff00 | marker.code);
    }
  }

  private readSegment(marker: number): void {
    const cursor = this.cursor;
    if (isSkippedBlock(marker)) {
      const block = readDataBlock(cursor);
      if (marker === 0xffee) this.adobeTransform = adobeTransformOf(block) ?? this.adobeTransform;
      return;
    }
    switch (marker) {
      case 0xff00:
        return;
      case 0xffdb:
        readQuantizationTables(cursor, (id, table) => this.defineQuantization(id, table));
        return;
      case 0xffc4:
        readHuffmanTables(cursor, (tableClass, id, table, symbols) => {
          this.budget.count(16 + symbols);
          (tableClass === "dc" ? this.dcTables : this.acTables)[id] = table;
        });
        return;
      case 0xffc0:
      case 0xffc1:
      case 0xffc2:
        this.readFrame(marker === 0xffc2);
        return;
      case 0xffdd:
        cursor.uint16();
        this.resetInterval = cursor.uint16();
        return;
      case 0xffdc: // DNL: its line count is not read (jpeg-js ignored it)
        cursor.offset += 4;
        return;
      case 0xffda:
        this.readScan();
        return;
      case 0xffff: // fill byte: keep the next 0xff as the start of a marker
        if (cursor.data[cursor.offset] !== 0xff) cursor.offset -= 1;
        return;
      default:
        throw new JpegNotHandledError(isOtherFrame(marker) ? "frame-type" : "unknown-marker");
    }
  }

  private defineQuantization(id: number, table: Int32Array): void {
    this.budget.count(256);
    // jpeg-js dequantized with the LAST table of an id, after every scan; a sequential scan dequantizes as it decodes.
    const previous = this.quantization[id];
    if (this.usedQuantization.has(id) && previous !== undefined && !table.every((value, i) => value === previous[i]))
      throw new JpegNotHandledError("table-redefined");
    this.quantization[id] = table;
  }

  private readFrame(progressive: boolean): void {
    if (this.frame !== undefined) throw new JpegNotHandledError("multiple-frames");
    const header = readFrameHeader(this.cursor);
    const maxPixels = (this.options.maxResolutionInMP ?? DEFAULT_MAX_RESOLUTION_MP) * 1000 * 1000;
    if (header.width * header.height > maxPixels) throw new JpegDataError("resolution-limit");
    if (header.precision !== 8) throw new JpegNotHandledError("precision");
    const count = header.components.length;
    if (count < 1 || count > 4) throw new JpegNotHandledError("component-count");
    // RGB and RGBA are read from one or three components; refused here, before any scan is decoded.
    if (this.pixelStep !== 0 && count !== 1 && count !== 3) throw new JpegNotHandledError("component-count");
    if (new Set(header.components.map((component) => component.id)).size !== count)
      throw new JpegNotHandledError("duplicate-component");
    if (header.width === 0 || header.height === 0) throw new JpegNotHandledError("output-size");
    const frame = frameGeometry(header);
    for (const component of frame.components)
      this.budget.count(component.blocksPerColumnForMcu * component.blocksPerLineForMcu * 128);
    this.frame = frame;
    this.work = new WorkBudget(frame);
    if (progressive) this.progressive = new ProgressivePicture(frame);
  }

  private readScan(): void {
    const header = readScanHeader(this.cursor);
    const frame = this.frame;
    if (frame === undefined) throw new JpegNotHandledError("scan-before-frame");
    this.work!.charge(header);
    const lenient = this.lenient;
    if (this.progressive !== undefined) {
      const tables = { dc: this.dcTables, ac: this.acTables };
      this.cursor.offset = this.progressive.decodeScan(
        this.cursor.data,
        this.cursor.offset,
        header,
        tables,
        this.resetInterval,
        lenient ? { warn: this.warn, damage: this.damage } : undefined,
      );
      return;
    }
    const members = header.components.map((selector) => this.memberOf(frame, selector));
    const indexes = new Set(members.map((member) => member.index));
    if (members.length === 0 || indexes.size !== members.length || members.some((m) => this.scanned.has(m.index)))
      throw new JpegNotHandledError("scan-layout");
    const output = this.output ?? this.startOutput(frame, members.length === frame.components.length);
    for (const member of members) {
      this.scanned.add(member.index);
      this.usedQuantization.add(member.component.quantizationId);
    }
    const single = members.length === 1;
    // A unit written, its bands start again at zero: the scan writes only the values it decodes.
    const onUnit = (unit: number) => {
      output.writeUnit(members, unit, single);
      for (const member of members) {
        member.band.fill(0);
        member.shape.fill(0);
      }
    };
    const plan = { frame, members, resetInterval: this.resetInterval, onUnit };
    if (lenient) {
      const runs = sequentialBlocks(members.length, this.damage);
      this.cursor.offset = decodeScanLeniently(
        this.cursor.data,
        this.cursor.offset,
        { ...plan, runs },
        this.warn,
      ).offset;
      return;
    }
    const result = decodeScan(this.cursor.data, this.cursor.offset, {
      ...plan,
      runs: sequentialBlocks(members.length),
    });
    // The units the scan did not reach (it ended on another marker) keep zero coefficients, as there.
    const first = members[0]!.component;
    const units = single ? first.blocksPerColumn : frame.mcusPerColumn;
    for (let unit = result.unitsCompleted; unit < units; unit += 1) onUnit(unit);
    this.cursor.offset = result.offset;
  }

  /** For the tolerant reading of a sequential picture: the components no scan carried, written with zero
   *  coefficients, as libjpeg leaves them. */
  private writeMissingComponents(frame: Frame): void {
    for (const [index, component] of frame.components.entries()) {
      if (this.scanned.has(index)) continue;
      const band = new Int32Array(64 * component.blocksPerLineForMcu);
      const member = { component, index, band, shape: new Int32Array(component.blocksPerLineForMcu) };
      for (let unit = 0; unit < component.blocksPerColumn; unit += 1) this.output!.writeUnit([member], unit, true);
    }
  }

  private memberOf(frame: Frame, selector: ScanComponentHeader): SequentialMember {
    const index = frame.components.findIndex((component) => component.id === selector.id);
    const component = frame.components[index];
    if (component === undefined) throw new JpegNotHandledError("scan-layout");
    const dc = this.dcTables[selector.dcTable];
    const ac = this.acTables[selector.acTable];
    const quantization = this.quantization[component.quantizationId];
    if (dc === undefined || ac === undefined || quantization === undefined)
      throw new JpegNotHandledError("missing-table");
    const rows = frame.components.length === 1 ? 1 : component.v;
    const blocks = rows * component.blocksPerLineForMcu;
    const band = new Int32Array(64 * blocks);
    return { component, index, dc, ac, quantization, band, shape: new Int32Array(blocks) };
  }

  /** The output, sized at the first scan; jpeg-js's count of its lines and output enters the budget. */
  private startOutput(frame: Frame, streaming: boolean): PictureOutput {
    const width = this.options.width || frame.width;
    const height = this.options.height || frame.height;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
      throw new JpegNotHandledError("output-size");
    for (const component of frame.components)
      this.budget.count(component.blocksPerLine * 8 * component.blocksPerColumn * 8);
    const count = frame.components.length;
    const whole = { width, height };
    const region = this.regionOf(whole);
    this.outSize = region ?? whole;
    // A smaller size is decoded at the nearest reduced size above it, then resampled if it is not that size.
    const blockSize = blockSizeFor(frame, width, height);
    const pixels = this.outSize.width * this.outSize.height;
    if (this.pixelStep === 0 || (count !== 1 && count !== 3)) {
      this.budget.count(pixels * count);
      this.output = new PictureOutput(frame, streaming, whole, count, undefined, blockSize, region);
      return this.output;
    }
    this.budget.count(pixels * this.pixelStep);
    this.convertedAs = this.transformFlag(count);
    const convert = rowConverterOf(count, this.convertedAs, this.pixelStep);
    this.output = new PictureOutput(frame, streaming, whole, this.pixelStep, convert, blockSize, region);
    return this.output;
  }

  /** The region asked for, when there is one: refused unless it is a rectangle of whole pixels within `whole`. */
  private regionOf(whole: { width: number; height: number }): JpegRegion | undefined {
    const region = this.options.region;
    if (region === undefined) return undefined;
    const { x, y, width, height } = region;
    const integers = [x, y, width, height].every((value) => Number.isSafeInteger(value));
    if (!integers || x < 0 || y < 0 || width < 1 || height < 1 || x + width > whole.width || y + height > whole.height)
      throw new JpegNotHandledError("output-size");
    return { x, y, width, height };
  }

  private result(): RawComponents {
    const frame = this.frame;
    if (frame === undefined) throw new JpegDataError("no-frame");
    const count = frame.components.length;
    if (count === 4 && this.adobeTransform === undefined) throw new JpegNotHandledError("adobe-marker-missing");
    const scanned = this.progressive?.scanned ?? this.scanned;
    if (scanned.size === 0) throw new JpegNotHandledError("no-scan");
    const lenient = this.lenient;
    if (scanned.size !== count) {
      if (!lenient) throw new JpegNotHandledError("scan-layout");
      this.warn("component-missing");
      if (this.progressive === undefined) this.writeMissingComponents(frame);
    }
    if (this.progressive !== undefined)
      this.progressive.writeTo(this.startOutput(frame, true), this.quantization, lenient ? this.warn : undefined);
    const transform = this.transformFlag(count);
    if (this.convertedAs !== undefined && this.convertedAs !== transform) throw new ColourDecidedLate();
    const data = this.output!.finish();
    const decoded = { ...this.outSize, numComponents: count, ycck: count === 4 && transform, transform, data };
    return lenient ? { ...decoded, warnings: this.warnings } : decoded;
  }

  /** The colour transform as jpeg-js decided it: the Adobe marker's code when there is one; otherwise,
   *  for three components the option (default true), for four the option (default false). */
  private transformFlag(count: number): boolean {
    if (count !== 3 && count !== 4) return false;
    if (this.adobeTransform !== undefined) return this.adobeTransform !== 0;
    return this.options.colorTransform ?? count === 3;
  }
}

/** The raw components of a sequential or progressive 8-bit Huffman JPEG. Refused by `JpegNotHandledError` for what this decoder does not
 *  take, by `JpegDataError` for a malformed stream or a limit. */
export function decodeJpeg(data: Uint8Array, options: JpegDecodeOptions = {}): RawComponents {
  return new JpegDecode(new SegmentCursor(data, 0), options).run();
}

/** The same decode, its output `step` bytes per pixel and converted to RGB (3) or RGBA (4) row by row: `data` holds
 *  the pixels, not the components. One or three components only. Throws `ColourDecidedLate` when the conversion it
 *  did is not the one the whole stream asks for. */
export function decodeJpegPixels(data: Uint8Array, options: JpegDecodeOptions, step: 3 | 4): RawComponents {
  return new JpegDecode(new SegmentCursor(data, 0), options, step).run();
}
