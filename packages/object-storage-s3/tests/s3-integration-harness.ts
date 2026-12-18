import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export interface SafeS3IntegrationEnvironment {
  readonly endpoint: string;
  readonly bucket: string;
  readonly runtimeKeyPrefixRoot: string;
}

function required(
  environment: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = environment[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing ${name} for S3 integration validation.`);
  }
  return value;
}

export function assertSafeS3IntegrationEnvironment(
  environment: NodeJS.ProcessEnv,
): SafeS3IntegrationEnvironment {
  if (environment.MEDIAPILOT_INTEGRATION_TESTS !== "1") {
    throw new Error("MEDIAPILOT_INTEGRATION_TESTS=1 is required.");
  }
  if (environment.MEDIAPILOT_S3_INTEGRATION_TESTS !== "1") {
    throw new Error("MEDIAPILOT_S3_INTEGRATION_TESTS=1 is required.");
  }
  if (environment.NODE_ENV === "production") {
    throw new Error("S3 integration validation refuses NODE_ENV=production.");
  }

  const endpoint = required(environment, "MEDIAPILOT_S3_ENDPOINT");
  const bucket = required(environment, "MEDIAPILOT_S3_BUCKET");
  const runtimeKeyPrefixRoot = required(environment, "MEDIAPILOT_S3_TEST_KEY_PREFIX_ROOT");
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  }
  catch {
    throw new Error("S3 integration endpoint must be a valid URL.");
  }
  const loopback = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]";
  if (
    !loopback ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("S3 integration endpoint must be a credential-free loopback URL.");
  }
  if (!bucket.toLowerCase().includes("test")) {
    throw new Error("S3 integration bucket name must explicitly contain test.");
  }
  if (
    !/^[a-z0-9][a-z0-9._/-]{0,127}$/u.test(runtimeKeyPrefixRoot) ||
    runtimeKeyPrefixRoot.endsWith("/") ||
    runtimeKeyPrefixRoot.includes("..") ||
    runtimeKeyPrefixRoot.includes("//")
  ) {
    throw new Error("S3 integration runtime key prefix root is invalid.");
  }
  return Object.freeze({ endpoint: parsed.origin, bucket, runtimeKeyPrefixRoot });
}

function status(error: unknown): number | undefined {
  if (error !== null && typeof error === "object" && "$metadata" in error) {
    const metadata = (error as { readonly $metadata?: unknown }).$metadata;
    if (metadata !== null && typeof metadata === "object") {
      const value = (metadata as { readonly httpStatusCode?: unknown }).httpStatusCode;
      return typeof value === "number" ? value : undefined;
    }
  }
  return undefined;
}

function name(error: unknown): string | undefined {
  if (error !== null && typeof error === "object" && "name" in error) {
    const value = (error as { readonly name?: unknown }).name;
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

export async function ensureTestBucket(
  client: Pick<S3Client, "send">,
  bucket: string,
): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return;
  }
  catch (error) {
    const explicitlyAbsent = status(error) === 404 ||
      name(error) === "NotFound" ||
      name(error) === "NoSuchBucket";
    if (!explicitlyAbsent) throw error;
  }
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
}

export async function ensureTestBucketFromEnvironment(
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  const safe = assertSafeS3IntegrationEnvironment(environment);
  const client = new S3Client({
    endpoint: safe.endpoint,
    region: required(environment, "MEDIAPILOT_S3_REGION"),
    forcePathStyle: environment.MEDIAPILOT_S3_FORCE_PATH_STYLE === "1",
    credentials: {
      accessKeyId: required(environment, "MEDIAPILOT_S3_ADMIN_ACCESS_KEY_ID"),
      secretAccessKey: required(environment, "MEDIAPILOT_S3_ADMIN_SECRET_ACCESS_KEY"),
    },
    maxAttempts: 1,
  });
  try {
    await ensureTestBucket(client, safe.bucket);
  } finally {
    client.destroy();
  }
}
