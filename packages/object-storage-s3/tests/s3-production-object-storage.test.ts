import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Readable } from "node:stream";

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import {
  ObjectStorageContractError,
  createProductionObjectStoragePutIfAbsentRequest,
} from "@mediapilot/application";

import {
  S3ProductionObjectStorage,
  S3ProductionObjectStorageError,
  createS3ProductionObjectStorageClient,
  createS3ProductionObjectStorageConfig,
} from "../src/index.js";
import {
  assertSafeS3IntegrationEnvironment,
  ensureTestBucket,
} from "./s3-integration-harness.js";

interface StoredValue {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly metadata: Readonly<Record<string, string>>;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function source(bytes: Uint8Array, chunkSize = 3): Readable {
  return Readable.from((async function* () {
    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
      yield Buffer.from(bytes.subarray(offset, offset + chunkSize));
    }
  })());
}

function request(
  bytes: Uint8Array,
  options: Readonly<{
    readonly key?: string;
    readonly mimeType?: string;
    readonly sizeBytes?: number;
    readonly sha?: string;
    readonly body?: Readable;
  }> = {},
) {
  const checksum = options.sha ?? sha256(bytes);
  return createProductionObjectStoragePutIfAbsentRequest({
    objectKey: options.key ?? "workspaces/ws-1/audio/master.wav",
    body: options.body ?? source(bytes),
    mimeType: options.mimeType ?? "audio/wav",
    sizeBytes: options.sizeBytes ?? bytes.byteLength,
    sha256: checksum,
    metadata: {
      "artifact-id": "artifact-1",
      "generation-key": `amg-v1-${"a".repeat(64)}`,
      sha256: checksum,
    },
  });
}

class FakeS3Client {
  public readonly objects = new Map<string, StoredValue>();
  public readonly commands: unknown[] = [];
  public readonly config = {
    maxAttempts: async (): Promise<number> => 1,
    requestChecksumCalculation: async (): Promise<"WHEN_REQUIRED" | "WHEN_SUPPORTED"> => "WHEN_REQUIRED",
  };
  public failWith?: Error;

  public async send(command: unknown): Promise<unknown> {
    this.commands.push(command);
    if (this.failWith !== undefined) {
      throw this.failWith;
    }
    if (command instanceof HeadObjectCommand) {
      const key = command.input.Key;
      const value = key === undefined ? undefined : this.objects.get(key);
      if (value === undefined) {
        throw Object.assign(new Error("missing"), {
          name: "NotFound",
          $metadata: { httpStatusCode: 404 },
        });
      }
      return {
        ContentLength: value.bytes.byteLength,
        ContentType: value.contentType,
        Metadata: value.metadata,
        ETag: `"${sha256(value.bytes)}"`,
      };
    }
    if (command instanceof PutObjectCommand) {
      const key = command.input.Key;
      if (key === undefined) throw new Error("missing key");
      if (command.input.IfNoneMatch === "*" && this.objects.has(key)) {
        throw Object.assign(new Error("exists"), {
          name: "PreconditionFailed",
          $metadata: { httpStatusCode: 412 },
        });
      }
      const chunks: Buffer[] = [];
      const body = command.input.Body;
      if (!(body instanceof Readable)) throw new Error("stream expected");
      for await (const chunk of body) {
        if (!Buffer.isBuffer(chunk)) throw new Error("binary chunk expected");
        chunks.push(chunk);
      }
      this.objects.set(key, {
        bytes: Buffer.concat(chunks),
        contentType: command.input.ContentType ?? "",
        metadata: command.input.Metadata ?? {},
      });
      return {};
    }
    if (command instanceof GetObjectCommand) {
      const key = command.input.Key;
      const value = key === undefined ? undefined : this.objects.get(key);
      if (value === undefined) {
        throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
      }
      const ETag = `"${sha256(value.bytes)}"`;
      if (command.input.IfMatch && command.input.IfMatch !== ETag) {
        throw Object.assign(new Error("version changed"), { name: "PreconditionFailed", $metadata: { httpStatusCode: 412 } });
      }
      const range = /^bytes=(\d+)-(\d+)$/u.exec(command.input.Range ?? "");
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        return { Body: source(value.bytes.subarray(start,end+1), 2), ETag, ContentRange: `bytes ${start}-${end}/${value.bytes.length}` };
      }
      return { Body: source(value.bytes, 2), ETag };
    }
    if (command instanceof DeleteObjectCommand) {
      const key = command.input.Key;
      if (key !== undefined) this.objects.delete(key);
      return {};
    }
    throw new Error("unexpected command");
  }
}

class PutRejectingS3Client extends FakeS3Client {
  public override async send(command: unknown): Promise<unknown> {
    if (command instanceof PutObjectCommand) throw new Error("provider rejected upload");
    return super.send(command);
  }
}

class PreconditionRaceS3Client extends FakeS3Client {
  private firstHead = true;

  public constructor(private readonly winner: StoredValue) {
    super();
  }

  public override async send(command: unknown): Promise<unknown> {
    if (command instanceof HeadObjectCommand && this.firstHead) {
      this.firstHead = false;
      throw Object.assign(new Error("missing"), {
        name: "NotFound",
        $metadata: { httpStatusCode: 404 },
      });
    }
    if (command instanceof PutObjectCommand) {
      const key = command.input.Key;
      if (key !== undefined) this.objects.set(key, this.winner);
      throw Object.assign(new Error("race lost"), {
        name: "PreconditionFailed",
        $metadata: { httpStatusCode: 412 },
      });
    }
    return super.send(command);
  }
}

class TrackableReadable extends Readable {
  public constructor(private readonly bytes: Uint8Array) {
    super();
  }

  public override _read(): void {
    this.push(Buffer.from(this.bytes));
    this.push(null);
  }
}

function storage(client = new FakeS3Client()) {
  const config = createS3ProductionObjectStorageConfig({
    endpoint: "http://localhost:9000",
    region: "us-east-1",
    bucket: "mediapilot-test-bucket",
    accessKeyId: "minio-test-access-key",
    secretAccessKey: "minio-test-secret-key",
    forcePathStyle: true,
    keyPrefix: "production",
  });
  return {
    client,
    storage: new S3ProductionObjectStorage({
      config,
      client: client as unknown as S3Client,
    }),
  };
}

test("validates S3/R2 configuration without revealing credentials", () => {
  const secret = "minio-test-secret-key";
  assert.throws(
    () => createS3ProductionObjectStorageConfig({
      endpoint: "https://access:secret@example.test/?signature=value",
      region: "us-east-1",
      bucket: "mediapilot-test-bucket",
      accessKeyId: "minio-test-access-key",
      secretAccessKey: secret,
    }),
    (error: unknown) => {
      assert.ok(error instanceof S3ProductionObjectStorageError);
      assert.equal(error.code, "S3_CONFIG_INVALID");
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
});

test("requires HTTPS for every non-loopback production endpoint", () => {
  assert.throws(
    () => createS3ProductionObjectStorageConfig({
      endpoint: "http://s3.example.test",
      region: "us-east-1",
      bucket: "mediapilot-test-bucket",
      accessKeyId: "runtime-access-key",
      secretAccessKey: "runtime-secret-key",
    }),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_CONFIG_INVALID",
  );
  assert.equal(
    createS3ProductionObjectStorageConfig({
      endpoint: "https://s3.example.test",
      region: "us-east-1",
      bucket: "mediapilot-test-bucket",
      accessKeyId: "runtime-access-key",
      secretAccessKey: "runtime-secret-key",
    }).endpoint,
    "https://s3.example.test",
  );
});

test("pins the production AWS SDK client to exactly one attempt", async () => {
  const config = createS3ProductionObjectStorageConfig({
    endpoint: "https://s3.example.test",
    region: "us-east-1",
    bucket: "mediapilot-test-bucket",
    accessKeyId: "runtime-access-key",
    secretAccessKey: "runtime-secret-key",
  });
  const client = createS3ProductionObjectStorageClient(config);
  try {
    assert.equal(await client.config.maxAttempts(), 1);
    assert.equal(await client.config.requestChecksumCalculation(), "WHEN_REQUIRED");
  }
  finally {
    client.destroy();
  }
});

test("rejects every non-conforming injected S3 client before transport", async () => {
  for (const unsafeConfiguration of [
    { maxAttempts: 3, requestChecksumCalculation: "WHEN_REQUIRED" as const },
    { maxAttempts: 1, requestChecksumCalculation: "WHEN_SUPPORTED" as const },
  ]) {
    const client = new FakeS3Client();
    client.config.maxAttempts = async () => unsafeConfiguration.maxAttempts;
    client.config.requestChecksumCalculation = async () => unsafeConfiguration.requestChecksumCalculation;
    const { storage: adapter } = storage(client);

    await assert.rejects(
      adapter.head("workspaces/ws-1/audio/master.wav"),
      (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_CONFIG_INVALID",
    );
    assert.equal(client.commands.length, 0);
  }
});

test("uses a canonical provider-independent key under the configured prefix", async () => {
  const { storage: adapter, client } = storage();
  await adapter.putIfAbsent(request(new Uint8Array([1, 2, 3])));
  assert.ok(client.objects.has("production/workspaces/ws-1/audio/master.wav"));
  const command = client.commands.find((value) => value instanceof PutObjectCommand);
  assert.ok(command instanceof PutObjectCommand);
  assert.equal(command.input.IfNoneMatch, "*");
  assert.equal(command.input.ChecksumSHA256, undefined);
});

test("rejects a provider key longer than 1024 bytes before transport", async () => {
  const { storage: adapter, client } = storage();
  const objectKey = `${"a".repeat(255)}/${"b".repeat(255)}/${"c".repeat(255)}/${"d".repeat(246)}`;
  const body = new TrackableReadable(new Uint8Array([1]));
  await assert.rejects(
    adapter.putIfAbsent(request(new Uint8Array([1]), { key: objectKey, body })),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_KEY_INVALID",
  );
  assert.equal(client.commands.length, 0);
  assert.equal(body.destroyed, true);
});

test("uploads expected metadata and verifies it through HEAD and a streaming checksum", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const { storage: adapter } = storage();
  const result = await adapter.putIfAbsent(request(bytes));
  assert.equal(result.outcome, "CREATED");
  assert.equal(result.object.sizeBytes, bytes.byteLength);
  assert.equal(result.object.mimeType, "audio/wav");
  assert.equal(result.object.sha256, sha256(bytes));
  const verified = await adapter.verifyObject({
    objectKey: result.object.objectKey,
    mimeType: "audio/wav",
    sizeBytes: bytes.byteLength,
    sha256: sha256(bytes),
    artifactId: "artifact-1",
    generationKey: `amg-v1-${"a".repeat(64)}`,
  });
  assert.equal(verified.objectKey, result.object.objectKey);
});

test("reuses an identical immutable object idempotently", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const { storage: adapter } = storage();
  await adapter.putIfAbsent(request(bytes));
  const reused = await adapter.putIfAbsent(request(bytes));
  assert.equal(reused.outcome, "ALREADY_EXISTS");
});

test("streams GET before reuse and closes the unused upload source", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const { storage: adapter, client } = storage();
  await adapter.putIfAbsent(request(bytes));
  const body = new TrackableReadable(bytes);
  const reused = await adapter.putIfAbsent(request(bytes, { body }));
  assert.equal(reused.outcome, "ALREADY_EXISTS");
  assert.equal(body.destroyed, true);
  assert.ok(client.commands.some((command) => command instanceof GetObjectCommand));
});

test("cleans the source and stream-verifies the concurrent winner after 412", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const checksum = sha256(bytes);
  const client = new PreconditionRaceS3Client({
    bytes,
    contentType: "audio/wav",
    metadata: {
      "artifact-id": "artifact-1",
      "generation-key": `amg-v1-${"a".repeat(64)}`,
      sha256: checksum,
    },
  });
  const { storage: adapter } = storage(client);
  const body = new TrackableReadable(bytes);
  const result = await adapter.putIfAbsent(request(bytes, { body }));
  assert.equal(result.outcome, "ALREADY_EXISTS");
  assert.equal(body.destroyed, true);
  assert.ok(client.commands.some((command) => command instanceof GetObjectCommand));
});

test("fails closed when HEAD metadata matches but stored bytes differ", async () => {
  const expected = new Uint8Array([1, 2, 3]);
  const { storage: adapter, client } = storage();
  await adapter.putIfAbsent(request(expected));
  const stored = client.objects.get("production/workspaces/ws-1/audio/master.wav");
  assert.ok(stored !== undefined);
  client.objects.set("production/workspaces/ws-1/audio/master.wav", {
    ...stored,
    bytes: new Uint8Array([3, 2, 1]),
  });
  const body = new TrackableReadable(expected);
  await assert.rejects(
    adapter.putIfAbsent(request(expected, { body })),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_COLLISION",
  );
  assert.equal(body.destroyed, true);
});

test("fails closed when HEAD contains additional user metadata", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const { storage: adapter, client } = storage();
  await adapter.putIfAbsent(request(bytes));
  const key = "production/workspaces/ws-1/audio/master.wav";
  const stored = client.objects.get(key);
  assert.ok(stored !== undefined);
  client.objects.set(key, {
    ...stored,
    metadata: {
      ...stored.metadata,
      "unexpected-metadata": "value",
    },
  });
  const body = new TrackableReadable(bytes);

  await assert.rejects(
    adapter.putIfAbsent(request(bytes, { body })),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_METADATA_INCOMPATIBLE",
  );
  assert.equal(body.destroyed, true);
});

test("fails closed for a collision under the same durable key", async () => {
  const { storage: adapter } = storage();
  await adapter.putIfAbsent(request(new Uint8Array([1, 2, 3])));
  await assert.rejects(
    adapter.putIfAbsent(request(new Uint8Array([4, 5, 6]))),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_COLLISION",
  );
});

test("fails closed when a required object is absent", async () => {
  const { storage: adapter } = storage();
  await assert.rejects(
    adapter.verifyObject({
      objectKey: "workspaces/ws-1/audio/missing.wav",
      mimeType: "audio/wav",
      sizeBytes: 1,
      sha256: "a".repeat(64),
      artifactId: "artifact-1",
      generationKey: `amg-v1-${"a".repeat(64)}`,
    }),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_ABSENT",
  );
});

test("rejects a stream whose SHA-256 differs from its declared integrity", async () => {
  const { storage: adapter } = storage();
  await assert.rejects(
    adapter.putIfAbsent(request(new Uint8Array([1, 2, 3]), { sha: "a".repeat(64) })),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_INTEGRITY_MISMATCH",
  );
});

test("rejects a stream whose size differs from its declared integrity", async () => {
  const { storage: adapter } = storage();
  await assert.rejects(
    adapter.putIfAbsent(request(new Uint8Array([1, 2, 3]), { sizeBytes: 2 })),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_INTEGRITY_MISMATCH",
  );
});

test("propagates a source stream failure through a classified error and cleans it up", async () => {
  const failing = new Readable({
    read() {
      this.destroy(new Error("source stream failed"));
    },
  });
  const { storage: adapter } = storage();
  await assert.rejects(
    adapter.putIfAbsent(request(new Uint8Array([1]), { body: failing })),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_PROVIDER_REJECTED",
  );
  assert.equal(failing.destroyed, true);
});

test("destroys the upload source when the provider rejects PutObject", async () => {
  const client = new PutRejectingS3Client();
  const { storage: adapter } = storage(client);
  const body = new TrackableReadable(new Uint8Array([1, 2, 3]));
  await assert.rejects(
    adapter.putIfAbsent(request(new Uint8Array([1, 2, 3]), { body })),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_PROVIDER_REJECTED",
  );
  assert.equal(body.destroyed, true);
});

test("fails closed when the stored MIME type is incompatible", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const { storage: adapter } = storage();
  await adapter.putIfAbsent(request(bytes));
  await assert.rejects(
    adapter.verifyObject({
      objectKey: "workspaces/ws-1/audio/master.wav",
      mimeType: "video/mp4",
      sizeBytes: bytes.byteLength,
      sha256: sha256(bytes),
      artifactId: "artifact-1",
      generationKey: `amg-v1-${"a".repeat(64)}`,
    }),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_INTEGRITY_MISMATCH",
  );
});

test("returns downloads as streams rather than a durable Buffer payload", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  const { storage: adapter } = storage();
  await adapter.putIfAbsent(request(bytes));
  const downloaded = await adapter.download("workspaces/ws-1/audio/master.wav");
  assert.ok(downloaded instanceof Readable);
  let received = 0;
  for await (const chunk of downloaded) received += (chunk as Buffer).byteLength;
  assert.equal(received, bytes.byteLength);
});

test("streams only the requested range from the verified object revision", async () => {
  const client = new FakeS3Client();
  const { storage: adapter } = storage(client);
  const saved = await adapter.putIfAbsent(request(new Uint8Array([1, 2, 3, 4, 5])));
  const expected = { ...saved.object, artifactId:saved.object.metadata["artifact-id"]!, generationKey:saved.object.metadata["generation-key"]! };
  client.commands.length = 0;
  const downloaded = await adapter.downloadVerified(expected,{start:1,end:3});
  const received: Buffer[] = [];
  for await (const chunk of downloaded) received.push(chunk as Buffer);
  assert.deepEqual(Buffer.concat(received),Buffer.from([2,3,4]));
  const reads = client.commands.filter((command): command is GetObjectCommand=>command instanceof GetObjectCommand);
  assert.deepEqual(reads.map(command=>[command.input.IfMatch,command.input.Range]),[
    [`"${expected.sha256}"`,undefined],[`"${expected.sha256}"`,"bytes=1-3"],
  ]);
  await assert.rejects(adapter.downloadVerified(expected,{start:3,end:1}),/range is invalid/u);
});

test("replacing a verified object with different bytes of the same size prevents media delivery", async (t) => {
  const client = new FakeS3Client();
  const { storage: adapter } = storage(client);
  for (const range of [undefined,{start:0,end:1}]) {
    const saved = await adapter.putIfAbsent(request(new Uint8Array([1, 2, 3])));
    const expected = { ...saved.object, artifactId:saved.object.metadata["artifact-id"]!, generationKey:saved.object.metadata["generation-key"]! };
    const send = client.send.bind(client);
    let reads = 0;
    const mocked = t.mock.method(client,"send",async (command: unknown) => {
      if (command instanceof GetObjectCommand && ++reads === 2) {
        const key = command.input.Key!;
        client.objects.set(key,{...client.objects.get(key)!,bytes:new Uint8Array([9, 8, 7])});
      }
      return send(command);
    });
    await assert.rejects(adapter.downloadVerified(expected,range),/stored object changed before delivery/u);
    assert.equal(reads,2);
    mocked.mock.restore();
    client.objects.clear();
  }
});

test("deletes only through the explicit lifecycle capability", async () => {
  const { storage: adapter } = storage();
  await adapter.putIfAbsent(request(new Uint8Array([1, 2, 3])));
  await adapter.delete("workspaces/ws-1/audio/master.wav");
  const headed = await adapter.head("workspaces/ws-1/audio/master.wav");
  assert.equal(headed.exists, false);
});

test("classifies provider errors without leaking credentials", async () => {
  const client = new FakeS3Client();
  client.failWith = new Error("credential=minio-test-secret-key signature=private");
  const { storage: adapter } = storage(client);
  await assert.rejects(
    adapter.head("workspaces/ws-1/audio/master.wav"),
    (error: unknown) => {
      assert.ok(error instanceof S3ProductionObjectStorageError);
      assert.equal(error.code, "S3_PROVIDER_REJECTED");
      assert.equal(error.message.includes("minio-test-secret-key"), false);
      return true;
    },
  );
});

test("does not misclassify AWS HEAD 403 as an absent object", async () => {
  const client = new FakeS3Client();
  client.failWith = Object.assign(new Error("forbidden"), {
    name: "AccessDenied",
    $metadata: { httpStatusCode: 403 },
  });
  const { storage: adapter } = storage(client);
  await assert.rejects(
    adapter.head("workspaces/ws-1/audio/master.wav"),
    (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_PROVIDER_REJECTED",
  );
});

test("rejects signed or URL-shaped durable object keys", () => {
  for (const objectKey of [
    "https://bucket.example/workspaces/ws-1/audio.wav",
    "workspaces/ws-1/audio.wav?signature=value",
    "workspaces/ws-1/audio.wav#fragment",
  ]) {
    assert.throws(
      () => request(new Uint8Array([1]), { key: objectKey }),
      (error: unknown) => error instanceof ObjectStorageContractError && error.code === "OBJECT_STORAGE_KEY_INVALID",
    );
  }
});

test("integration harness refuses production, distant endpoints and non-test buckets", () => {
  const base: NodeJS.ProcessEnv = {
    MEDIAPILOT_INTEGRATION_TESTS: "1",
    MEDIAPILOT_S3_INTEGRATION_TESTS: "1",
    MEDIAPILOT_S3_ENDPOINT: "http://127.0.0.1:9000",
    MEDIAPILOT_S3_BUCKET: "mediapilot-integration-test",
    MEDIAPILOT_S3_TEST_KEY_PREFIX_ROOT: "mediapilot-runtime-tests",
  };
  assert.equal(assertSafeS3IntegrationEnvironment(base).bucket, "mediapilot-integration-test");
  assert.equal(assertSafeS3IntegrationEnvironment({ ...base, MEDIAPILOT_S3_ENDPOINT: "http://localhost:9000" }).endpoint, "http://localhost:9000");
  assert.equal(assertSafeS3IntegrationEnvironment({ ...base, MEDIAPILOT_S3_ENDPOINT: "http://[::1]:9000" }).endpoint, "http://[::1]:9000");
  for (const environment of [
    { ...base, NODE_ENV: "production" },
    { ...base, MEDIAPILOT_S3_ENDPOINT: "https://account.r2.cloudflarestorage.com" },
    { ...base, MEDIAPILOT_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com" },
    { ...base, MEDIAPILOT_S3_BUCKET: "production-media" },
    { ...base, MEDIAPILOT_S3_TEST_KEY_PREFIX_ROOT: "../escape" },
    { ...base, MEDIAPILOT_S3_TEST_KEY_PREFIX_ROOT: "runtime//nested" },
    { ...base, MEDIAPILOT_INTEGRATION_TESTS: "0" },
    { ...base, MEDIAPILOT_S3_INTEGRATION_TESTS: "0" },
  ]) {
    assert.throws(() => assertSafeS3IntegrationEnvironment(environment));
  }
});

test("bucket harness creates only after an explicit absence", async () => {
  const commands: unknown[] = [];
  const absentClient = {
    async send(command: unknown) {
      commands.push(command);
      if (command instanceof HeadBucketCommand) {
        throw Object.assign(new Error("missing"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
      }
      return {};
    },
  };
  await ensureTestBucket(absentClient as unknown as Pick<S3Client, "send">, "mediapilot-test-bucket");
  assert.equal(commands.filter((command) => command instanceof CreateBucketCommand).length, 1);

  for (const failure of [
    Object.assign(new Error("forbidden"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }),
    Object.assign(new Error("server"), { name: "InternalError", $metadata: { httpStatusCode: 500 } }),
    new Error("network"),
  ]) {
    let creates = 0;
    const client = {
      async send(command: unknown) {
        if (command instanceof CreateBucketCommand) creates += 1;
        throw failure;
      },
    };
    await assert.rejects(ensureTestBucket(client as unknown as Pick<S3Client, "send">, "mediapilot-test-bucket"));
    assert.equal(creates, 0);
  }
});
