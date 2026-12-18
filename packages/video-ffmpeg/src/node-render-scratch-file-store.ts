import { createHash, randomBytes } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, readdir, unlink, type FileHandle } from "node:fs/promises";
import path from "node:path";

import type {
  RenderScratchDeleteResult,
  RenderScratchFileIdentityProof,
  RenderScratchFileStore,
  RenderScratchInspectResult,
} from "@mediapilot/application";
import { hashRenderScratchJsonV1, type RenderScratchItemSnapshotV1 } from "@mediapilot/domain";

interface SafeRoot { readonly id: string; readonly realPath: string; readonly device: bigint; readonly inode: bigint; }
interface PathComponentIdentity { readonly path: string; readonly device: bigint; readonly inode: bigint; }
interface ResolvedScratchPath { readonly root: SafeRoot; readonly filePath: string; readonly parents: readonly PathComponentIdentity[]; }
interface FileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly sha256: string;
}
interface IdentityProofRecord {
  readonly snapshotHash: string;
  readonly rootDevice: bigint;
  readonly rootInode: bigint;
  readonly filePath: string;
  readonly parents: readonly PathComponentIdentity[];
  readonly file: FileIdentity;
}

class UnsafeScratchPathError extends Error {}
class ScratchIdentityMismatchError extends Error {}
class ScratchDeadlineExceededError extends Error {}

function normalizeComparison(value: string): string { return process.platform === "win32" ? value.toLocaleLowerCase("en-US") : value; }
function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}
function assertRelativePath(value: string): readonly string[] {
  if (value.length === 0 || value.length > 1_024 || value.includes("\\") || value.includes(":") || value.startsWith("/") || value.startsWith("//")) throw new UnsafeScratchPathError("Scratch path is absolute, UNC, or non-canonical.");
  const parts = value.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) throw new UnsafeScratchPathError("Scratch path contains traversal or an empty component.");
  return parts;
}
function deadlineMs(value: string): number {
  const parsed = new Date(value).getTime();
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) throw new UnsafeScratchPathError("Scratch operation deadline must be canonical UTC.");
  return parsed;
}
function assertBeforeDeadline(deadline: number, now: () => number): void {
  const observed = now();
  if (!Number.isFinite(observed) || observed >= deadline) throw new ScratchDeadlineExceededError("Scratch cleanup deadline elapsed or could not be established before the destructive effect.");
}
function fileIdentity(info: BigIntStats, sha256: string): FileIdentity {
  return Object.freeze({ device: info.dev, inode: info.ino, size: info.size, mtimeNs: info.mtimeNs, sha256 });
}
function sameFileIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.device === right.device && left.inode === right.inode && left.size === right.size && left.mtimeNs === right.mtimeNs && left.sha256 === right.sha256;
}
function sameParents(left: readonly PathComponentIdentity[], right: readonly PathComponentIdentity[]): boolean {
  return left.length === right.length && left.every((value, index) => {
    const other = right[index];
    return other !== undefined && normalizeComparison(value.path) === normalizeComparison(other.path) && value.device === other.device && value.inode === other.inode;
  });
}
async function sha256Handle(handle: FileHandle, deadline: number, now: () => number): Promise<string> {
  const digest = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1_024);
  let position = 0;
  while (true) {
    assertBeforeDeadline(deadline, now);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    assertBeforeDeadline(deadline, now);
    if (bytesRead === 0) break;
    digest.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  return digest.digest("hex");
}
function statusFromError(error: unknown): RenderScratchInspectResult | RenderScratchDeleteResult {
  if (error instanceof UnsafeScratchPathError) return { status: "UNSAFE", detail: error.message };
  if (error instanceof ScratchIdentityMismatchError) return { status: "IDENTITY_MISMATCH", detail: error.message };
  if (error instanceof ScratchDeadlineExceededError) return { status: "TIME_LIMIT", detail: error.message };
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (code === "ENOENT") return { status: "NOT_FOUND" };
  if (code === "ELOOP") return { status: "UNSAFE", detail: "No-follow open rejected a symbolic-link or reparse target." };
  if (code === "EACCES") return { status: "PERMISSION_DENIED", detail: "Filesystem permission denied the exact operation." };
  if (code === "EPERM" || code === "EBUSY" || code === "ETXTBSY") return { status: "LOCKED", detail: "The exact file is locked or busy." };
  return { status: "UNKNOWN", detail: "Filesystem state could not be established safely." };
}

export interface NodeRenderScratchFileStoreOptions {
  readonly roots: Readonly<Record<string, string>>;
  readonly now?: () => number;
}

export class NodeRenderScratchFileStore implements RenderScratchFileStore {
  private readonly proofs = new WeakMap<RenderScratchFileIdentityProof, IdentityProofRecord>();

  private constructor(private readonly roots: ReadonlyMap<string, SafeRoot>, private readonly now: () => number) {}

  public static async create(options: NodeRenderScratchFileStoreOptions): Promise<NodeRenderScratchFileStore> {
    const entries = Object.entries(options.roots);
    if (entries.length === 0) throw new UnsafeScratchPathError("At least one explicit scratch root is required.");
    const roots = new Map<string, SafeRoot>();
    for (const [id, configured] of entries) {
      if (id.length === 0 || !path.isAbsolute(configured)) throw new UnsafeScratchPathError("Scratch roots require stable ids and absolute paths.");
      const resolved = path.resolve(configured);
      if (normalizeComparison(resolved) === normalizeComparison(path.parse(resolved).root)) throw new UnsafeScratchPathError("A filesystem volume root cannot be a scratch root.");
      const rootLstat = await lstat(resolved, { bigint: true });
      if (!rootLstat.isDirectory() || rootLstat.isSymbolicLink()) throw new UnsafeScratchPathError("Scratch root must be a real directory, never a link.");
      const canonicalRoot = await realpath(resolved);
      if (normalizeComparison(canonicalRoot) !== normalizeComparison(resolved)) throw new UnsafeScratchPathError("Scratch root must not traverse a link or alias.");
      roots.set(id, Object.freeze({ id, realPath: canonicalRoot, device: rootLstat.dev, inode: rootLstat.ino }));
    }
    return new NodeRenderScratchFileStore(roots, options.now ?? Date.now);
  }

  private root(snapshot: RenderScratchItemSnapshotV1): SafeRoot {
    const root = this.roots.get(snapshot.rootId);
    if (root === undefined) throw new UnsafeScratchPathError("Snapshot root is not explicitly allowlisted.");
    return root;
  }

  private async resolveExact(snapshot: RenderScratchItemSnapshotV1): Promise<ResolvedScratchPath> {
    const root = this.root(snapshot);
    const liveRoot = await lstat(root.realPath, { bigint: true });
    if (!liveRoot.isDirectory() || liveRoot.isSymbolicLink() || liveRoot.dev !== root.device || liveRoot.ino !== root.inode) throw new UnsafeScratchPathError("Scratch root identity changed after allowlisting.");
    const components = assertRelativePath(snapshot.relativePath);
    const parents: PathComponentIdentity[] = [];
    let current = root.realPath;
    for (let index = 0; index < components.length; index += 1) {
      const component = components[index];
      if (component === undefined) throw new UnsafeScratchPathError("Scratch path component is missing.");
      const names = await readdir(current);
      const exact = names.filter((name) => name === component);
      if (exact.length !== 1) {
        if (names.some((name) => normalizeComparison(name) === normalizeComparison(component))) throw new UnsafeScratchPathError("Scratch path casing is not exact or is ambiguous.");
        const missing = new Error("Scratch file not found") as NodeJS.ErrnoException; missing.code = "ENOENT"; throw missing;
      }
      current = path.join(current, component);
      const info = await lstat(current, { bigint: true });
      if (info.isSymbolicLink()) throw new UnsafeScratchPathError("Scratch path contains a symbolic link, junction, or reparse alias.");
      const leaf = index === components.length - 1;
      if (!leaf && !info.isDirectory()) throw new UnsafeScratchPathError("Scratch path has a non-directory parent.");
      if (leaf && !info.isFile()) throw new UnsafeScratchPathError("Scratch cleanup only accepts a single regular file.");
      if (!leaf) parents.push(Object.freeze({ path: current, device: info.dev, inode: info.ino }));
    }
    const canonicalTarget = await realpath(current);
    if (!isWithin(root.realPath, canonicalTarget) || normalizeComparison(canonicalTarget) !== normalizeComparison(current)) throw new UnsafeScratchPathError("Resolved scratch file escaped its exact root.");
    return Object.freeze({ root, filePath: canonicalTarget, parents: Object.freeze(parents) });
  }

  private async inspectIdentity(snapshot: RenderScratchItemSnapshotV1, deadline: number): Promise<IdentityProofRecord> {
    assertBeforeDeadline(deadline, this.now);
    const resolved = await this.resolveExact(snapshot);
    const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
    const handle = await open(resolved.filePath, constants.O_RDONLY | noFollow);
    try {
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.size !== BigInt(snapshot.sizeBytes) || Number(before.mtimeNs / 1_000_000n) !== snapshot.mtimeMs) throw new ScratchIdentityMismatchError("Scratch file size or modification time differs from the authoritative snapshot.");
      const sha256 = await sha256Handle(handle, deadline, this.now);
      const after = await handle.stat({ bigint: true });
      const inspected = fileIdentity(after, sha256);
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs || sha256 !== snapshot.sha256) throw new ScratchIdentityMismatchError("Scratch file identity changed during no-follow inspection.");
      const livePath = await lstat(resolved.filePath, { bigint: true });
      if (livePath.isSymbolicLink() || !livePath.isFile() || livePath.dev !== after.dev || livePath.ino !== after.ino || livePath.size !== after.size || livePath.mtimeNs !== after.mtimeNs) throw new ScratchIdentityMismatchError("Scratch pathname no longer names the inspected filesystem identity.");
      const finalResolution = await this.resolveExact(snapshot);
      if (normalizeComparison(finalResolution.filePath) !== normalizeComparison(resolved.filePath) || finalResolution.root.device !== resolved.root.device || finalResolution.root.inode !== resolved.root.inode || !sameParents(finalResolution.parents, resolved.parents)) throw new UnsafeScratchPathError("Scratch root or parent identity drifted during inspection.");
      assertBeforeDeadline(deadline, this.now);
      return Object.freeze({ snapshotHash: hashRenderScratchJsonV1(snapshot), rootDevice: resolved.root.device, rootInode: resolved.root.inode, filePath: resolved.filePath, parents: resolved.parents, file: inspected });
    } finally {
      await handle.close();
    }
  }

  public async inspectExact(input: Readonly<{ snapshot: RenderScratchItemSnapshotV1; deadlineAt: string }>): Promise<RenderScratchInspectResult> {
    try {
      const record = await this.inspectIdentity(input.snapshot, deadlineMs(input.deadlineAt));
      const identityProof = Object.freeze({ token: randomBytes(32).toString("hex") });
      this.proofs.set(identityProof, record);
      return { status: "MATCH", identityProof };
    } catch (error) {
      return statusFromError(error) as RenderScratchInspectResult;
    }
  }

  public async deleteExact(input: Readonly<{ snapshot: RenderScratchItemSnapshotV1; identityProof: RenderScratchFileIdentityProof; deadlineAt: string }>): Promise<RenderScratchDeleteResult> {
    const authorized = this.proofs.get(input.identityProof);
    this.proofs.delete(input.identityProof);
    if (authorized === undefined || authorized.snapshotHash !== hashRenderScratchJsonV1(input.snapshot)) return { status: "IDENTITY_MISMATCH", detail: "Filesystem identity proof is unknown, consumed, or bound to a different authoritative snapshot." };
    try {
      const deadline = deadlineMs(input.deadlineAt);
      const current = await this.inspectIdentity(input.snapshot, deadline);
      if (current.rootDevice !== authorized.rootDevice || current.rootInode !== authorized.rootInode || normalizeComparison(current.filePath) !== normalizeComparison(authorized.filePath) || !sameParents(current.parents, authorized.parents) || !sameFileIdentity(current.file, authorized.file)) return { status: "IDENTITY_MISMATCH", detail: "Root, parent, path, or full file identity changed after the authorizing inspection." };
      assertBeforeDeadline(deadline, this.now);
      await unlink(current.filePath);
      return { status: "DELETED" };
    } catch (error) {
      return statusFromError(error) as RenderScratchDeleteResult;
    }
  }
}
