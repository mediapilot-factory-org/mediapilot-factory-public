import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { RenderScratchItemSnapshotV1 } from "@mediapilot/domain";
import { NodeRenderScratchFileStore } from "./src/index.js";

const DEADLINE = "2099-01-01T00:00:00.000Z";
function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function inspect(store: NodeRenderScratchFileStore, snapshot: RenderScratchItemSnapshotV1, deadlineAt = DEADLINE) { return store.inspectExact({ snapshot, deadlineAt }); }
async function fixture(): Promise<{ base: string; root: string; file: string; snapshot: RenderScratchItemSnapshotV1 }> {
  const base = await mkdtemp(path.join(tmpdir(), "mediapilot-s9-008-")); const root = path.join(base, "scratch"); const directory = path.join(root, "workspace-1", "run-1");
  await mkdir(directory, { recursive: true }); const file = path.join(directory, "attempt.tmp"); const contents = "eligible scratch"; await writeFile(file, contents, { encoding: "utf8", flag: "wx" }); const exactMtime = new Date("2026-08-07T11:00:00.000Z"); await utimes(file, exactMtime, exactMtime); const info = await stat(file);
  return { base, root, file, snapshot: { schemaVersion: "render-scratch-item-snapshot.v1", itemId: "item-1", workspaceId: "workspace-1", rootId: "render-scratch-primary", relativePath: "workspace-1/run-1/attempt.tmp", category: "ATTEMPT_OUTPUT_TEMP", sha256: hash(contents), sizeBytes: info.size, mtimeMs: Math.trunc(info.mtimeMs), terminalAt: "2026-08-07T12:00:00.000Z", authorityComplete: true, workspaceMatches: true, runKnown: true, jobKnown: true, stepKnown: true, terminalStateConfirmed: true, activeLeaseUntil: null, redisSignal: "INACTIVE", processActive: "NO", writeActive: "NO", uploadActive: "NO", finalizationActive: "NO", promotionStatus: "COMPLETE", manifestStatus: "CONSISTENT", retryRequired: false, reconciliationRequired: false, activeReferences: 0, activeHold: false, pathSafety: "SAFE" } };
}

describe("NodeRenderScratchFileStore", () => {
  it("inspects and unlinks only the exact regular file", async () => {
    const item = await fixture();
    try {
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } });
      const inspection = await inspect(store, item.snapshot); assert.equal(inspection.status, "MATCH");
      if (inspection.status !== "MATCH") assert.fail("Expected an opaque identity proof.");
      assert.deepEqual(await store.deleteExact({ snapshot: item.snapshot, identityProof: inspection.identityProof, deadlineAt: DEADLINE }), { status: "DELETED" });
      assert.deepEqual(await inspect(store, item.snapshot), { status: "NOT_FOUND" }); assert.equal((await stat(path.dirname(item.file))).isDirectory(), true);
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("rejects traversal, absolute, UNC, backslash, unknown roots, directories, and case aliases", async () => {
    const item = await fixture();
    try {
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } });
      for (const relativePath of ["../attempt.tmp", "/tmp/attempt.tmp", "C:/tmp/attempt.tmp", "//server/share/attempt.tmp", "workspace-1\\run-1\\attempt.tmp"]) {
        const result = await inspect(store, { ...item.snapshot, relativePath }); assert.equal(result.status, "UNSAFE");
      }
      assert.equal((await inspect(store, { ...item.snapshot, rootId: "other-root" })).status, "UNSAFE");
      assert.equal((await inspect(store, { ...item.snapshot, relativePath: "workspace-1/run-1" })).status, "UNSAFE");
      const caseResult = await inspect(store, { ...item.snapshot, relativePath: "workspace-1/run-1/ATTEMPT.tmp" }); assert.ok(caseResult.status === "UNSAFE" || caseResult.status === "NOT_FOUND");
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("fails closed when identity changes and never unlinks the changed file", async () => {
    const item = await fixture();
    try {
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } }); await writeFile(item.file, "replacement", { encoding: "utf8", flag: "w" });
      assert.equal((await inspect(store, item.snapshot)).status, "IDENTITY_MISMATCH"); assert.equal((await stat(item.file)).isFile(), true);
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("keeps a same-size same-mtime replacement introduced between inspection and deletion", async () => {
    const item = await fixture();
    try {
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } });
      const inspection = await inspect(store, item.snapshot); assert.equal(inspection.status, "MATCH");
      if (inspection.status !== "MATCH") assert.fail("Expected an opaque identity proof.");
      const authorizedInfo = await stat(item.file, { bigint: true });
      const displaced = path.join(item.base, "authorized-original.tmp"); const replacement = path.join(item.base, "replacement.tmp");
      const replacementContents = "X".repeat(item.snapshot.sizeBytes); await writeFile(replacement, replacementContents, { encoding: "utf8", flag: "wx" });
      const exactMtime = new Date(item.snapshot.mtimeMs); await utimes(replacement, exactMtime, exactMtime);
      await rename(item.file, displaced); await rename(replacement, item.file);
      const replacementInfo = await stat(item.file, { bigint: true }); assert.equal(replacementInfo.mtimeNs, authorizedInfo.mtimeNs); assert.equal(replacementInfo.size, authorizedInfo.size);
      const result = await store.deleteExact({ snapshot: item.snapshot, identityProof: inspection.identityProof, deadlineAt: DEADLINE });
      assert.equal(result.status, "IDENTITY_MISMATCH"); assert.equal(await readFile(item.file, "utf8"), replacementContents); assert.equal((await stat(item.file)).isFile(), true);
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("keeps a replacement when an exact parent identity drifts after inspection", async () => {
    const item = await fixture();
    try {
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } });
      const inspection = await inspect(store, item.snapshot); assert.equal(inspection.status, "MATCH");
      if (inspection.status !== "MATCH") assert.fail("Expected an opaque identity proof.");
      const parent = path.dirname(item.file); const displacedParent = path.join(item.base, "displaced-parent");
      await rename(parent, displacedParent); await mkdir(parent, { recursive: true });
      const replacementContents = "Y".repeat(item.snapshot.sizeBytes); await writeFile(item.file, replacementContents, { encoding: "utf8", flag: "wx" });
      const exactMtime = new Date(item.snapshot.mtimeMs); await utimes(item.file, exactMtime, exactMtime);
      const result = await store.deleteExact({ snapshot: item.snapshot, identityProof: inspection.identityProof, deadlineAt: DEADLINE });
      assert.equal(result.status, "IDENTITY_MISMATCH"); assert.equal(await readFile(item.file, "utf8"), replacementContents);
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("rejects symbolic-link leaves and linked roots when supported", async (context) => {
    const item = await fixture();
    try {
      const linkedFile = path.join(item.root, "workspace-1", "run-1", "linked.tmp");
      try { await symlink(item.file, linkedFile, "file"); } catch (error) { context.skip(`Symbolic links unavailable: ${String(error)}`); return; }
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } });
      assert.equal((await inspect(store, { ...item.snapshot, relativePath: "workspace-1/run-1/linked.tmp" })).status, "UNSAFE");
      const linkedRoot = path.join(item.base, "linked-root"); await symlink(item.root, linkedRoot, process.platform === "win32" ? "junction" : "dir");
      await assert.rejects(NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": linkedRoot } }), /link|alias/u);
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("rejects a Windows directory junction/reparse parent independently when available", async (context) => {
    if (process.platform !== "win32") { context.skip("Windows junction coverage runs only on Windows."); return; }
    const item = await fixture();
    try {
      const external = path.join(item.base, "external"); await mkdir(external); const externalFile = path.join(external, "attempt.tmp"); await writeFile(externalFile, "eligible scratch", "utf8");
      const junction = path.join(item.root, "workspace-1", "junction-parent");
      try { await symlink(external, junction, "junction"); } catch (error) { context.skip(`Directory junctions unavailable: ${String(error)}`); return; }
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } });
      assert.equal((await inspect(store, { ...item.snapshot, relativePath: "workspace-1/junction-parent/attempt.tmp" })).status, "UNSAFE");
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("aborts no-follow hashing at the deadline and never creates a deletion proof", async () => {
    const item = await fixture(); let calls = 0;
    try {
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root }, now: () => calls++ === 0 ? 0 : 30_000 });
      const result = await inspect(store, item.snapshot, "1970-01-01T00:00:30.000Z");
      assert.equal(result.status, "TIME_LIMIT"); assert.equal((await stat(item.file)).isFile(), true);
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });

  it("rejects a filesystem volume root", async () => {
    await assert.rejects(NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": path.parse(process.cwd()).root } }), /volume root/u);
  });

  it("rejects replacement of an allowlisted root after initialization", async () => {
    const item = await fixture();
    try {
      const store = await NodeRenderScratchFileStore.create({ roots: { "render-scratch-primary": item.root } });
      const inspection = await inspect(store, item.snapshot); assert.equal(inspection.status, "MATCH");
      if (inspection.status !== "MATCH") assert.fail("Expected an opaque identity proof.");
      const displaced = path.join(item.base, "displaced"); await rename(item.root, displaced); await mkdir(path.dirname(item.file), { recursive: true });
      const replacementContents = "Z".repeat(item.snapshot.sizeBytes); await writeFile(item.file, replacementContents, "utf8"); const exactMtime = new Date(item.snapshot.mtimeMs); await utimes(item.file, exactMtime, exactMtime);
      assert.equal((await store.deleteExact({ snapshot: item.snapshot, identityProof: inspection.identityProof, deadlineAt: DEADLINE })).status, "UNSAFE"); assert.equal(await readFile(item.file, "utf8"), replacementContents);
    } finally { await rm(item.base, { recursive: true, force: true }); }
  });
});
