import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";

import { SegmentRenderError } from "@mediapilot/application";

interface LockOwnerV1 {
  readonly schemaVersion: "host-render-lock-owner.v1";
  readonly hostname: string;
  readonly pid: number;
  readonly token: string;
}

const ownerFileName = "owner.json";

function cancelled(message: string): SegmentRenderError {
  return new SegmentRenderError("SEGMENT_RENDER_PROCESS_CANCELLED", "TRANSIENT", message);
}

function processExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "EPERM"; }
}

async function waitForRetry(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) throw cancelled("Segment rendering was cancelled while waiting for the host render lock.");
  await new Promise<void>((resolvePromise, reject) => {
    const timer = setTimeout(() => { cleanup(); resolvePromise(); }, 50);
    const abort = (): void => { cleanup(); reject(cancelled("Segment rendering was cancelled while waiting for the host render lock.")); };
    const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

async function removeStaleLock(lockPath: string): Promise<boolean> {
  let owner: LockOwnerV1 | null = null;
  try { owner = JSON.parse(await readFile(join(lockPath, ownerFileName), "utf8")) as LockOwnerV1; }
  catch {
    try {
      const lockStat = await stat(lockPath);
      if (Date.now() - lockStat.mtimeMs < 30_000) return false;
    } catch { return true; }
  }
  if (owner !== null && owner.schemaVersion === "host-render-lock-owner.v1" && owner.hostname === hostname() && Number.isSafeInteger(owner.pid) && processExists(owner.pid)) return false;
  try { await rm(lockPath, { recursive: true, force: false, maxRetries: 3, retryDelay: 25 }); return true; }
  catch (error) { return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"; }
}

export async function withHostRenderSlot<T>(lockPath: string, signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
  const owner: LockOwnerV1 = { schemaVersion: "host-render-lock-owner.v1", hostname: hostname(), pid: process.pid, token: randomUUID() };
  for (;;) {
    if (signal?.aborted === true) throw cancelled("Segment rendering was cancelled while waiting for the host render lock.");
    try {
      await mkdir(lockPath);
      await writeFile(join(lockPath, ownerFileName), `${JSON.stringify(owner)}\n`, { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
      if (code !== "EEXIST") {
        await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
        throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_UNAVAILABLE", "PERMANENT", "The host-wide render lock could not be acquired safely.", error);
      }
      if (!await removeStaleLock(lockPath)) await waitForRetry(signal);
    }
  }
  try { return await operation(); }
  finally {
    try {
      const current = JSON.parse(await readFile(join(lockPath, ownerFileName), "utf8")) as LockOwnerV1;
      if (current.token === owner.token) await rm(lockPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
    } catch { /* A replaced or already removed lock is not ours to delete. */ }
  }
}
