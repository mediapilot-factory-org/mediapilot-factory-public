import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import test from "node:test";

import {
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  ListBucketsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  createProductionObjectStoragePutIfAbsentRequest,
} from "@mediapilot/application";

import {
  S3ProductionObjectStorage,
  S3ProductionObjectStorageError,
  createS3ProductionObjectStorageConfig,
} from "../src/index.js";
import {
  assertSafeS3IntegrationEnvironment,
  ensureTestBucket,
} from "./s3-integration-harness.js";

const enabled = process.env.MEDIAPILOT_S3_INTEGRATION_TESTS === "1";

function required(name: string): string {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing ${name} for S3 integration validation.`);
  }
  return value;
}

function providerDenied(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const metadata = "$metadata" in error
    ? (error as { readonly $metadata?: { readonly httpStatusCode?: unknown } }).$metadata
    : undefined;
  const name = "name" in error
    ? (error as { readonly name?: unknown }).name
    : undefined;
  return metadata?.httpStatusCode === 403 || name === "AccessDenied";
}

async function writeLargeFixture(path: string, fillByte = 0x5a): Promise<Readonly<{
  readonly sizeBytes: number;
  readonly sha256: string;
}>> {
  const writer = createWriteStream(path, { flags: "wx" });
  const hash = createHash("sha256");
  const chunk = Buffer.alloc(64 * 1024, fillByte);
  const chunkCount = 96;

  for (let index = 0; index < chunkCount; index += 1) {
    hash.update(chunk);
    if (!writer.write(chunk)) await once(writer, "drain");
  }
  writer.end();
  await finished(writer);

  return Object.freeze({
    sizeBytes: chunk.byteLength * chunkCount,
    sha256: hash.digest("hex"),
  });
}

test("uses real MinIO S3 transport for immutable quarantine put-if-absent and reconciliation", { skip: !enabled }, async () => {
  const safeEnvironment = assertSafeS3IntegrationEnvironment(process.env);
  const endpoint = safeEnvironment.endpoint;
  const region = required("MEDIAPILOT_S3_REGION");
  const bucket = safeEnvironment.bucket;
  const accessKeyId = required("MEDIAPILOT_S3_ACCESS_KEY_ID");
  const secretAccessKey = required("MEDIAPILOT_S3_SECRET_ACCESS_KEY");
  const adminAccessKeyId = required("MEDIAPILOT_S3_ADMIN_ACCESS_KEY_ID");
  const adminSecretAccessKey = required("MEDIAPILOT_S3_ADMIN_SECRET_ACCESS_KEY");
  const keyPrefix = `${safeEnvironment.runtimeKeyPrefixRoot}/s10bis-010-${randomUUID()}`;
  const config = createS3ProductionObjectStorageConfig({
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle: process.env.MEDIAPILOT_S3_FORCE_PATH_STYLE === "1",
    keyPrefix,
  });
  const harnessClient = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: adminAccessKeyId,
      secretAccessKey: adminSecretAccessKey,
    },
    maxAttempts: 1,
  });
  assert.notEqual(accessKeyId, adminAccessKeyId);
  assert.notEqual(secretAccessKey, adminSecretAccessKey);
  const storage = new S3ProductionObjectStorage({ config });
  const runtimeClient = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 1,
  });
  const writeProbeClient = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 1,
  });
  const fixtureDirectory = await mkdtemp(join(tmpdir(), "mediapilot-s3-integration-"));
  const sourcePath = join(fixtureDirectory, "source.bin");
  const downloadedPath = join(fixtureDirectory, "downloaded.bin");
  const divergentPath = join(fixtureDirectory, "divergent.bin");
  const objectKey = `workspaces/integration/quarantine/${randomUUID()}/image`;

  try {
    // Bucket administration belongs to the disposable integration harness,
    // never to S3ProductionObjectStorage.
    await ensureTestBucket(harnessClient, config.bucket);

    const outsideKey = `outside-runtime-policy/${randomUUID()}`;
    await harnessClient.send(new PutObjectCommand({
      Bucket: config.bucket,
      Key: outsideKey,
      Body: Buffer.from("admin-only sentinel", "utf8"),
      ContentType: "application/octet-stream",
    }));
    await assert.rejects(
      runtimeClient.send(new ListBucketsCommand({})),
      providerDenied,
    );
    await assert.rejects(
      runtimeClient.send(new CreateBucketCommand({
        Bucket: `forbidden-test-${randomUUID()}`,
      })),
      providerDenied,
    );
    await assert.rejects(
      runtimeClient.send(new GetObjectCommand({
        Bucket: config.bucket,
        Key: outsideKey,
      })),
      providerDenied,
    );
    await assert.rejects(
      writeProbeClient.send(new CreateMultipartUploadCommand({
        Bucket: config.bucket,
        Key: `outside-runtime-policy/${randomUUID()}`,
      })),
      providerDenied,
    );

    const fixture = await writeLargeFixture(sourcePath);
    assert.ok(fixture.sizeBytes > 64 * 1024);
    const metadata = {
      "artifact-id": "integration-artifact-1",
      "generation-key": `amg-v1-${"b".repeat(64)}`,
      sha256: fixture.sha256,
    };
    const first = await storage.putIfAbsent(
      createProductionObjectStoragePutIfAbsentRequest({
        objectKey,
        body: createReadStream(sourcePath, { highWaterMark: 32 * 1024 }),
        mimeType: "application/octet-stream",
        sizeBytes: fixture.sizeBytes,
        sha256: fixture.sha256,
        metadata,
      }),
    );
    assert.equal(first.outcome, "CREATED");
    assert.equal(first.object.sizeBytes, fixture.sizeBytes);
    assert.equal(first.object.sha256, fixture.sha256);
    assert.equal(first.object.mimeType, "application/octet-stream");

    const headed = await storage.head(objectKey);
    assert.equal(headed.exists, true);
    if (!headed.exists) throw new Error("HEAD unexpectedly absent");
    assert.equal(headed.object.sizeBytes, fixture.sizeBytes);
    assert.equal(headed.object.sha256, fixture.sha256);
    assert.equal(headed.object.mimeType, "application/octet-stream");

    const verified = await storage.verifyObject({
      objectKey,
      mimeType: "application/octet-stream",
      sizeBytes: fixture.sizeBytes,
      sha256: fixture.sha256,
      artifactId: metadata["artifact-id"],
      generationKey: metadata["generation-key"],
    });
    assert.equal(verified.sha256, fixture.sha256);

    await pipeline(
      await storage.download(objectKey),
      createWriteStream(downloadedPath, { flags: "wx" }),
    );
    const downloadedStat = await stat(downloadedPath);
    assert.equal(downloadedStat.size, fixture.sizeBytes);

    const repeated = await storage.putIfAbsent(
      createProductionObjectStoragePutIfAbsentRequest({
        objectKey,
        body: createReadStream(sourcePath),
        mimeType: "application/octet-stream",
        sizeBytes: fixture.sizeBytes,
        sha256: fixture.sha256,
        metadata,
      }),
    );
    assert.equal(repeated.outcome, "ALREADY_EXISTS");

    const directObjects = [
      {
        objectKey: `workspaces/integration/assets/direct-asset/direct-version/rights-evidence/direct-evidence.json`,
        bytes: Buffer.from('{"payloadHash":"' + "c".repeat(64) + '","schemaVersion":"direct-user-upload-rights-evidence.v1"}', "utf8"),
        mimeType: "application/json",
        artifactId: "direct-version",
        generationKey: "rights-evidence-direct-evidence",
      },
      {
        objectKey: `workspaces/integration/assets/direct-asset/versions/direct-version/original`,
        bytes: Buffer.from("exact direct IMAGE original bytes", "utf8"),
        mimeType: "image/png",
        artifactId: "direct-version",
        generationKey: "original-direct-version",
      },
    ] as const;
    for (const direct of directObjects) {
      const directSha = createHash("sha256").update(direct.bytes).digest("hex");
      const directMetadata = {
        "artifact-id": direct.artifactId,
        "generation-key": direct.generationKey,
        sha256: directSha,
      };
      const directRequest = () => createProductionObjectStoragePutIfAbsentRequest({
        objectKey: direct.objectKey,
        body: Readable.from([direct.bytes]),
        mimeType: direct.mimeType,
        sizeBytes: direct.bytes.byteLength,
        sha256: directSha,
        metadata: directMetadata,
      });
      assert.equal((await storage.putIfAbsent(directRequest())).outcome, "CREATED");
      assert.equal((await storage.putIfAbsent(directRequest())).outcome, "ALREADY_EXISTS");
      const expectedDirect = {
        objectKey: direct.objectKey,
        mimeType: direct.mimeType,
        sizeBytes: direct.bytes.byteLength,
        sha256: directSha,
        artifactId: direct.artifactId,
        generationKey: direct.generationKey,
      };
      const verifiedDirect = await storage.verifyObject(expectedDirect);
      const range = await storage.downloadVerified(expectedDirect, { start: 1, end: 4 });
      assert.deepEqual(await range.toArray().then(chunks => Buffer.concat(chunks)), direct.bytes.subarray(1,5));
      assert.deepEqual(verifiedDirect.metadata, directMetadata);
      const chunks: Buffer[] = [];
      for await (const chunk of await storage.download(direct.objectKey)) chunks.push(Buffer.from(chunk));
      assert.deepEqual(Buffer.concat(chunks), direct.bytes);
      await assert.rejects(
        storage.putIfAbsent(createProductionObjectStoragePutIfAbsentRequest({
          objectKey: direct.objectKey,
          body: Readable.from([Buffer.from("divergent")]),
          mimeType: direct.mimeType,
          sizeBytes: 9,
          sha256: createHash("sha256").update("divergent").digest("hex"),
          metadata: {
            ...directMetadata,
            sha256: createHash("sha256").update("divergent").digest("hex"),
          },
        })),
        (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_COLLISION",
      );
    }

    const divergentFixture = await writeLargeFixture(divergentPath, 0x41);
    assert.equal(divergentFixture.sizeBytes, fixture.sizeBytes);
    assert.notEqual(divergentFixture.sha256, fixture.sha256);
    await harnessClient.send(new PutObjectCommand({
      Bucket: config.bucket,
      Key: `${keyPrefix}/${objectKey}`,
      Body: createReadStream(divergentPath),
      ContentLength: fixture.sizeBytes,
      ContentType: "application/octet-stream",
      Metadata: metadata,
    }));
    await assert.rejects(
      storage.putIfAbsent(
        createProductionObjectStoragePutIfAbsentRequest({
          objectKey,
          body: createReadStream(sourcePath),
          mimeType: "application/octet-stream",
          sizeBytes: fixture.sizeBytes,
          sha256: fixture.sha256,
          metadata,
        }),
      ),
      (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_COLLISION",
    );

    await assert.rejects(
      storage.putIfAbsent(
        createProductionObjectStoragePutIfAbsentRequest({
          objectKey,
          body: createReadStream(sourcePath),
          mimeType: "application/octet-stream",
          sizeBytes: fixture.sizeBytes,
          sha256: "a".repeat(64),
          metadata: { ...metadata, sha256: "a".repeat(64) },
        }),
      ),
      (error: unknown) => error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_COLLISION",
    );

    for (const direct of directObjects) await storage.delete(direct.objectKey);
    await storage.delete(objectKey);
    assert.deepEqual(await storage.head(objectKey), { exists: false });
  }
  finally {
    await rm(fixtureDirectory, { recursive: true, force: true });
    harnessClient.destroy();
    runtimeClient.destroy();
    writeProbeClient.destroy();
  }
});
