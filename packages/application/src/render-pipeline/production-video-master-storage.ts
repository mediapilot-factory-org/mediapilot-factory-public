import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { officialVideoConcatPolicyV1 } from "@mediapilot/domain";

import type {
  ObjectStorageHeadResult,
  ObjectStorageObject,
  ObjectStoragePutIfAbsentRequest,
  ObjectStoragePutIfAbsentResult,
  ProductionObjectStorage,
} from "../object-storage/object-storage.js";
import { createProductionObjectStoragePutIfAbsentRequest } from "../object-storage/object-storage.js";
import type { SegmentCacheStorage } from "../video-rendering/segment-cache.js";
import type {
  VideoMasterFilePutIfAbsentRequest,
  VideoMasterFileV1,
  VideoMasterStorage,
} from "../video-rendering/video-concatenation.js";

/** The RenderPlan VideoMaster bound is the durable production-storage bound. */
export const productionVideoMasterStorageMaximumObjectBytes =
  officialVideoConcatPolicyV1.bounds.maximumMasterBytes;

export function assertProductionVideoMasterStorageObjectSizeV1(sizeBytes: number): void {
  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > productionVideoMasterStorageMaximumObjectBytes
  ) {
    throw new Error("Production render object exceeds the published VideoMaster size bound.");
  }
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

async function canonicalDirectory(value: string): Promise<string> {
  if (!isAbsolute(value) || resolve(value) !== value) {
    throw new Error("Production VideoMaster scratch root must be canonical and absolute.");
  }
  const entry = await lstat(value);
  const actual = await realpath(value);
  if (!entry.isDirectory() || entry.isSymbolicLink() || !samePath(value, actual)) {
    throw new Error("Production VideoMaster scratch root must be a real canonical directory.");
  }
  return actual;
}

async function assertRegularFile(filePath: string): Promise<number> {
  if (!isAbsolute(filePath) || resolve(filePath) !== filePath) {
    throw new Error("Production VideoMaster source file must be canonical and absolute.");
  }
  const entry = await lstat(filePath);
  const actual = await realpath(filePath);
  if (!entry.isFile() || entry.isSymbolicLink() || !samePath(filePath, actual)) {
    throw new Error("Production VideoMaster source must be a real regular file.");
  }
  const info = await stat(filePath);
  return info.size;
}

async function readCompatibilityBytes(
  stream: Readable,
  expected: ObjectStorageObject,
): Promise<Uint8Array> {
  assertProductionVideoMasterStorageObjectSizeV1(expected.sizeBytes);
  const bytes = new Uint8Array(expected.sizeBytes);
  let size = 0;
  const digest = createHash("sha256");
  for await (const raw of stream) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
    size += chunk.byteLength;
    if (size > expected.sizeBytes || size > productionVideoMasterStorageMaximumObjectBytes) {
      stream.destroy();
      throw new Error("Production render object exceeded its exact bounded size.");
    }
    digest.update(chunk);
    bytes.set(chunk, size - chunk.byteLength);
  }
  if (size !== expected.sizeBytes || digest.digest("hex") !== expected.sha256) {
    throw new Error("Production render object bytes diverge from verified HEAD evidence.");
  }
  return bytes;
}

export interface ProductionVideoMasterStorageOptions {
  readonly temporaryRoot?: string;
}

/**
 * Bridges the streaming S10BIS-010 storage port to render authorities.
 *
 * Segment-cache compatibility remains byte-oriented, but a VideoMaster media
 * object is explicitly forbidden through get(); VideoMaster media uses the
 * file-backed putFileIfAbsent/materialize/verify path instead.
 */
export class ProductionVideoMasterStorage implements SegmentCacheStorage, VideoMasterStorage {
  private readonly temporaryRoot: string;

  public constructor(
    private readonly production: ProductionObjectStorage,
    options: ProductionVideoMasterStorageOptions = {},
  ) {
    this.temporaryRoot = resolve(options.temporaryRoot ?? tmpdir());
  }

  public async putIfAbsent(
    request: ObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    return this.production.putIfAbsent(createProductionObjectStoragePutIfAbsentRequest({
      objectKey: request.objectKey,
      body: Readable.from([request.bytes]),
      mimeType: request.mimeType,
      sizeBytes: request.bytes.byteLength,
      sha256: request.sha256,
      metadata: request.metadata as Readonly<Record<string, string>>,
    }));
  }

  public async putFileIfAbsent(
    request: VideoMasterFilePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    assertProductionVideoMasterStorageObjectSizeV1(request.sizeBytes);
    const observedSize = await assertRegularFile(request.filePath);
    if (observedSize !== request.sizeBytes) {
      throw new Error("Production VideoMaster source file size diverges from declared evidence.");
    }
    return this.production.putIfAbsent(createProductionObjectStoragePutIfAbsentRequest({
      objectKey: request.objectKey,
      body: createReadStream(request.filePath),
      mimeType: request.mimeType,
      sizeBytes: request.sizeBytes,
      sha256: request.sha256,
      metadata: request.metadata as Readonly<Record<string, string>>,
    }));
  }

  public async head(objectKey: string): Promise<ObjectStorageHeadResult> {
    return this.production.head(objectKey);
  }

  public async verify(
    expected: Parameters<VideoMasterStorage["verify"]>[0],
  ): Promise<ObjectStorageObject> {
    return this.production.verifyObject(expected);
  }

  public async materialize(
    objectKey: string,
  ): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly file: VideoMasterFileV1 }>> {
    const head = await this.production.head(objectKey);
    if (!head.exists) throw new Error("Production VideoMaster object is absent.");
    assertProductionVideoMasterStorageObjectSizeV1(head.object.sizeBytes);

    const root = await canonicalDirectory(this.temporaryRoot);
    const workspace = await mkdtemp(join(root, "mpf-video-master-"));
    if (!workspace.startsWith(`${root}${sep}`)) {
      await rm(workspace, { recursive: true, force: true });
      throw new Error("Production VideoMaster scratch escaped its controlled root.");
    }
    const filePath = join(workspace, "master.mp4");
    let cleaned = false;

    try {
      const source = await this.production.download(objectKey);
      let size = 0;
      const digest = createHash("sha256");
      const verifier = new Transform({
        transform(chunk: Buffer | Uint8Array, _encoding, callback) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += bytes.byteLength;
          if (
            size > head.object.sizeBytes ||
            size > productionVideoMasterStorageMaximumObjectBytes
          ) {
            callback(new Error("Production VideoMaster download exceeded its exact bounded size."));
            return;
          }
          digest.update(bytes);
          callback(null, bytes);
        },
      });

      await pipeline(
        source,
        verifier,
        createWriteStream(filePath, { flags: "wx", mode: 0o600 }),
      );

      const sha256 = digest.digest("hex");
      if (size !== head.object.sizeBytes || sha256 !== head.object.sha256) {
        throw new Error("Production VideoMaster file diverges from verified HEAD evidence.");
      }
      await chmod(filePath, 0o400);
      const observedSize = await assertRegularFile(filePath);
      if (observedSize !== size) {
        throw new Error("Production VideoMaster scratch file size changed after materialization.");
      }

      const cleanup = async (): Promise<void> => {
        if (cleaned) return;
        cleaned = true;
        await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      };

      return Object.freeze({
        object: head.object,
        file: Object.freeze({
          filePath,
          sizeBytes: size,
          sha256,
          cleanup,
        }),
      });
    } catch (error) {
      cleaned = true;
      await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      throw error;
    }
  }

  public async get(
    objectKey: string,
  ): Promise<Readonly<{ readonly object: ObjectStorageObject; readonly bytes: Uint8Array }>> {
    const head = await this.production.head(objectKey);
    if (!head.exists) throw new Error("Production render object is absent.");
    if (
      head.object.mimeType === "video/mp4" &&
      head.object.metadata["artifact-id"] === "video-master-media-v1"
    ) {
      throw new Error("VideoMaster media must use the file-backed materialize() path.");
    }
    const bytes = await readCompatibilityBytes(
      await this.production.download(objectKey),
      head.object,
    );
    return Object.freeze({ object: head.object, bytes });
  }
}
