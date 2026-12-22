import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadAcademyDispatchModule } from "../src/recovery/academy-codex-dispatch-module.js";

test("the normal Scheduler can load only an absolute trusted Academy runtime module", async () => {
  const dir = await mkdtemp(join(tmpdir(), "academy-dispatch-module-"));
  try {
    const path = join(dir, "controller.mjs");
    await writeFile(path, "export const createAcademyDispatchIteration = async () => async () => {};\n", {mode:0o600});
    assert.equal(typeof (await loadAcademyDispatchModule(path)).createAcademyDispatchIteration, "function");
    await assert.rejects(loadAcademyDispatchModule("./controller.mjs"), /ABSOLUTE_PATH_REQUIRED/u);
    await chmod(path, 0o622);
    await assert.rejects(loadAcademyDispatchModule(path), /MODULE_NOT_TRUSTED/u);
    const invalid = join(dir, "invalid.mjs");
    await writeFile(invalid,"export const irrelevant=1;\n",{mode:0o600});
    await assert.rejects(loadAcademyDispatchModule(invalid), /MODULE_INVALID/u);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
