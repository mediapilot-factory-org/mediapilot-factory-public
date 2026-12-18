import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const minioSourceCommit = "0d7408fc9969caf07de6a8c3a84f9fbb10a6739e";

/** Build-info is combined with the reviewed OCI publisher or our verified Git checkout. */
export function verifyMinioBuildInfo(info) {
  assert.match(info.split("\n")[0], /: go1\.24\.9$/);
  const records = info.split("\n").slice(1).filter(Boolean).map((line) => line.trim().split(/\s+/));
  const paths = records.filter(([kind]) => kind === "path");
  const modules = records.filter(([kind]) => kind === "mod");
  assert.deepEqual(paths, [["path", "github.com/minio/minio"]]);
  assert.equal(modules.length, 1);
  assert.equal(modules[0][1], "github.com/minio/minio");
  const settings = new Map();
  for (const [kind, value] of records) {
    if (kind !== "build" || !value.includes("=")) continue;
    const split = value.indexOf("=");
    const key = value.slice(0, split);
    assert.ok(!settings.has(key), "duplicate build setting: " + key);
    settings.set(key, value.slice(split + 1));
  }
  for (const [key, expected] of Object.entries({
    CGO_ENABLED: "0", GOARCH: "amd64", GOOS: "linux", vcs: "git",
    "vcs.revision": minioSourceCommit, "vcs.modified": "false",
  })) assert.equal(settings.get(key), expected, "unproven build setting: " + key);
  return { revision: settings.get("vcs.revision"), goVersion: "go1.24.9", os: "linux", architecture: "amd64" };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(verifyMinioBuildInfo(readFileSync(process.argv[2], "utf8"))));
}
