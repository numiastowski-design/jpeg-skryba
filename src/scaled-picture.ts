/** The geometry of a picture decoded at a reduced size, as libjpeg lays it out when it scales while decoding
 *  (jdmaster.c, `jpeg_core_output_dimensions` and `jpeg_calc_output_dimensions`): the picture at 1/1, 1/2, 1/4 or 1/8
 *  of its size, rounded up, each component transformed to blocks of 8, 4, 2 or 1 samples a side.
 *  A subsampled component takes a larger block than the picture's when that brings it to the picture's resolution
 *  (libjpeg: "scale up the chroma components via IDCT scaling rather than upsampling"): at half size the chroma of a
 *  4:2:0 picture keeps its 8 x 8 blocks and needs no upsampling at all.
 *  Decides: the block size of each component, its real samples, and which reduced size serves a requested one.
 *  NOT here: the transforms (`inverse-dct-islow.ts`, `inverse-dct-reduced.ts`), the output (`picture-output.ts`). */

import type { Frame, FrameComponent } from "./frame";

/** The samples a side of a block once transformed: 8 at full size. */
export type BlockSize = 1 | 2 | 4 | 8;

export interface ScaledComponent {
  /** The samples a side of this component's blocks. */
  readonly blockSize: BlockSize;
  /** The component's real samples per line and lines at that size (libjpeg's `downsampled_width` and `_height`). */
  readonly width: number;
  readonly height: number;
  /** The component's samples per sample of the picture, across and down: 1 when it needs no upsampling. */
  readonly scaleX: number;
  readonly scaleY: number;
}

export interface ScaledPicture {
  /** The block size of a component at the picture's own resolution. */
  readonly blockSize: BlockSize;
  readonly width: number;
  readonly height: number;
  readonly components: readonly ScaledComponent[];
}

/** The block size of `component` in a picture decoded with blocks of `blockSize`: doubled while that leaves the
 *  component at most at the picture's resolution, across and down. */
function componentBlockSize(frame: Frame, component: FrameComponent, blockSize: BlockSize): BlockSize {
  let size: number = blockSize;
  while (
    size < 8 &&
    (frame.maxH * blockSize) % (component.h * size * 2) === 0 &&
    (frame.maxV * blockSize) % (component.v * size * 2) === 0
  )
    size *= 2;
  return size as BlockSize;
}

/** The picture of `frame` decoded with blocks of `blockSize` samples a side. */
export function scaledPicture(frame: Frame, blockSize: BlockSize): ScaledPicture {
  const components = frame.components.map((component) => {
    const size = componentBlockSize(frame, component, blockSize);
    return {
      blockSize: size,
      width: Math.ceil((frame.width * component.h * size) / (frame.maxH * 8)),
      height: Math.ceil((frame.height * component.v * size) / (frame.maxV * 8)),
      scaleX: (component.h * size) / (frame.maxH * blockSize),
      scaleY: (component.v * size) / (frame.maxV * blockSize),
    };
  });
  return {
    blockSize,
    width: Math.ceil((frame.width * blockSize) / 8),
    height: Math.ceil((frame.height * blockSize) / 8),
    components,
  };
}

/** The smallest block size whose picture is at least `width` by `height`: the reduced size a requested size is
 *  decoded at, before any resampling. 8, the full size, for a request as large as the picture or larger. */
export function blockSizeFor(frame: Frame, width: number, height: number): BlockSize {
  for (const size of [1, 2, 4] as const)
    if (Math.ceil((frame.width * size) / 8) >= width && Math.ceil((frame.height * size) / 8) >= height) return size;
  return 8;
}
