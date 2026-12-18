import assert from "node:assert/strict";
import { basename, dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("Application discovery executes a nested test file", () => {
  const testDirectory = dirname(fileURLToPath(import.meta.url));

  assert.equal(basename(dirname(testDirectory)), "tests");
});
