/** The constant enumerations of the hot paths (`Islow` and `IntLines` of the inverse DCT, `Lookup` of the Huffman
 *  tables, `Refine` of the progressive refinement, `ShapeBit` of the block shapes, `Ycc` of the colour conversion, `Fdct` of the forward DCT, `Reduced` of the reduced inverse DCTs) reach the bundle as literal numbers, never as objects read at each use: read as
 *  properties, a line of the transform took 21 ns where it takes 14 (`inverse-dct-islow.ts`). The entry is bundled
 *  here with the build's own options (`scripts/build-core.ts`), so a change of bundler, of its options or of the
 *  enumerations' kind shows here, before a release. */
import { build, type BuildOptions } from "esbuild";
import { describe, expect, it } from "vitest";

import { BUILD_OPTIONS } from "../scripts/build-core";

const ENUMS = ["Islow", "IntLines", "Lookup", "Refine", "ShapeBit", "Ycc", "Fdct", "Reduced"];

const bundle = async (options: BuildOptions): Promise<string> => {
  const result = await build({ ...BUILD_OPTIONS, ...options, write: false, minify: false });
  return result.outputFiles?.[0]?.text ?? "";
};

/** The enumerations among `names` the bundled code still names: an object, or a property read of one. */
const namedEnums = (code: string, names: readonly string[]): string[] =>
  names.filter((name) => new RegExp(`\\b${name}\\b`, "u").test(code));

describe("the constant enumerations in the bundle", () => {
  it("are inlined as literals: no enumeration is named, and the transform's constants are numbers", async () => {
    const code = await bundle({ entryPoints: ["src/index.ts"], absWorkingDir: process.cwd() });
    expect(namedEnums(code, ENUMS)).toEqual([]);
    // FIX_0_298631336, FIX_3_072711026: two constants of the inverse DCT, written as numbers in the hot transform.
    expect(code).toMatch(/\b2446\b/u);
    expect(code).toMatch(/\b25172\b/u);
  });

  it("would see constants kept as an object read at each use (the check is not blind)", async () => {
    const code = await bundle({
      stdin: { contents: "const Islow = { A: 2446 }; export const f = (x: number) => x * Islow.A;", loader: "ts" },
    });
    expect(namedEnums(code, ENUMS)).toEqual(["Islow"]);
  });
});
