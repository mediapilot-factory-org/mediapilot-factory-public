import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  parseCoolifyCsv,
  parseR2Csv,
  simulateRetention,
} from "../ops/g03/retention/retention-dry-run.mjs";

const day = 86_400_000;
const asOf = "2026-10-21T23:59:59.000Z";

function nameFor(date, index, suffix = ".dmp") {
  const epoch = Math.floor(date.getTime() / 1000);
  return `pg-dump-mediapilot_factory-${epoch}-exec${String(index).padStart(4, "0")}${suffix}`;
}

function snapshot() {
  const last = Date.parse("2026-10-21T03:00:00.000Z");
  const local = ["execution_id,database,schedule_uuid,filename,created_at,status,s3_uploaded,size_bytes"];
  const r2 = ["object_key,last_modified,size_bytes,etag"];
  for (let index = 0; index < 101; index += 1) {
    const date = new Date(last - (100 - index) * day);
    const isoDay = date.toISOString().slice(0, 10);
    const s3Failed = isoDay === "2026-10-03";
    const file = nameFor(date, index);
    const inR2Window = date >= new Date("2026-09-01T03:00:00.000Z") && !s3Failed;
    const staleFalse = isoDay === "2026-09-15";
    local.push([
      `execution-${String(index).padStart(3, "0")}`,
      "mediapilot_factory",
      "schedule-g03",
      file,
      date.toISOString(),
      "success",
      inR2Window && !staleFalse ? "true" : "false",
      String(900_000 + index),
    ].join(","));
    if (inR2Window) {
      r2.push([
        `temporary/mediapilot-backups/databases/mediapilot_factory/${file}`,
        new Date(date.getTime() + 60_000).toISOString(),
        String(900_000 + index),
        `etag-${String(index).padStart(3, "0")}`,
      ].join(","));
    }
  }
  return { local: local.join("\n"), r2: r2.join("\n") };
}

function report(overrides = {}) {
  const fixture = snapshot();
  return simulateRetention({
    localEntries: parseCoolifyCsv(overrides.local ?? fixture.local),
    r2Entries: parseR2Csv(overrides.r2 ?? fixture.r2),
    asOf,
    expectedDatabase: "mediapilot_factory",
    expectedScheduleUuid: "schedule-g03",
  });
}

test("simulates the exact 101-local 50-R2 snapshot and keeps seven newest per destination", () => {
  const value = report();
  assert.equal(value.schemaVersion, "g03-backup-retention-dry-run.v1");
  assert.deepEqual(value.policy, {
    local: { count: 7, days: 0, volumeGb: 0 },
    r2: { count: 7, days: 0, volumeGb: 0, lifecycleRule: false },
  });
  assert.deepEqual(value.input, { localCount: 101, r2Count: 50 });
  assert.equal(value.dryRun, true);
  assert.equal(value.actionAuthorized, false);
  assert.equal(value.blocked, false);
  assert.equal(value.local.keep.length, 7);
  assert.equal(value.local.candidates.length, 94);
  assert.equal(value.r2.keep.length, 7);
  assert.equal(value.r2.candidates.length, 43);
  assert.deepEqual(value.local.keep, value.r2.keep);
  assert.equal(value.local.keep[0], nameFor(new Date("2026-10-21T03:00:00.000Z"), 100));
  assert.equal(value.diagnostics.some((item) => item.code === "COOLIFY_S3_STATUS_FALSE_NEGATIVE" && item.date === "2026-09-15"), true);
});

test("preserves the successful 03/10 local archive and diagnoses its failed S3 upload", () => {
  const fixture = snapshot();
  const local = parseCoolifyCsv(fixture.local);
  const octoberThird = local.find((entry) => entry.createdAt.startsWith("2026-10-03T"));
  const value = report();

  assert.ok(octoberThird);
  assert.equal(octoberThird.status, "success");
  assert.match(octoberThird.filename, /^pg-dump-mediapilot_factory-/u);
  assert.equal(octoberThird.sizeBytes > 0, true);
  assert.equal(octoberThird.s3Uploaded, false);
  assert.equal(parseR2Csv(fixture.r2).some((entry) => entry.objectKey.endsWith(octoberThird.filename)), false);
  assert.equal(value.local.candidates.includes(octoberThird.filename), true);
  assert.equal(
    value.diagnostics.some((item) => item.code === "S3_UPLOAD_FAILED_LOCAL_ARCHIVE_PRESERVED" && item.date === "2026-10-03" && item.name === octoberThird.filename),
    true,
  );
  assert.equal(value.diagnostics.some((item) => item.code.startsWith("FAILED_EXECUTION") && item.date === "2026-10-03"), false);
});

test("count seven is stable across order and same-day tie inputs", () => {
  const fixture = snapshot();
  const lines = fixture.local.split("\n");
  const header = lines.shift();
  const reversed = [header, ...lines.reverse()].join("\n");
  assert.deepEqual(report({ local: reversed }).local.keep, report().local.keep);
});

test("blocks duplicate malformed contradictory and unexpected inventory entries", () => {
  const fixture = snapshot();
  const localLines = fixture.local.split("\n");
  const duplicate = `${fixture.local}\n${localLines.at(-1)}`;
  assert.equal(report({ local: duplicate }).blocked, true);
  assert.equal(report({ local: duplicate }).diagnostics.some((item) => item.code === "DUPLICATE_LOCAL_FILENAME"), true);

  const malformed = fixture.local.replace(/pg-dump-mediapilot_factory-[^,]+\.dmp/u, "foreign.dump");
  assert.equal(report({ local: malformed }).diagnostics.some((item) => item.code === "INVALID_BACKUP_NAME"), true);

  const falsePositive = fixture.r2.split("\n").slice(0, -1).join("\n");
  assert.equal(report({ r2: falsePositive }).diagnostics.some((item) => item.code === "COOLIFY_S3_STATUS_FALSE_POSITIVE"), true);

  const unexpected = `${fixture.r2}\ntemporary/mediapilot-backups/databases/mediapilot_factory/pg-dump-mediapilot_factory-1600000000-orphan0001.dmp,2026-09-01T03:01:00.000Z,999999,etag-orphan`;
  assert.equal(report({ r2: unexpected }).diagnostics.some((item) => item.code === "R2_OBJECT_WITHOUT_LOCAL_EXECUTION"), true);
});

test("rejects invalid CSV shape dates booleans sizes and future observations", () => {
  const fixture = snapshot();
  assert.throws(() => parseCoolifyCsv("bad,headers\na,b"), /headers/u);
  assert.throws(() => parseCoolifyCsv(fixture.local.replace(",true,", ",maybe,")), /boolean/u);
  assert.throws(() => parseR2Csv(fixture.r2.replace(/,9[0-9]{5},/u, ",-1,")), /size/u);
  const future = fixture.r2.replace(/2026-10-21T03:01:00\.000Z/u, "2026-10-22T03:01:00.000Z");
  assert.equal(report({ r2: future }).diagnostics.some((item) => item.code === "FUTURE_R2_OBJECT"), true);
});

test("contains no deletion network or permission-changing capability", async () => {
  const source = await readFile(new URL("../ops/g03/retention/retention-dry-run.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\brm\b|DeleteObject|purge|\bfetch\s*\(|https?:\/\/|chmod/iu);
  assert.doesNotMatch(source, /unlink|rmSync|rmdir|deleteFile/iu);
});

test("the CLI emits the dry-run report without changing either inventory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "g03-retention-"));
  const fixture = snapshot();
  const localPath = join(directory, "local.csv");
  const r2Path = join(directory, "r2.csv");
  await writeFile(localPath, fixture.local, "utf8");
  await writeFile(r2Path, fixture.r2, "utf8");
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const before = [digest(await readFile(localPath)), digest(await readFile(r2Path))];
  const cli = fileURLToPath(new URL("../ops/g03/retention/retention-dry-run.mjs", import.meta.url));

  const run = spawnSync(process.execPath, [cli,
    "--local-csv", localPath,
    "--r2-csv", r2Path,
    "--as-of", asOf,
    "--schedule-uuid", "schedule-g03",
  ], { encoding: "utf8" });

  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).dryRun, true);
  assert.deepEqual([digest(await readFile(localPath)), digest(await readFile(r2Path))], before);
});
