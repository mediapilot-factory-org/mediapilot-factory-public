import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type HeadObjectCommandOutput,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import {
  createProductionObjectStoragePutIfAbsentRequest,
  normalizeObjectStorageKey,
  objectStorageObjectMatches,
  type ObjectStorageHeadResult,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentResult,
  type ProductionObjectStorage,
  type ProductionObjectStoragePutIfAbsentRequest,
} from "@mediapilot/application";

const sha256Pattern = /^[0-9a-f]{64}$/u;
const mimeTypePattern = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/u;
const bucketPattern = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;
const regionPattern = /^[a-z][a-z0-9-]{0,62}$/u;
const credentialIdPattern = /^[A-Za-z0-9._-]{3,256}$/u;
const metadataValuePattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
type ExpectedStorageObject = Parameters<ProductionObjectStorage["verifyObject"]>[0];
type StorageRange = Readonly<{ start: number; end: number }>;

export const s3ProductionObjectStorageErrorCodes = Object.freeze([
  "S3_CONFIG_INVALID",
  "S3_OBJECT_ABSENT",
  "S3_OBJECT_COLLISION",
  "S3_OBJECT_METADATA_INCOMPATIBLE",
  "S3_OBJECT_INTEGRITY_MISMATCH",
  "S3_OBJECT_KEY_INVALID",
  "S3_PROVIDER_REJECTED",
] as const);

export type S3ProductionObjectStorageErrorCode =
  (typeof s3ProductionObjectStorageErrorCodes)[number];

export class S3ProductionObjectStorageError extends Error {
  public readonly code: S3ProductionObjectStorageErrorCode;

  public constructor(
    code: S3ProductionObjectStorageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "S3ProductionObjectStorageError";
    this.code = code;
  }
}

export interface S3ProductionObjectStorageConfig {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
  readonly keyPrefix: string | null;
}

export interface S3ProductionObjectStorageOptions {
  readonly config: S3ProductionObjectStorageConfig;
  readonly client?: S3Client;
}

function invalidConfiguration(message: string): never {
  throw new S3ProductionObjectStorageError(
    "S3_CONFIG_INVALID",
    message,
  );
}

function boundedText(
  value: unknown,
  name: string,
  maximum: number,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return invalidConfiguration(`${name} is invalid.`);
  }

  return value;
}

function normalizeEndpoint(value: unknown): string {
  const endpoint = boundedText(value, "endpoint", 2_048);
  let parsed: URL;

  try {
    parsed = new URL(endpoint);
  }
  catch {
    return invalidConfiguration("endpoint must be an absolute URL.");
  }

  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.hostname.length === 0 ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.pathname !== "" && parsed.pathname !== "/")
  ) {
    return invalidConfiguration("endpoint must be a credential-free origin.");
  }

  const loopbackHost = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol === "http:" && !loopbackHost) {
    return invalidConfiguration("HTTP endpoints are restricted to loopback test infrastructure.");
  }

  return parsed.origin;
}

function normalizePrefix(value: unknown): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }

  try {
    return normalizeObjectStorageKey(value);
  }
  catch {
    return invalidConfiguration("keyPrefix is invalid.");
  }
}

/** Validates configuration without ever rendering credentials in an error. */
export function createS3ProductionObjectStorageConfig(
  input: Readonly<{
    readonly endpoint: unknown;
    readonly region: unknown;
    readonly bucket: unknown;
    readonly accessKeyId: unknown;
    readonly secretAccessKey: unknown;
    readonly forcePathStyle?: unknown;
    readonly keyPrefix?: unknown;
  }>,
): S3ProductionObjectStorageConfig {
  const region = boundedText(input.region, "region", 63);
  const bucket = boundedText(input.bucket, "bucket", 63);
  const accessKeyId = boundedText(input.accessKeyId, "accessKeyId", 256);
  const secretAccessKey = boundedText(
    input.secretAccessKey,
    "secretAccessKey",
    1_024,
  );

  if (!regionPattern.test(region)) {
    return invalidConfiguration("region is invalid.");
  }

  if (!bucketPattern.test(bucket) || bucket.includes("..")) {
    return invalidConfiguration("bucket is invalid.");
  }

  if (!credentialIdPattern.test(accessKeyId)) {
    return invalidConfiguration("accessKeyId is invalid.");
  }

  if (typeof input.forcePathStyle !== "undefined" && typeof input.forcePathStyle !== "boolean") {
    return invalidConfiguration("forcePathStyle must be boolean.");
  }

  return Object.freeze({
    endpoint: normalizeEndpoint(input.endpoint),
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle: input.forcePathStyle === true,
    keyPrefix: normalizePrefix(input.keyPrefix),
  });
}

function providerStatus(error: unknown): number | undefined {
  if (
    error !== null &&
    typeof error === "object" &&
    "$metadata" in error
  ) {
    const metadata = (error as { readonly $metadata?: unknown }).$metadata;
    if (
      metadata !== null &&
      typeof metadata === "object" &&
      typeof (metadata as { readonly httpStatusCode?: unknown }).httpStatusCode === "number"
    ) {
      return (metadata as { readonly httpStatusCode: number }).httpStatusCode;
    }
  }

  return undefined;
}

function providerName(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "name" in error) {
    const name = (error as { readonly name?: unknown }).name;
    return typeof name === "string" ? name : undefined;
  }

  return undefined;
}

function isAbsentProviderError(error: unknown): boolean {
  const name = providerName(error);
  return providerStatus(error) === 404 || name === "NotFound" || name === "NoSuchKey";
}

function isPreconditionError(error: unknown): boolean {
  return providerStatus(error) === 412 || providerName(error) === "PreconditionFailed";
}

function providerFailure(): S3ProductionObjectStorageError {
  return new S3ProductionObjectStorageError(
    "S3_PROVIDER_REJECTED",
    "The object-storage provider rejected the operation.",
  );
}

function resolvedKey(
  config: S3ProductionObjectStorageConfig,
  objectKey: string,
): string {
  const canonical = normalizeObjectStorageKey(objectKey);
  const resolved = config.keyPrefix === null
    ? canonical
    : `${config.keyPrefix}/${canonical}`;
  if (Buffer.byteLength(resolved, "utf8") > 1_024) {
    throw new S3ProductionObjectStorageError(
      "S3_OBJECT_KEY_INVALID",
      "The provider object key exceeds the S3 limit after prefixing.",
    );
  }
  return resolved;
}

export function createS3ProductionObjectStorageClient(
  config: S3ProductionObjectStorageConfig,
): S3Client {
  const clientConfig: S3ClientConfig = {
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  };
  return new S3Client(clientConfig);
}

function strictObject(
  objectKey: string,
  response: HeadObjectCommandOutput,
): ObjectStorageObject {
  const sizeBytes = response.ContentLength;
  const mimeType = response.ContentType;
  const metadata = response.Metadata;
  const sha256 = metadata?.sha256;
  const artifactId = metadata?.["artifact-id"];
  const generationKey = metadata?.["generation-key"];
  const metadataKeys = metadata === undefined
    ? []
    : Object.keys(metadata).sort();

  if (
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    typeof mimeType !== "string" ||
    !mimeTypePattern.test(mimeType) ||
    typeof sha256 !== "string" ||
    !sha256Pattern.test(sha256) ||
    typeof artifactId !== "string" ||
    !metadataValuePattern.test(artifactId) ||
    typeof generationKey !== "string" ||
    !metadataValuePattern.test(generationKey) ||
    metadataKeys.length !== 3 ||
    metadataKeys[0] !== "artifact-id" ||
    metadataKeys[1] !== "generation-key" ||
    metadataKeys[2] !== "sha256"
  ) {
    throw new S3ProductionObjectStorageError(
      "S3_OBJECT_METADATA_INCOMPATIBLE",
      "The stored object metadata is incompatible with the durable contract.",
    );
  }

  const verifiedSizeBytes = sizeBytes as number;

  return Object.freeze({
    objectKey,
    mimeType,
    sizeBytes: verifiedSizeBytes,
    sha256,
    metadata: Object.freeze({
      "artifact-id": artifactId,
      "generation-key": generationKey,
      sha256,
    }),
  });
}

class IntegrityTrackingStream extends Transform {
  public sizeBytes = 0;
  public sha256 = "";

  private readonly hash = createHash("sha256");

  public constructor(
    private readonly expectedSizeBytes: number,
    private readonly expectedSha256: string,
  ) {
    super();
  }

  public override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null, data?: Buffer) => void,
  ): void {
    if (!Buffer.isBuffer(chunk)) {
      callback(new S3ProductionObjectStorageError(
        "S3_OBJECT_INTEGRITY_MISMATCH",
        "The upload stream emitted a non-binary chunk.",
      ));
      return;
    }

    this.sizeBytes += chunk.byteLength;
    if (this.sizeBytes > this.expectedSizeBytes) {
      callback(new S3ProductionObjectStorageError(
        "S3_OBJECT_INTEGRITY_MISMATCH",
        "The upload stream exceeds its declared size.",
      ));
      return;
    }

    this.hash.update(chunk);
    callback(null, chunk);
  }

  public override _flush(
    callback: (error?: Error | null) => void,
  ): void {
    this.sha256 = this.hash.digest("hex");
    if (
      this.sizeBytes !== this.expectedSizeBytes ||
      this.sha256 !== this.expectedSha256
    ) {
      callback(new S3ProductionObjectStorageError(
        "S3_OBJECT_INTEGRITY_MISMATCH",
        "The upload stream does not match its declared integrity.",
      ));
      return;
    }

    callback();
  }
}

export class S3ProductionObjectStorage implements ProductionObjectStorage {
  private readonly client: S3Client;
  private clientInvariantValidation: Promise<void> | undefined;

  public constructor(
    private readonly options: S3ProductionObjectStorageOptions,
  ) {
    this.client = options.client ?? createS3ProductionObjectStorageClient(options.config);
  }

  public async head(objectKey: string): Promise<ObjectStorageHeadResult> {
    const revision = await this.readHead(objectKey);
    return revision === null
      ? Object.freeze({ exists: false })
      : Object.freeze({ exists: true, object: revision.object });
  }

  private async readHead(objectKey: string): Promise<{ object: ObjectStorageObject; etag: string | undefined } | null> {
    const canonical = normalizeObjectStorageKey(objectKey);
    try {
      await this.requireSafeClientInvariants();
      const response = await this.client.send(new HeadObjectCommand({
        Bucket: this.options.config.bucket,
        Key: resolvedKey(this.options.config, canonical),
      }));
      return { object: strictObject(canonical, response), etag: response.ETag };
    }
    catch (error) {
      if (error instanceof S3ProductionObjectStorageError) {
        throw error;
      }
      if (isAbsentProviderError(error)) {
        return null;
      }
      throw providerFailure();
    }
  }

  public async putIfAbsent(
    request: ProductionObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    const canonicalRequest = createProductionObjectStoragePutIfAbsentRequest({
      objectKey: request.objectKey,
      body: request.body,
      mimeType: request.mimeType,
      sizeBytes: request.sizeBytes,
      sha256: request.sha256,
      metadata: request.metadata,
    });
    let existing: ObjectStorageHeadResult;
    try {
      existing = await this.head(canonicalRequest.objectKey);
    }
    catch (error) {
      await disposeReadable(canonicalRequest.body);
      throw error;
    }
    if (existing.exists) {
      await disposeReadable(canonicalRequest.body);
      return this.existingResult(existing.object, canonicalRequest);
    }

    const tracker = new IntegrityTrackingStream(
      canonicalRequest.sizeBytes,
      canonicalRequest.sha256,
    );
    const streamTransfer = pipeline(canonicalRequest.body, tracker);
    const providerUpload = this.client.send(new PutObjectCommand({
        Bucket: this.options.config.bucket,
        Key: resolvedKey(this.options.config, canonicalRequest.objectKey),
        Body: tracker,
        ContentLength: canonicalRequest.sizeBytes,
        ContentType: canonicalRequest.mimeType,
        Metadata: canonicalRequest.metadata,
        IfNoneMatch: "*",
      }));

    try {
      await Promise.all([streamTransfer, providerUpload]);
    }
    catch (error) {
      await disposeReadable(tracker);
      await disposeReadable(canonicalRequest.body);
      const [streamResult, providerResult] = await Promise.allSettled([
        streamTransfer,
        providerUpload,
      ]);
      const streamError = streamResult.status === "rejected" ? streamResult.reason : undefined;
      const providerError = providerResult.status === "rejected" ? providerResult.reason : undefined;
      if (streamError instanceof S3ProductionObjectStorageError) {
        throw streamError;
      }
      if (isPreconditionError(providerError) || isPreconditionError(error)) {
        const reconciled = await this.head(canonicalRequest.objectKey);
        if (reconciled.exists) {
          return this.existingResult(reconciled.object, canonicalRequest);
        }
      }
      if (error instanceof S3ProductionObjectStorageError) {
        throw error;
      }
      throw providerFailure();
    }

    const object = await this.requireExactObject(canonicalRequest);
    return Object.freeze({ outcome: "CREATED", object });
  }

  public async download(objectKey: string): Promise<Readable> {
    const headed = await this.head(objectKey);
    if (!headed.exists) {
      throw new S3ProductionObjectStorageError(
        "S3_OBJECT_ABSENT",
        "The requested object is absent.",
      );
    }

    return this.getObjectStream(objectKey);
  }

  public async downloadVerified(expected: ExpectedStorageObject, range?: StorageRange): Promise<Readable> {
    if (range && (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
      range.start < 0 || range.end < range.start || range.end >= expected.sizeBytes)) {
      throw new S3ProductionObjectStorageError("S3_OBJECT_INTEGRITY_MISMATCH", "The requested object range is invalid.");
    }
    const revision = await this.readHead(expected.objectKey);
    const object = this.requireExpectedObject(revision?.object, expected);
    const etag = revision?.etag;
    if (etag === undefined || !/^"[^"\r\n]+"$/u.test(etag)) {
      throw new S3ProductionObjectStorageError("S3_OBJECT_INTEGRITY_MISMATCH", "The stored object has no usable revision tag.");
    }
    const version = { etag, sizeBytes: object.sizeBytes };
    await this.verifyStoredBytes(object.objectKey, object.sizeBytes, object.sha256, version);
    return this.getObjectStream(object.objectKey, version, range);
  }

  public async verifyObject(expected: ExpectedStorageObject): Promise<ObjectStorageObject> {
    const headed = await this.head(expected.objectKey);
    const object = this.requireExpectedObject(headed.exists ? headed.object : undefined, expected);
    await this.verifyStoredBytes(expected.objectKey, expected.sizeBytes, expected.sha256);
    return object;
  }

  private requireExpectedObject(object: ObjectStorageObject | undefined, expected: ExpectedStorageObject): ObjectStorageObject {
    if (object === undefined) {
      throw new S3ProductionObjectStorageError(
        "S3_OBJECT_ABSENT",
        "The object required for lifecycle promotion is absent.",
      );
    }

    if (
      object.mimeType !== expected.mimeType ||
      !objectStorageObjectMatches(object, expected)
    ) {
      throw new S3ProductionObjectStorageError(
        "S3_OBJECT_INTEGRITY_MISMATCH",
        "The stored object does not match the expected durable identity.",
      );
    }

    return object;
  }

  public async delete(objectKey: string): Promise<void> {
    const canonical = normalizeObjectStorageKey(objectKey);
    try {
      await this.requireSafeClientInvariants();
      await this.client.send(new DeleteObjectCommand({
        Bucket: this.options.config.bucket,
        Key: resolvedKey(this.options.config, canonical),
      }));
    }
    catch (error) {
      if (error instanceof S3ProductionObjectStorageError) throw error;
      throw providerFailure();
    }
  }

  private async requireExactObject(
    request: ProductionObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStorageObject> {
    const headed = await this.head(request.objectKey);
    if (!headed.exists) {
      throw new S3ProductionObjectStorageError(
        "S3_OBJECT_ABSENT",
        "The uploaded object is absent after provider acknowledgement.",
      );
    }
    await this.assertObjectIdentity(headed.object, request, "S3_OBJECT_INTEGRITY_MISMATCH");
    await this.verifyStoredBytes(request.objectKey, request.sizeBytes, request.sha256);
    return headed.object;
  }

  private async existingResult(
    object: ObjectStorageObject,
    request: ProductionObjectStoragePutIfAbsentRequest,
  ): Promise<ObjectStoragePutIfAbsentResult> {
    await this.assertObjectIdentity(object, request, "S3_OBJECT_COLLISION");
    try {
      await this.verifyStoredBytes(request.objectKey, request.sizeBytes, request.sha256);
    }
    catch (error) {
      if (error instanceof S3ProductionObjectStorageError && error.code === "S3_OBJECT_INTEGRITY_MISMATCH") {
        throw new S3ProductionObjectStorageError(
          "S3_OBJECT_COLLISION",
          "The object key metadata matches but its stored bytes differ.",
        );
      }
      throw error;
    }
    return Object.freeze({ outcome: "ALREADY_EXISTS", object });
  }

  private async assertObjectIdentity(
    object: ObjectStorageObject,
    request: ProductionObjectStoragePutIfAbsentRequest,
    code: "S3_OBJECT_COLLISION" | "S3_OBJECT_INTEGRITY_MISMATCH",
  ): Promise<void> {
    if (
      object.mimeType !== request.mimeType ||
      !objectStorageObjectMatches(object, {
        objectKey: request.objectKey,
        sizeBytes: request.sizeBytes,
        sha256: request.sha256,
        artifactId: request.metadata["artifact-id"] ?? "",
        generationKey: request.metadata["generation-key"] ?? "",
      })
    ) {
      throw new S3ProductionObjectStorageError(
        code,
        "The object key is already bound to different durable content.",
      );
    }
  }

  private async verifyStoredBytes(
    objectKey: string,
    expectedSizeBytes: number,
    expectedSha256: string,
    revision?: { etag: string; sizeBytes: number },
  ): Promise<void> {
    const stream = await this.getObjectStream(objectKey, revision);
    const hash = createHash("sha256");
    let sizeBytes = 0;
    try {
      for await (const chunk of stream) {
        if (!Buffer.isBuffer(chunk)) {
          throw new S3ProductionObjectStorageError(
            "S3_OBJECT_INTEGRITY_MISMATCH",
            "The download stream emitted a non-binary chunk.",
          );
        }
        sizeBytes += chunk.byteLength;
        if (sizeBytes > expectedSizeBytes) {
          throw new S3ProductionObjectStorageError(
            "S3_OBJECT_INTEGRITY_MISMATCH",
            "The downloaded object exceeds its declared size.",
          );
        }
        hash.update(chunk);
      }
    }
    catch (error) {
      await disposeReadable(stream);
      if (error instanceof S3ProductionObjectStorageError) throw error;
      throw providerFailure();
    }
    if (sizeBytes !== expectedSizeBytes || hash.digest("hex") !== expectedSha256) {
      throw new S3ProductionObjectStorageError(
        "S3_OBJECT_INTEGRITY_MISMATCH",
        "The downloaded object does not match its declared integrity.",
      );
    }
  }

  private async getObjectStream(objectKey: string, revision?: { etag: string; sizeBytes: number }, range?: StorageRange): Promise<Readable> {
    const canonical = normalizeObjectStorageKey(objectKey);
    try {
      await this.requireSafeClientInvariants();
      const response = await this.client.send(new GetObjectCommand({
        Bucket: this.options.config.bucket,
        Key: resolvedKey(this.options.config, canonical),
        ...(revision ? { IfMatch: revision.etag } : {}),
        ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
      }));
      if (!(response.Body instanceof Readable)) throw providerFailure();
      if (revision && (response.ETag !== revision.etag ||
        (range && response.ContentRange !== `bytes ${range.start}-${range.end}/${revision.sizeBytes}`))) {
        response.Body.destroy();
        throw new S3ProductionObjectStorageError("S3_OBJECT_INTEGRITY_MISMATCH", "The stored object changed before delivery.");
      }
      return response.Body;
    }
    catch (error) {
      if (error instanceof S3ProductionObjectStorageError) throw error;
      if (isAbsentProviderError(error)) {
        throw new S3ProductionObjectStorageError("S3_OBJECT_ABSENT", "The requested object is absent.");
      }
      if (revision && isPreconditionError(error)) {
        throw new S3ProductionObjectStorageError("S3_OBJECT_INTEGRITY_MISMATCH", "The stored object changed before delivery.");
      }
      throw providerFailure();
    }
  }

  private requireSafeClientInvariants(): Promise<void> {
    this.clientInvariantValidation ??= validateS3ClientInvariants(this.client);
    return this.clientInvariantValidation;
  }
}

async function validateS3ClientInvariants(client: S3Client): Promise<void> {
  let maxAttempts: number;
  let requestChecksumCalculation: string;
  try {
    [maxAttempts, requestChecksumCalculation] = await Promise.all([
      client.config.maxAttempts(),
      client.config.requestChecksumCalculation(),
    ]);
  }
  catch {
    return invalidConfiguration("The S3 client safety configuration cannot be resolved.");
  }

  if (maxAttempts !== 1 || requestChecksumCalculation !== "WHEN_REQUIRED") {
    return invalidConfiguration("The S3 client does not satisfy the required safety configuration.");
  }
}

async function disposeReadable(stream: Readable): Promise<void> {
  const completion = finished(stream).catch(() => undefined);
  if (!stream.destroyed) stream.destroy();
  await completion;
}
