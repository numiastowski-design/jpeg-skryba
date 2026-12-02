/** How this package's tests run: one project, every test file under `src/`.
 *  Decides: the deadline of a test. NOT here: the tests. Called by: `npm test`. */

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // 30 s, not vitest's 5 s: a loaded machine doubles the time of the property tests, and a deadline that fires on
    // load tells nothing about the code.
    testTimeout: 30_000,
  },
});
