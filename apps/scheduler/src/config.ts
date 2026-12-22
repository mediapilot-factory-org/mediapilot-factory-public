import { resolveS11UploadWorkflowAuthority } from "@mediapilot/application";
import { createPublicKey } from "node:crypto";
import {
  hostname,
} from "node:os";
import {
  loadProductionRuntimeConfig,
  type ProductionRuntimeConfig,
} from "./production-runtime-config.js";
import {
  PRE_S11_MEASURED_ADMISSION_CEILING,
} from "./bullmq/bullmq-step-job-recovery.publisher.js";

export interface SchedulerConfig {
  academyRuntime?: AcademyRuntimeConfig;
  s11PrivateWorkflowEnabled: boolean;
  s11UploadWorkflowVersion?: 1 | 2;
  databaseUrl: string;
  redisUrl: string;
  relayId: string;
  batchSize: number;
  lockDurationMs: number;
  retryDelayMs: number;
  pollIntervalMs: number;
  recoveryBatchSize: number;
  recoveryPollIntervalMs: number;
  preS11QueueAdmissionLimit: number;
  kickoffRecoveryBatchSize: number;
  kickoffRecoveryPollIntervalMs: number;
  kickoffConsumerConcurrency: number;
  productionBootstrapBatchSize: number;
  productionBootstrapPollIntervalMs: number;
  dagProgressionBatchSize: number;
  dagProgressionPollIntervalMs: number;
  preS11StepWorkerEnabled: boolean;
  preS11StepWorkerConcurrency: number;
  preS11StepWorkerId: string | undefined;
  telemetryPollIntervalMs: number;
  directImageInspectionEnabled: boolean;
  directVideoInspectionEnabled: boolean;
  directImageInspectionBatchSize: number;
  directImageInspectionPollIntervalMs: number;
  clamAvHost: string | undefined;
  clamAvPort: number;
  productionRuntime: ProductionRuntimeConfig;
}

export interface AcademyRuntimeConfig {
  readonly publicKey: string;
  readonly vpsPublicKey: string;
  readonly repositorySha: string;
}

/** Activation is explicit and requires two independent public trust roots. */
export function loadAcademyRuntimeConfig(env: NodeJS.ProcessEnv): AcademyRuntimeConfig | undefined {
  if (!parseSchedulerBooleanEnvironmentFlag("MEDIAPILOT_ACADEMY_RUNTIME_ENABLED",env.MEDIAPILOT_ACADEMY_RUNTIME_ENABLED)) return undefined;
  const publicKey=env.MEDIAPILOT_ACADEMY_CODEX_CLOUD_PUBLIC_KEY;
  const vpsPublicKey=env.MEDIAPILOT_ACADEMY_CODEX_VPS_PUBLIC_KEY;
  const repositorySha=env.MEDIAPILOT_ACADEMY_REPOSITORY_SHA;
  if(!publicKey?.startsWith("-----BEGIN PUBLIC KEY-----") || !vpsPublicKey?.startsWith("-----BEGIN PUBLIC KEY-----") ||
     !repositorySha || !/^[a-f0-9]{40}$/u.test(repositorySha)) throw new Error("ACADEMY_RUNTIME_TRUST_CONFIGURATION_INVALID");
  const cloud=createPublicKey(publicKey),vps=createPublicKey(vpsPublicKey);
  if(cloud.asymmetricKeyType!=="ed25519"||vps.asymmetricKeyType!=="ed25519"||
     cloud.export({format:"der",type:"spki"}).equals(vps.export({format:"der",type:"spki"}))) {
    throw new Error("ACADEMY_RUNTIME_TRUST_CONFIGURATION_INVALID");
  }
  return {publicKey,vpsPublicKey,repositorySha};
}

function readRequiredEnvironment(
  name: string,
): string {
  const value = process.env[name];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(
      `${name} is required`,
    );
  }

  return value;
}

function readPositiveInteger(
  name: string,
  defaultValue: number,
  maximum?: number,
): number {
  const rawValue =
    process.env[name];

  if (rawValue === undefined) {
    return defaultValue;
  }

  const value =
    Number(rawValue);

  if (
    !Number.isInteger(value) ||
    value < 1 ||
    (
      maximum !== undefined &&
      value > maximum
    )
  ) {
    throw new Error(
      maximum === undefined
        ? `${name} must be a positive integer`
        : `${name} must be an integer between 1 and ${maximum}`,
    );
  }

  return value;
}

function readOptionalNonBlank(
  name: string,
): string | undefined {
  const value = process.env[name];

  if (value === undefined) {
    return undefined;
  }

  if (value.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }

  return value;
}

export function parseSchedulerBooleanEnvironmentFlag(
  name: string,
  value: string | undefined,
  defaultValue = false,
): boolean {
  if (value === undefined) return defaultValue;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be exactly true or false`);
}

export function loadSchedulerConfig(): SchedulerConfig {
  const academyRuntime=loadAcademyRuntimeConfig(process.env);
  const selectedS11 = resolveS11UploadWorkflowAuthority(process.env.MEDIAPILOT_S11_UPLOAD_WORKFLOW_VERSION);
  const preS11StepWorkerEnabled = true;
  const directImageInspectionEnabled = parseSchedulerBooleanEnvironmentFlag(
    "MEDIAPILOT_DIRECT_IMAGE_INSPECTION_ENABLED",
    process.env.MEDIAPILOT_DIRECT_IMAGE_INSPECTION_ENABLED,
  );
  const directVideoInspectionEnabled = parseSchedulerBooleanEnvironmentFlag(
    "MEDIAPILOT_DIRECT_VIDEO_INSPECTION_ENABLED",
    process.env.MEDIAPILOT_DIRECT_VIDEO_INSPECTION_ENABLED,
  );
  if (directVideoInspectionEnabled && !directImageInspectionEnabled) {
    throw new Error("MEDIAPILOT_DIRECT_VIDEO_INSPECTION_ENABLED requires the existing quarantine inspection worker.");
  }
  const preS11StepWorkerId = readOptionalNonBlank(
    "MEDIAPILOT_PRE_S11_STEP_WORKER_ID",
  ) ?? `${hostname()}:${process.pid}:pre-s11`;

  return {
    ...(academyRuntime?{academyRuntime}:{}),
    s11UploadWorkflowVersion: selectedS11.version === 2 ? 2 : 1,
    s11PrivateWorkflowEnabled: parseSchedulerBooleanEnvironmentFlag("MEDIAPILOT_S11_PRIVATE_WORKFLOW_ENABLED", process.env.MEDIAPILOT_S11_PRIVATE_WORKFLOW_ENABLED),
    databaseUrl:
      readRequiredEnvironment(
        "DATABASE_URL",
      ),

    redisUrl:
      readRequiredEnvironment(
        "REDIS_URL",
      ),

    relayId:
      process.env.MEDIAPILOT_RELAY_ID ??
      `${hostname()}:${process.pid}`,

    batchSize:
      readPositiveInteger(
        "MEDIAPILOT_OUTBOX_BATCH_SIZE",
        50,
        1000,
      ),

    lockDurationMs:
      readPositiveInteger(
        "MEDIAPILOT_OUTBOX_LOCK_DURATION_MS",
        60_000,
      ),

    retryDelayMs:
      readPositiveInteger(
        "MEDIAPILOT_OUTBOX_RETRY_DELAY_MS",
        5_000,
      ),

    pollIntervalMs:
      readPositiveInteger(
        "MEDIAPILOT_OUTBOX_POLL_INTERVAL_MS",
        1_000,
      ),

    recoveryBatchSize:
      readPositiveInteger(
        "MEDIAPILOT_STEP_RECOVERY_BATCH_SIZE",
        50,
        1000,
      ),

    recoveryPollIntervalMs:
      readPositiveInteger(
        "MEDIAPILOT_STEP_RECOVERY_POLL_INTERVAL_MS",
        5_000,
      ),

    preS11QueueAdmissionLimit:
      readPositiveInteger(
        "MEDIAPILOT_PRE_S11_QUEUE_ADMISSION_LIMIT",
        PRE_S11_MEASURED_ADMISSION_CEILING,
        PRE_S11_MEASURED_ADMISSION_CEILING,
      ),

    kickoffRecoveryBatchSize:
      readPositiveInteger(
        "MEDIAPILOT_KICKOFF_RECOVERY_BATCH_SIZE",
        50,
        1000,
      ),

    kickoffRecoveryPollIntervalMs:
      readPositiveInteger(
        "MEDIAPILOT_KICKOFF_RECOVERY_POLL_INTERVAL_MS",
        5_000,
      ),

    kickoffConsumerConcurrency:
      readPositiveInteger(
        "MEDIAPILOT_KICKOFF_CONSUMER_CONCURRENCY",
        4,
        100,
      ),

    productionBootstrapBatchSize:
      readPositiveInteger(
        "MEDIAPILOT_PRODUCTION_BOOTSTRAP_BATCH_SIZE",
        25,
        1000,
      ),

    productionBootstrapPollIntervalMs:
      readPositiveInteger(
        "MEDIAPILOT_PRODUCTION_BOOTSTRAP_POLL_INTERVAL_MS",
        5_000,
      ),

    dagProgressionBatchSize:
      readPositiveInteger(
        "MEDIAPILOT_DAG_PROGRESSION_BATCH_SIZE",
        50,
        1000,
      ),

    dagProgressionPollIntervalMs:
      readPositiveInteger(
        "MEDIAPILOT_DAG_PROGRESSION_POLL_INTERVAL_MS",
        2_000,
      ),

    preS11StepWorkerEnabled,

    preS11StepWorkerConcurrency:
      readPositiveInteger(
        "MEDIAPILOT_PRE_S11_STEP_WORKER_CONCURRENCY",
        2,
        100,
      ),

    preS11StepWorkerId,

    telemetryPollIntervalMs:
      readPositiveInteger(
        "MEDIAPILOT_TELEMETRY_POLL_INTERVAL_MS",
        1_000,
        60_000,
      ),

    directImageInspectionEnabled:
      directImageInspectionEnabled,

    directVideoInspectionEnabled,

    directImageInspectionBatchSize:
      readPositiveInteger("MEDIAPILOT_DIRECT_IMAGE_INSPECTION_BATCH_SIZE", 2, 10),

    directImageInspectionPollIntervalMs:
      readPositiveInteger("MEDIAPILOT_DIRECT_IMAGE_INSPECTION_POLL_INTERVAL_MS", 2_000, 60_000),

    clamAvHost:
      directImageInspectionEnabled
        ? readRequiredEnvironment("MEDIAPILOT_CLAMAV_HOST")
        : undefined,

    clamAvPort:
      readPositiveInteger("MEDIAPILOT_CLAMAV_PORT", 3310, 65_535),

    productionRuntime: loadProductionRuntimeConfig(),
  };
}
