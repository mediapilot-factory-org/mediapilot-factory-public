import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  rehydrateFinalMediaIdentityV1,
  rehydrateFinalMediaManifestEvidenceV1,
  type ProductionObjectStorage,
  type QualityRunAuthority,
  type QualityRunAuthorityReader,
} from "@mediapilot/application";
import {
  PostgresThumbnailProductionAuthorityReader,
} from "@mediapilot/db";
import {
  officialVideoFfmpegRuntimeProofV1,
} from "@mediapilot/video-ffmpeg";
type DatabasePool = ConstructorParameters<typeof PostgresThumbnailProductionAuthorityReader>[0];

interface QualityRuntimeRow {
  readonly workspace_id: string;
  readonly production_run_id: string;
  readonly workflow_run_id: string;
  readonly step_run_id: string;
  readonly object_key: string;
  readonly size_bytes: string | number;
  readonly sha256: string;
  readonly metadata: unknown;
}

async function collect(stream: Readable, maximum: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += value.byteLength;
    if (size > maximum) throw new Error("FinalMedia object exceeds its durable bound.");
    chunks.push(value);
  }
  if (size < 1) throw new Error("FinalMedia object is empty.");
  return Uint8Array.from(Buffer.concat(chunks));
}

interface ControlledMediaFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly mp4Header: string;
  cleanup(): Promise<void>;
}

const samePath = (left: string, right: string): boolean => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;

async function controlledRoot(input: string): Promise<string> {
  const absolute = resolve(input);
  const info = await lstat(absolute);
  const actual = await realpath(absolute);
  if (!isAbsolute(absolute) || !info.isDirectory() || info.isSymbolicLink() || !samePath(absolute, actual)) throw new Error("quality.run temporary root is not a controlled canonical directory.");
  return actual;
}

async function materialize(stream: Readable, rootInput: string): Promise<ControlledMediaFile> {
  const root = await controlledRoot(rootInput);
  const workspace = await mkdtemp(join(root, "mpf-quality-stream-"));
  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    if (!workspace.startsWith(`${root}${sep}`)) throw new Error("quality.run temporary workspace escaped its controlled root.");
    const inputDirectory = join(workspace, "input");
    await mkdir(inputDirectory, { mode: 0o700 });
    await mkdir(join(workspace, "output"), { mode: 0o700 });
    const path = join(inputDirectory, "media.mp4");
    const digest = createHash("sha256");
    let bytes = 0;
    let header = Buffer.alloc(0);
    const observer = new Transform({
      transform(chunk, _encoding, callback) {
        const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += value.byteLength;
        if (bytes > 1_073_741_824) return callback(new Error("FinalMedia object exceeds its durable bound."));
        digest.update(value);
        if (header.byteLength < 8) header = Buffer.concat([header, value.subarray(0, 8 - header.byteLength)]);
        callback(null, value);
      },
    });
    await pipeline(stream, observer, createWriteStream(path, { flags: "wx", mode: 0o600 }));
    if (bytes < 32) throw new Error("FinalMedia object is absent or too small to be MP4.");
    await chmod(path, 0o400);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || !samePath(path, await realpath(path))) throw new Error("FinalMedia temporary input is not a controlled regular file.");
    return Object.freeze({ path, sha256: digest.digest("hex"), bytes, mp4Header: header.subarray(4, 8).toString("ascii"), cleanup });
  } catch (error) {
    await cleanup().catch(() => undefined);
    throw error;
  }
}

function metadata(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("FinalMedia artifact metadata is invalid.");
  }
  return value as Record<string, unknown>;
}

/** PostgreSQL scope plus Object Storage bytes form the FinalMedia authority. */
export class PostgresQualityRunAuthorityReader implements QualityRunAuthorityReader {
  public constructor(private readonly pool: DatabasePool, private readonly storage: ProductionObjectStorage, private readonly temporaryRoot = tmpdir()) {}

  public async findForQualityRun(input: Readonly<{ readonly workflowRunId: string; readonly stepRunId: string }>): Promise<QualityRunAuthority | null> {
    const result = await this.pool.query<QualityRuntimeRow>(
      `SELECT production.workspace_id, production.id AS production_run_id,
          workflow.id AS workflow_run_id, step.id AS step_run_id,
          artifact.object_key, artifact.size_bytes, artifact.sha256, artifact.metadata
       FROM workflow_runs AS workflow
       JOIN production_runs AS production ON production.workflow_run_id = workflow.id
         AND production.workspace_id = workflow.workspace_id
       JOIN step_runs AS step ON step.id = $2 AND step.workflow_run_id = workflow.id
         AND step.step_key = 'quality.run' AND step.status = 'RUNNING'
       JOIN artifacts AS artifact ON artifact.workspace_id = production.workspace_id
         AND artifact.production_run_id = production.id AND artifact.artifact_type = 'VIDEO_MASTER'
         AND artifact.status = 'READY'
       WHERE workflow.id = $1 AND workflow.status = 'RUNNING' AND production.status = 'RUNNING'`,
      [input.workflowRunId, input.stepRunId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("quality.run FinalMedia authority is ambiguous.");
    }
    const row = result.rows[0];
    const artifact = metadata(row.metadata);
    const finalMediaIdentity = artifact.finalMediaIdentity;
    const manifestObjectKey = artifact.manifestObjectKey;
    const manifestHash = artifact.finalMediaManifestContentHash;
    if (
      typeof finalMediaIdentity !== "string" || typeof manifestObjectKey !== "string" ||
      typeof manifestHash !== "string" || !/^[0-9a-f]{64}$/u.test(manifestHash)
    ) {
      throw new Error("FinalMedia artifact omits immutable manifest provenance.");
    }
    const manifestBytes = await collect(await this.storage.download(manifestObjectKey), 1_048_576);
    const mediaFile = await materialize(await this.storage.download(row.object_key), this.temporaryRoot);
    try {
      const sizeBytes = Number(row.size_bytes);
      if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || mediaFile.bytes !== sizeBytes || mediaFile.sha256 !== row.sha256 || mediaFile.mp4Header !== "ftyp") throw new Error("FinalMedia object bytes diverge from PostgreSQL artifact evidence.");
      let parsed: unknown;
      try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)); }
      catch { throw new Error("FinalMedia manifest is not valid durable JSON."); }
      const candidate = parsed as { identityContent?: unknown; media?: { durationMs?: unknown }; finalMediaIdentity?: unknown; contentHash?: unknown };
      const identity = rehydrateFinalMediaIdentityV1(candidate.identityContent);
      const targetDurationMs = candidate.media?.durationMs;
      if (typeof targetDurationMs !== "number" || !Number.isSafeInteger(targetDurationMs) || targetDurationMs < 1) throw new Error("FinalMedia manifest has no valid duration.");
      const manifest = rehydrateFinalMediaManifestEvidenceV1(parsed, { identity, outputSha256: mediaFile.sha256, outputBytes: mediaFile.bytes, targetDurationMs });
      if (identity.identity !== finalMediaIdentity || manifest.finalMediaIdentity !== finalMediaIdentity || identity.runtimeReportHash !== officialVideoFfmpegRuntimeProofV1.reportHash || manifest.contentHash !== manifestHash || manifest.objectKey !== row.object_key || manifest.outputSha256 !== row.sha256 || manifest.outputBytes !== sizeBytes) throw new Error("FinalMedia artifact and manifest provenance diverge.");
      return Object.freeze({
        workspaceId: row.workspace_id, productionRunId: row.production_run_id,
        workflowRunId: row.workflow_run_id, stepRunId: row.step_run_id,
        finalMediaIdentity, finalMediaObjectKey: row.object_key,
        finalMediaSha256: row.sha256, finalMediaManifest: manifest,
        finalMediaFile: mediaFile, runtime: officialVideoFfmpegRuntimeProofV1,
      });
    } catch (error) {
      await mediaFile.cleanup().catch(() => undefined);
      throw error;
    }
  }
}

export { PostgresThumbnailProductionAuthorityReader };
