import {
  StepExecutionError,
  type YoutubeAccessTokenKeyRingConfig,
  type YoutubePrivateResumableUploadResult,
} from "@mediapilot/application";
import { createDatabasePool } from "@mediapilot/db";
import {
  S3ProductionObjectStorage,
  createS3ProductionObjectStorageConfig,
} from "@mediapilot/object-storage-s3";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createYoutubePrivateResumableUpload } from "../youtube/youtube-private-resumable-upload-composition.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,128}$/u;
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_KEY_RING_LENGTH = 8_192;
const FAILURE_MESSAGE = "YouTube private upload command failed.";
const CONFIGURATION_FAILURE_MESSAGE =
  "YouTube private upload command configuration is invalid.";

type Environment = Readonly<Record<string, string | undefined>>;

export interface YoutubePrivateUploadCommandConfig {
  readonly databaseUrl: string;
  readonly temporaryRoot: string;
  readonly tokenKeyRing: YoutubeAccessTokenKeyRingConfig;
  readonly s3: Readonly<{
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
    keyPrefix: string | undefined;
  }>;
}

interface YoutubePrivateUploadCommandInput {
  readonly recoverUndispatchedInitialization?: true;
  readonly stepRunId: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly platformConnectionId: string;
  readonly signal: AbortSignal;
}

export interface YoutubePrivateUploadCommandRuntime {
  execute(
    input: YoutubePrivateUploadCommandInput,
  ): Promise<YoutubePrivateResumableUploadResult>;
  close(): Promise<void>;
}

export type YoutubePrivateUploadCommandOutput =
  | YoutubePrivateResumableUploadResult
  | Readonly<{
      status: "FAILED";
      error: Readonly<{
        code: string;
        message: typeof FAILURE_MESSAGE;
      }>;
    }>;

class YoutubePrivateUploadCommandError extends Error {
  public constructor(
    public readonly code: string,
    message = FAILURE_MESSAGE,
  ) {
    super(message);
    this.name = "YoutubePrivateUploadCommandError";
  }
}

function required(
  environment: Environment,
  name: string,
  maximum = 4_096,
): string {
  const value = environment[name];
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value
  ) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
      CONFIGURATION_FAILURE_MESSAGE,
    );
  }
  return value;
}

function optional(
  environment: Environment,
  name: string,
  maximum = 4_096,
): string | undefined {
  const value = environment[name];
  if (value === undefined || value === "") return undefined;
  if (
    value.length > maximum ||
    value.trim() === "" ||
    value.trim() !== value
  ) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
    );
  }
  return value;
}

function boolean(environment: Environment, name: string): boolean {
  const value = required(environment, name, 5);
  if (value === "true") return true;
  if (value === "false") return false;
  throw new YoutubePrivateUploadCommandError(
    "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
  );
}

function absolutePath(environment: Environment, name: string): string {
  const value = required(environment, name, 1_024);
  if (!isAbsolute(value) || resolve(value) !== value) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
    );
  }
  return value;
}

export function loadYoutubeTokenKeyRingConfig(environment: Environment): YoutubeAccessTokenKeyRingConfig {
  const activeKeyVersion = required(
    environment,
    "MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION",
    64,
  );
  const rawKeys = required(
    environment,
    "MEDIAPILOT_YOUTUBE_TOKEN_KEYS",
    MAX_KEY_RING_LENGTH,
  );
  if (
    !KEY_VERSION_PATTERN.test(activeKeyVersion) ||
    UNSAFE_OBJECT_KEYS.has(activeKeyVersion)
  ) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
    );
  }
  if (
    parsed === null ||
    Array.isArray(parsed) ||
    typeof parsed !== "object" ||
    Object.getPrototypeOf(parsed) !== Object.prototype
  ) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
    );
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 8) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
    );
  }
  const keys: Record<string, string> = {};
  for (const [version, encoded] of entries) {
    if (
      !KEY_VERSION_PATTERN.test(version) ||
      UNSAFE_OBJECT_KEYS.has(version) ||
      typeof encoded !== "string" ||
      !BASE64URL_PATTERN.test(encoded)
    ) {
      throw new YoutubePrivateUploadCommandError(
        "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
      );
    }
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.length !== 32 || decoded.toString("base64url") !== encoded) {
      throw new YoutubePrivateUploadCommandError(
        "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
      );
    }
    keys[version] = encoded;
  }
  if (keys[activeKeyVersion] === undefined) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
    );
  }
  return Object.freeze({
    activeKeyVersion,
    keys: Object.freeze(keys),
  });
}

export function loadYoutubePrivateUploadCommandConfig(
  environment: Environment,
): YoutubePrivateUploadCommandConfig {
  try {
    return Object.freeze({
      databaseUrl: required(environment, "DATABASE_URL"),
      temporaryRoot: absolutePath(environment, "MEDIAPILOT_MEDIA_TEMP_ROOT"),
      tokenKeyRing: loadYoutubeTokenKeyRingConfig(environment),
      s3: Object.freeze({
        endpoint: required(environment, "MEDIAPILOT_S3_ENDPOINT", 2_048),
        region: required(environment, "MEDIAPILOT_S3_REGION", 63),
        bucket: required(environment, "MEDIAPILOT_S3_BUCKET", 63),
        accessKeyId: required(environment, "MEDIAPILOT_S3_ACCESS_KEY_ID", 256),
        secretAccessKey: required(environment, "MEDIAPILOT_S3_SECRET_ACCESS_KEY"),
        forcePathStyle: boolean(environment, "MEDIAPILOT_S3_FORCE_PATH_STYLE"),
        keyPrefix: optional(environment, "MEDIAPILOT_S3_KEY_PREFIX", 1_024),
      }),
    });
  } catch {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_CONFIG_INVALID",
      CONFIGURATION_FAILURE_MESSAGE,
    );
  }
}

function parseCommandInput(
  arguments_: readonly string[],
  signal: AbortSignal,
): YoutubePrivateUploadCommandInput {
  const recover = arguments_.length === 5 && arguments_[4] === "--recover-undispatched";
  if (
    (!recover && arguments_.length !== 4) ||
    arguments_.slice(0,4).some((value) => !UUID_PATTERN.test(value))
  ) {
    throw new YoutubePrivateUploadCommandError(
      "YOUTUBE_UPLOAD_COMMAND_INPUT_INVALID",
    );
  }
  return Object.freeze({
    stepRunId: arguments_[0]!,
    workspaceId: arguments_[1]!,
    productionRunId: arguments_[2]!,
    platformConnectionId: arguments_[3]!,
    ...(recover ? {recoverUndispatchedInitialization:true as const} : {}),
    signal,
  });
}

function failure(error: unknown): YoutubePrivateUploadCommandOutput {
  const code = error instanceof YoutubePrivateUploadCommandError
    ? error.code
    : error instanceof StepExecutionError && SAFE_ERROR_CODE_PATTERN.test(error.code)
      ? error.code
      : "YOUTUBE_UPLOAD_COMMAND_FAILED";
  return Object.freeze({
    status: "FAILED",
    error: Object.freeze({ code, message: FAILURE_MESSAGE }),
  });
}

async function createRuntime(
  config: YoutubePrivateUploadCommandConfig,
): Promise<YoutubePrivateUploadCommandRuntime> {
  const pool = createDatabasePool({
    connectionString: config.databaseUrl,
    maxConnections: 2,
  });
  try {
    const storage = new S3ProductionObjectStorage({
      config: createS3ProductionObjectStorageConfig(config.s3),
    });
    const upload = createYoutubePrivateResumableUpload({
      pool,
      storage,
      tokenKeyRing: config.tokenKeyRing,
      temporaryRoot: config.temporaryRoot,
    });
    return Object.freeze({
      execute(input: YoutubePrivateUploadCommandInput) {
        return upload.execute(input);
      },
      async close() {
        await pool.end();
      },
    });
  } catch (error) {
    await pool.end();
    throw error;
  }
}

export async function runYoutubePrivateUploadCommand(
  arguments_: readonly string[],
  dependencies: Readonly<{
    environment: Environment;
    signal: AbortSignal;
    createRuntime: (
      config: YoutubePrivateUploadCommandConfig,
    ) => YoutubePrivateUploadCommandRuntime | Promise<YoutubePrivateUploadCommandRuntime>;
  }>,
): Promise<YoutubePrivateUploadCommandOutput> {
  let runtime: YoutubePrivateUploadCommandRuntime | undefined;
  let output: YoutubePrivateUploadCommandOutput;
  try {
    const input = parseCommandInput(arguments_, dependencies.signal);
    const config = loadYoutubePrivateUploadCommandConfig(dependencies.environment);
    runtime = await dependencies.createRuntime(config);
    output = await runtime.execute(input);
  } catch (error) {
    output = failure(error);
  }

  if (runtime !== undefined) {
    try {
      await runtime.close();
    } catch (error) {
      if (output.status === "COMPLETED") output = failure(error);
    }
  }
  return output;
}

async function main(): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    const output = await runYoutubePrivateUploadCommand(
      process.argv.slice(2),
      {
        environment: process.env,
        signal: controller.signal,
        createRuntime,
      },
    );
    const serialized = `${JSON.stringify(output)}\n`;
    if (output.status === "COMPLETED") {
      process.stdout.write(serialized);
    } else {
      process.stderr.write(serialized);
      process.exitCode = 1;
    }
  } finally {
    process.removeListener("SIGINT", abort);
    process.removeListener("SIGTERM", abort);
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
