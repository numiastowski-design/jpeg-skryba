/** Damaged copies of the JPEG layouts the tests build (`layouts.test.support.ts`), shared by the tests of the tolerant
 *  reading and by the script that computed their libjpeg-turbo references: streams cut short, bytes changed or zeroed
 *  in the coded data, restart markers removed, renumbered or doubled, a marker dropped in the data, bytes between
 *  segments. Every damage is a plain function of the layout's bytes: the same copies each time. */

import { readFileSync } from "node:fs";

import { buildJpeg, scanDataOffset } from "./jpeg-builder.test.support";
import { LAYOUTS } from "./layouts.test.support";
import { repositoryPath } from "./libjpeg-reference.test.support";

/** A copy of `bytes` with `count` bytes replaced, from `at`, by `inserted`. */
const spliced = (bytes: Uint8Array, at: number, count: number, inserted: readonly number[]): Uint8Array =>
  Uint8Array.from([...bytes.subarray(0, at), ...inserted, ...bytes.subarray(at + count)]);

/** The offsets of the restart markers (0xffd0 to 0xffd7) from `from` on. */
const restartsOf = (bytes: Uint8Array, from: number): number[] => {
  const found: number[] = [];
  for (let at = from; at + 1 < bytes.length; at += 1)
    if (bytes[at] === 0xff && bytes[at + 1]! >= 0xd0 && bytes[at + 1]! <= 0xd7) found.push(at);
  return found;
};

/** The damaged copies of one JPEG, by the name of the damage. */
function damagesOf(bytes: Uint8Array): [string, Uint8Array][] {
  const start = scanDataOffset(bytes, 0);
  const at = (fraction: number): number => start + Math.floor((bytes.length - 2 - start) * fraction);
  const scanHeader = bytes.findIndex((byte, index) => byte === 0xff && bytes[index + 1] === 0xda);
  const cases: [string, Uint8Array][] = [
    ["cut at 30 % of the coded data", bytes.subarray(0, at(0.3))],
    ["cut at 70 % of the coded data", bytes.subarray(0, at(0.7))],
    ["cut before the end-of-image marker", bytes.subarray(0, bytes.length - 2)],
    ["one byte changed at 50 %", spliced(bytes, at(0.5), 1, [bytes[at(0.5)]! ^ 0x55])],
    ["six bytes zeroed at 40 %", spliced(bytes, at(0.4), 6, [0, 0, 0, 0, 0, 0])],
    ["an end-of-image marker at 60 %", spliced(bytes, at(0.6), 0, [0xff, 0xd9])],
    ["three bytes removed at 20 %", spliced(bytes, at(0.2), 3, [])],
    ["four bytes before the first scan header", spliced(bytes, scanHeader, 0, [1, 2, 3, 4])],
  ];
  const restarts = restartsOf(bytes, start);
  const first = restarts[0];
  if (first !== undefined) {
    const number = bytes[first + 1]! - 0xd0;
    const renumbered = (by: number): number[] => [0xff, 0xd0 + ((number + by) & 7)];
    cases.push(
      ["first restart marker removed", spliced(bytes, first, 2, [])],
      ["first restart marker one ahead", spliced(bytes, first, 2, renumbered(1))],
      ["first restart marker two ahead", spliced(bytes, first, 2, renumbered(2))],
      ["first restart marker one behind", spliced(bytes, first, 2, renumbered(-1))],
      ["first restart marker four away", spliced(bytes, first, 2, renumbered(4))],
      ["first restart marker doubled", spliced(bytes, first, 0, [0xff, 0xd0 + number])],
      ["first restart interval emptied", spliced(bytes, start, first - start, [])],
    );
    const second = restarts[1];
    if (second !== undefined)
      cases.push(["second restart interval emptied", spliced(bytes, first + 2, second - first - 2, [])]);
  }
  return cases;
}

/** A progressive JPEG written by libjpeg-turbo, with its usual ten scans: spectral selection and successive
 *  approximation, which the built layouts do not have. Cut after each tenth of its bytes, it stops in every state a
 *  progressive picture goes through. */
export const PROGRESSIVE_FILE = "fixtures/ours-progressive-64x48.jpg";

function cutsOf(bytes: Uint8Array): [string, Uint8Array][] {
  const start = scanDataOffset(bytes, 0);
  return [1, 2, 3, 4, 5, 6, 7, 8, 9].map((tenth): [string, Uint8Array] => [
    `cut at ${tenth}0 % of the scans`,
    bytes.subarray(0, start + Math.floor(((bytes.length - start) * tenth) / 10)),
  ]);
}

/** Every damaged copy, named `layout | damage` (or `file | damage`). */
export const DAMAGED: readonly [string, Uint8Array][] = [
  ...LAYOUTS.flatMap(([name, built]) =>
    damagesOf(buildJpeg(built)).map(([damage, bytes]): [string, Uint8Array] => [`${name} | ${damage}`, bytes]),
  ),
  ...cutsOf(new Uint8Array(readFileSync(repositoryPath(PROGRESSIVE_FILE)))).map(
    ([damage, bytes]): [string, Uint8Array] => [`${PROGRESSIVE_FILE} | ${damage}`, bytes],
  ),
];
