/** Our decoder against libjpeg-turbo on the JPEG files of `fixtures/`: for each, the components at the native size,
 *  at a half, a quarter and an eighth of it, and enlarged, are libjpeg-turbo's, byte for byte
 *  (`libjpeg-reference.test.support.ts` says how the reference was made). None is refused: every file here is one our
 *  decoder takes. */
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { decodeJpeg } from "./decode";
import {
  comparableComponents,
  FILE_REFERENCE,
  repositoryPath,
  sha256,
  sizeKey,
} from "./libjpeg-reference.test.support";

const LIMITS = { maxResolutionInMP: 25, maxMemoryUsageInMB: 256 };

/** The JPEG files of `fixtures/`, keyed by their path from the repository root. */
const fixtureJpegs = (): [string, Uint8Array][] =>
  readdirSync(repositoryPath("fixtures"))
    .filter((name) => /\.jpe?g$/iu.test(name))
    .map((name) => `fixtures/${name}`)
    .map((path) => [path, new Uint8Array(readFileSync(repositoryPath(path)))]);

/** The size a reference key names, `undefined` for the native one. */
const sizeOf = (key: string): { width: number; height: number } | undefined => {
  if (key === "native") return undefined;
  const [width, height] = key.split("x").map(Number);
  return { width: width!, height: height! };
};

/** Each size the reference holds for `name` whose components differ from libjpeg-turbo's (or are refused). */
function differences(name: string, jpeg: Uint8Array): string[] {
  const found: string[] = [];
  for (const [key, expected] of Object.entries(FILE_REFERENCE[name] ?? {})) {
    const size = sizeOf(key);
    let actual: string;
    try {
      const raw = decodeJpeg(jpeg, { ...LIMITS, ...size });
      actual = size === undefined || sizeKey(raw) === key ? sha256(comparableComponents(raw)) : `size ${sizeKey(raw)}`;
    } catch (error) {
      actual = `refused: ${(error as Error).message}`;
    }
    if (actual !== expected.components) found.push(`${name} at ${key}: ${actual}`);
  }
  return found;
}

describe("our decoder on the JPEG files of the repository", () => {
  const jpegs = fixtureJpegs();

  it("has a libjpeg-turbo reference for each file, at its native size and at the three reduced ones at least, and a file for each reference", () => {
    expect(jpegs.length).toBeGreaterThanOrEqual(1);
    expect(jpegs.filter(([name]) => Object.keys(FILE_REFERENCE[name] ?? {}).length < 4)).toEqual([]);
    expect(Object.keys(FILE_REFERENCE).sort()).toEqual(jpegs.map(([name]) => name).sort());
  });

  it("gives libjpeg-turbo's components on each, at every size of the reference", () => {
    expect(jpegs.flatMap(([name, jpeg]) => differences(name, jpeg))).toEqual([]);
  });
});
