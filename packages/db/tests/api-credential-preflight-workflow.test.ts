import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("credential validation builds database dependencies in topological order", async () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const workflow = JSON.parse(await readFile(resolve(root, "package.json"), "utf8")).scripts.verify as string;
  const domain = workflow.indexOf("pnpm run verify:domain");
  const application = workflow.indexOf("pnpm run verify:application");
  const database = workflow.indexOf("pnpm run verify:db");

  assert.ok(domain >= 0, "domain build must be present");
  assert.ok(application > domain, "application must build after domain");
  assert.ok(database > application, "database must build after application");
});
