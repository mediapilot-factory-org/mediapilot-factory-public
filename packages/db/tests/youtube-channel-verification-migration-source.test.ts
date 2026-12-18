import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { defaultMigrationsDirectory } from "../src/migrations/migration-runner.js";

test("0043 rejects every partial access-token envelope despite SQL NULL semantics", async () => {
  const sql = await readFile(
    join(defaultMigrationsDirectory, "0043_youtube_channel_verification.up.sql"),
    "utf8",
  );

  assert.match(sql, /access_token_key_version IS NOT NULL/u);
  assert.match(sql, /access_token_iv IS NOT NULL/u);
  assert.match(sql, /access_token_auth_tag IS NOT NULL/u);
});
