import { loadAcademyDispatchModule } from "./recovery/academy-codex-dispatch-module.js";
import { readSchedulerScope, runAcademyTestScheduler } from "./operations/academy-test-scheduler.js";
import { RecoverS11PrivateProductionBootstraps, RecoverS11PrivateDagProgression, S11_PRIVATE_WORKFLOW_AUTHORITY, S11_UPLOAD_WORKFLOW_AUTHORITY_V2, resolveS11UploadWorkflowAuthority } from "@mediapilot/application";
import { PostgresS11PrivateDagProgressionRepository } from "@mediapilot/db";
import { createS11PrivateUploadRegistration } from "./youtube/s11-private-workflow-composition.js";
import { loadYoutubePrivateUploadCommandConfig, loadYoutubeTokenKeyRingConfig } from "./cli/youtube-private-upload.js";
import { createChannelPrivateTestRunner, runChannelPrivateTests } from "./youtube/channel-private-test-runner.js";
import {
  ReceiveStoryApprovedKickoff,
  RecoverPreS11DagProgression,
  RecoverAcademyPilotProgression,
  RecoverProductionBootstraps,
  RecoverStoryApprovedKickoffs,
  ReconstructStepJobs,
  RelayOutboxBatch,
  PRE_S11_STEP_QUEUE_NAME,
  PRE_S11_WORKFLOW_DEFINITION_ID,
  InspectDirectImageQuarantineBatch,
  ProductionAdmission,
  ProductionAdmissionError,
  assetCatalogMaximumVersionsV1,
  computeWorkflowContentHash,
} from "@mediapilot/application";
import {
  OUTBOX_QUEUE_NAME,
  type StepJobV1,
  type StoryApprovedV1Job,
} from "@mediapilot/contracts";
import {
  PostgresDurableDagProgressionRepository,
  PostgresAcademyPilotProgressionRepository,
  academyRuntimeMigrationNames,
  PostgresCodexCloudDispatchRepository,
  assertAcademyRuntimeMigrationLedger,
  PostgresOutboxRepository,
  PostgresProductionBootstrapRepository,
  PostgresStoryApprovedKickoffRepository,
  PostgresStepJobRecoveryRepository,
  PostgresStepWorkerRepository,
  PostgresDirectImageQuarantineRepository,
  PostgresAssetCatalogRepository,
  PostgresProductionAdmissionAuthorityReader,
  createDatabasePool,
} from "@mediapilot/db";
import {
  youtubeLongformPreS11WorkflowV2,
} from "@mediapilot/domain";
import {
  ClamAvClient,
  FfmpegClamAvDirectImageInspector,
  PinnedVideoFfmpegDockerRunner,
  videoFfmpegDockerContainerNamePrefixes,
} from "@mediapilot/video-ffmpeg";
import {
  Queue,
} from "bullmq";
import { execFile } from "node:child_process";

import {
  BullMqOutboxPublisher,
} from "./bullmq/bullmq-outbox.publisher.js";
import {
  BullMqStoryApprovedConsumer,
} from "./bullmq/bullmq-story-approved.consumer.js";
import {
  BullMqStepJobQueueRegistry,
  BullMqStepJobRecoveryPublisher,
} from "./bullmq/bullmq-step-job-recovery.publisher.js";
import {
  PostgresStepJobAdmissionCoordinator,
} from "./bullmq/postgres-step-job-admission-coordinator.js";
import {
  BullMqPreS11StepWorker,
  ExecuteStepJobFactory,
  StepJobHandlerRegistry,
  type StepJobHandlerRegistration,
} from "./bullmq/bullmq-pre-s11-step-worker.js";
import {
  createStepJobPublisherRedisConnection,
  createTelemetryRedisConnection,
  parseRedisConnection,
} from "./bullmq/redis-connection.js";
import {
  loadSchedulerConfig,
  parseSchedulerBooleanEnvironmentFlag,
} from "./config.js";
import {
  OutboxRelayRunner,
} from "./outbox/outbox-relay-runner.js";
import {
  PreS11DagProgressionRecoveryRunner,
} from "./recovery/pre-s11-dag-progression-recovery-runner.js";
import { createAcademyCodexDispatchIteration, type AuthenticatedAcademyDispatchController } from "./recovery/academy-codex-dispatch.js";
import { createCollectiveAcademyRecoveryExecutor } from "./recovery/academy-pilot-recovery-composition.js";
import { createCodexCloudAcademyPilotStepRegistry } from "./handlers/academy-pilot-handler-composition.js";
import {
  ProductionBootstrapRecoveryRunner,
} from "./recovery/production-bootstrap-recovery-runner.js";
import {
  StepJobRecoveryRunner,
} from "./recovery/step-job-recovery-runner.js";
import {
  StoryApprovedKickoffRecoveryRunner,
} from "./recovery/story-approved-kickoff-recovery-runner.js";
import {
  StoryApprovedKickoffProcessor,
} from "./story-approved/story-approved-kickoff.processor.js";
import {
  closeSchedulerResources,
} from "./shutdown/scheduler-shutdown.js";
import { createProductionRuntimeComposition } from "./production-runtime-composition.js";
import { RuntimeMetrics } from "./operations/runtime-metrics.js";
import {
  BullMqRuntimeQueueProbe,
  RuntimeTelemetrySampler,
} from "./operations/runtime-telemetry-sampler.js";
import {
  RuntimeReadiness,
  RuntimeReadinessServer,
} from "./operations/runtime-readiness-server.js";
import {
  RuntimeActivationGate,
  RuntimeActivationState,
} from "./operations/runtime-activation-gate.js";
import { checkProductionDockerRuntimeBoundary } from "./operations/docker-runtime-boundary-proof.js";
import { DirectImageInspectionRunner } from "./operations/direct-image-inspection-runner.js";
import {
  productionScriptPromptKey,
  productionScriptPromptVersionNumberV6,
} from "./handlers/production-script-prompt-authority.js";

async function commandReady(command: string, args: readonly string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile(
      command,
      [...args],
      { timeout: 10_000, maxBuffer: 16_384 },
      (error) => error ? reject(new Error(`${command} runtime is unavailable`)) : resolve(),
    );
  });
}

export async function runScheduler(options: {
  readonly academyDispatchController?: AuthenticatedAcademyDispatchController;
} = {}): Promise<void> {
  if (readSchedulerScope(process.env) === "ACADEMY_TEST") {
    if (options.academyDispatchController) throw new Error("ACADEMY_DISPATCH_CONTROLLER_CONFLICT");
    return runAcademyTestScheduler();
  }
  const dispatchEnabled = parseSchedulerBooleanEnvironmentFlag(
    "MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED", process.env.MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED,
  );
  const controller = dispatchEnabled ? options.academyDispatchController : undefined;
  const modulePath = dispatchEnabled ? process.env.MEDIAPILOT_ACADEMY_DISPATCH_MODULE_PATH : undefined;
  if (dispatchEnabled && !controller && !modulePath) throw new Error("ACADEMY_DISPATCH_AUTHENTICATED_CONTROLLER_REQUIRED");
  if (controller && modulePath) throw new Error("ACADEMY_DISPATCH_CONTROLLER_CONFLICT");
  const config = loadSchedulerConfig();
  if (dispatchEnabled && !config.academyRuntime) throw new Error("ACADEMY_DISPATCH_RUNTIME_REQUIRED");

  const pool =
    createDatabasePool({
      connectionString:
        config.databaseUrl,
      maxConnections: 5,
    });
  if(config.academyRuntime) {
    const ledger=await pool.query<{name:string;checksum:string}>(
      "SELECT name,checksum FROM schema_migrations WHERE name=ANY($1::text[])",[academyRuntimeMigrationNames]);
    assertAcademyRuntimeMigrationLedger(ledger.rows);
  }

  let productionAcademyDispatch: ((signal: AbortSignal) => Promise<void>) | undefined;
  if (modulePath && config.academyRuntime) {
    try {
      const module = await loadAcademyDispatchModule(modulePath);
      productionAcademyDispatch = await module.createAcademyDispatchIteration({pool, ...config.academyRuntime});
      if (typeof productionAcademyDispatch !== "function") throw new Error("ACADEMY_DISPATCH_MODULE_INVALID");
    } catch (error) {
      await pool.end();
      throw error;
    }
  }

  const privateTestExecutor = parseSchedulerBooleanEnvironmentFlag(
    "MEDIAPILOT_S12_PRIVATE_TEST_ENABLED", process.env.MEDIAPILOT_S12_PRIVATE_TEST_ENABLED,
  ) ? createChannelPrivateTestRunner(pool, loadYoutubeTokenKeyRingConfig(process.env)) : undefined;

  const metrics = new RuntimeMetrics();
  const productionRuntime = createProductionRuntimeComposition(
    pool,
    config.productionRuntime,
    metrics,
  );
  const directImageInspector = config.directImageInspectionEnabled
    ? new FfmpegClamAvDirectImageInspector({
        clamAv: new ClamAvClient({ host: config.clamAvHost!, port: config.clamAvPort }),
        ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", temporaryRoot: config.productionRuntime.temporaryRoot,
        videoProbeEnabled: config.directVideoInspectionEnabled,
        runner: new PinnedVideoFfmpegDockerRunner({
          containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.qualityGate,
        }),
      })
    : undefined;
  const directImageInspectionRunner = directImageInspector === undefined
    ? undefined
    : new DirectImageInspectionRunner(
        new InspectDirectImageQuarantineBatch(new PostgresDirectImageQuarantineRepository(pool), productionRuntime.storage, directImageInspector),
        { batchSize: config.directImageInspectionBatchSize, pollIntervalMs: config.directImageInspectionPollIntervalMs },
      );
  const privateUploadRegistration=config.s11PrivateWorkflowEnabled
    ? createS11PrivateUploadRegistration({
        pool, storage: productionRuntime.storage,
        tokenKeyRing: loadYoutubePrivateUploadCommandConfig(process.env).tokenKeyRing,
        temporaryRoot: config.productionRuntime.temporaryRoot,
      }) : undefined;
  const preS11ProductionStepHandlers: readonly StepJobHandlerRegistration[] = privateUploadRegistration
    ? Object.freeze([...productionRuntime.handlers,privateUploadRegistration]) : productionRuntime.handlers;
  const academyRuntime=config.academyRuntime?createCodexCloudAcademyPilotStepRegistry(productionRuntime.handlers,{
    pool,...config.academyRuntime,includeExamHandlers:!modulePath,requireObservedVpsTurn:!!modulePath,
    ...(privateUploadRegistration?{privateUpload:privateUploadRegistration}:{}),
  }):undefined;
  if(academyRuntime && (!academyRuntime.transactionAuthority||!academyRuntime.vpsExamAuthority)) {
    throw new Error("ACADEMY_RUNTIME_SHARED_AUTHORITY_REQUIRED");
  }
  // This initial-dispatch rollout must not resume older Academy batches or exam queues.
  const academyRecovery=!modulePath && academyRuntime?.transactionAuthority && academyRuntime.vpsExamAuthority
    ? createCollectiveAcademyRecoveryExecutor({
        pilot:new RecoverAcademyPilotProgression(new PostgresAcademyPilotProgressionRepository(pool,academyRuntime.transactionAuthority)),
        cloudExams:academyRuntime.examAuthority,vpsExams:academyRuntime.vpsExamAuthority,
        onSourceError:source=>console.error(JSON.stringify({level:"error",message:"Academy recovery stream unavailable",source})),
      }) : undefined;
  const redisConnection =
    parseRedisConnection(
      config.redisUrl,
    );

  const preS11StepWorker =
    config.preS11StepWorkerEnabled
      ? new BullMqPreS11StepWorker(
          academyRuntime?.registry ?? new StepJobHandlerRegistry(
            preS11ProductionStepHandlers,
          ),
          new ExecuteStepJobFactory(
            new PostgresStepWorkerRepository(pool),
          ),
          {
            connection: redisConnection,
            concurrency:
              config.preS11StepWorkerConcurrency,
            workerId:
              config.preS11StepWorkerId!,
            onStarted: (telemetry) =>
              metrics.recordWorkerStarted(telemetry.queueLatencyMs),
            onResult: (result, telemetry) =>
              metrics.recordWorker(result, telemetry.processingLatencyMs),
            onError: (error, telemetry) => {
              metrics.recordWorkerError(telemetry.processingLatencyMs);
              console.error(JSON.stringify({
                level: "error",
                message: "PRE-S11 worker execution failed",
                workerId: config.preS11StepWorkerId,
                error: error instanceof Error ? error.message : String(error),
              }));
            },
            onSettled: () => metrics.recordWorkerSettled(),
          },
        )
      : undefined;

  const outboxQueue =
    new Queue<StoryApprovedV1Job>(
      OUTBOX_QUEUE_NAME,
      {
        connection:
          redisConnection,
      },
    );

  const telemetryRedisConnection =
    createTelemetryRedisConnection(
      redisConnection,
      config.telemetryPollIntervalMs,
    );
  const telemetryOutboxQueue =
    new Queue<StoryApprovedV1Job>(
      OUTBOX_QUEUE_NAME,
      {
        connection:
          telemetryRedisConnection,
      },
    );
  const telemetryPreS11StepQueue =
    new Queue<StepJobV1>(
      PRE_S11_STEP_QUEUE_NAME,
      {
        connection:
          telemetryRedisConnection,
      },
    );

  telemetryOutboxQueue.on(
    "error",
    () => undefined,
  );
  telemetryPreS11StepQueue.on(
    "error",
    () => undefined,
  );

  const telemetrySampler = new RuntimeTelemetrySampler(
    metrics,
    {
      queues: [
        new BullMqRuntimeQueueProbe(
          telemetryOutboxQueue,
        ),
        new BullMqRuntimeQueueProbe(
          telemetryPreS11StepQueue,
        ),
      ],
      databasePool: pool,
      databasePoolMaximum: 5,
      scratchRoot: config.productionRuntime.temporaryRoot,
    },
  );

  const outboxRepository =
    new PostgresOutboxRepository(
      pool,
    );

  const outboxPublisher =
    new BullMqOutboxPublisher(
      outboxQueue,
    );

  const relayBatch =
    new RelayOutboxBatch(
      outboxRepository,
      outboxPublisher,
      {
        retryDelayMs:
          config.retryDelayMs,
      },
    );

  const outboxRunner =
    new OutboxRelayRunner(
      relayBatch,
      {
        relayId:
          config.relayId,

        batchSize:
          config.batchSize,

        lockDurationMs:
          config.lockDurationMs,

        pollIntervalMs:
          config.pollIntervalMs,

        onResult: (result) => {
          if (
            result.claimedCount > 0
          ) {
            console.info(
              JSON.stringify({
                level: "info",
                message:
                  "Outbox batch processed",
                relayId:
                  config.relayId,
                ...result,
              }),
            );
          }
        },

        onError: (error) => {
          console.error(
            JSON.stringify({
              level: "error",
              message:
                "Outbox Relay iteration failed",
              relayId:
                config.relayId,
              error:
                error instanceof Error
                  ? error.message
                  : String(error),
            }),
          );
        },
      },
    );

  const kickoffRepository =
    new PostgresStoryApprovedKickoffRepository(pool);

  const kickoffReceiver =
    new ReceiveStoryApprovedKickoff(
      kickoffRepository,
    );

  const kickoffConsumer =
    new BullMqStoryApprovedConsumer(
      new StoryApprovedKickoffProcessor(
        kickoffReceiver,
      ),
      {
        connection: redisConnection,
        concurrency:
          config.kickoffConsumerConcurrency,
      },
    );

  const kickoffRecoveryRunner =
    new StoryApprovedKickoffRecoveryRunner(
      new RecoverStoryApprovedKickoffs(
        kickoffRepository,
      ),
      {
        batchSize:
          config.kickoffRecoveryBatchSize,
        pollIntervalMs:
          config.kickoffRecoveryPollIntervalMs,
        onResult: (result) => {
          if (
            result.selectedCount > 0 ||
            result.failures.length > 0
          ) {
            console.info(
              JSON.stringify({
                level:
                  result.failures.length === 0
                    ? "info"
                    : "error",
                message:
                  "StoryApproved kickoffs recovered from PostgreSQL",
                selectedCount:
                  result.selectedCount,
                receivedCount:
                  result.receivedCount,
                failures:
                  result.failures.map(
                    (failure) => ({
                      eventId: failure.eventId,
                      error:
                        failure.error instanceof Error
                          ? failure.error.message
                          : String(failure.error),
                    }),
                  ),
              }),
            );
          }
        },
        onError: (error) => {
          console.error(
            JSON.stringify({
              level: "error",
              message:
                "StoryApproved kickoff recovery iteration failed",
              error:
                error instanceof Error
                  ? error.message
                  : String(error),
            }),
          );
        },
      },
    );

  const dagProgressionRunner =
    new PreS11DagProgressionRecoveryRunner(
      new RecoverPreS11DagProgression(
        new PostgresDurableDagProgressionRepository(
          pool,
        ),
      ),
      {
        batchSize: config.dagProgressionBatchSize,
        pollIntervalMs:
          config.dagProgressionPollIntervalMs,
        ...(academyRecovery ? {academy:{
          executor:academyRecovery,batchSize:Math.min(config.dagProgressionBatchSize,100),
          onResult:(result: Awaited<ReturnType<typeof academyRecovery.execute>>)=>{
            if(result.progressedCount>0||result.failures.length>0)console.info(JSON.stringify({
              level:result.failures.length?"error":"info",message:"Academy progression recovered from PostgreSQL",
              selectedCount:result.selectedCount,progressedCount:result.progressedCount,
              queuedJobCount:result.queuedJobCount,terminalizedCount:result.terminalizedCount,
              failures:result.failures.map(failure=>({workflowRunId:failure.workflowRunId})),
            }));
          },
          onError:()=>console.error(JSON.stringify({level:"error",message:"Academy progression recovery iteration failed"})),
        }}:{}),
        ...(productionAcademyDispatch ? {academyDispatch: {
          execute: productionAcademyDispatch,
          timeoutMs: 25_000,
          onError: () => console.error(JSON.stringify({level:"error",message:"Academy dispatch iteration blocked"})),
        }} : controller && config.academyRuntime ? {academyDispatch: {
          execute: createAcademyCodexDispatchIteration({
            repository: new PostgresCodexCloudDispatchRepository(pool, "codex-vps"),
            controller,
            repositorySha: config.academyRuntime.repositorySha,
          }),
          onError: () => console.error(JSON.stringify({level:"error",message:"Academy dispatch iteration blocked"})),
        }} : {}),
        onResult: (result) => {
          if (
            result.progressedCount > 0 ||
            result.failures.length > 0
          ) {
            console.info(
              JSON.stringify({
                level:
                  result.failures.length === 0
                    ? "info"
                    : "error",
                message:
                  "PRE-S11 DAG progression recovered from PostgreSQL",
                selectedCount: result.selectedCount,
                progressedCount: result.progressedCount,
                queuedJobCount: result.queuedJobCount,
                terminalizedCount:
                  result.terminalizedCount,
                failures: result.failures.map(
                  (failure) => ({
                    workflowRunId: failure.workflowRunId,
                    error:
                      failure.error instanceof Error
                        ? failure.error.message
                        : String(failure.error),
                  }),
                ),
              }),
            );
          }
        },
        onError: (error) => {
          console.error(
            JSON.stringify({
              level: "error",
              message:
                "PRE-S11 DAG progression recovery iteration failed",
              error:
                error instanceof Error
                  ? error.message
                  : String(error),
            }),
          );
        },
      },
    );

  const recoveryRepository =
    new PostgresStepJobRecoveryRepository(
      pool,
    );

  const s11DagProgressionRunner = config.s11PrivateWorkflowEnabled
    ? new PreS11DagProgressionRecoveryRunner(new RecoverS11PrivateDagProgression(new PostgresS11PrivateDagProgressionRepository(pool), config.s11UploadWorkflowVersion === 2 ? [S11_PRIVATE_WORKFLOW_AUTHORITY,S11_UPLOAD_WORKFLOW_AUTHORITY_V2] : [S11_PRIVATE_WORKFLOW_AUTHORITY]), {
      batchSize: config.dagProgressionBatchSize, pollIntervalMs: config.dagProgressionPollIntervalMs,
      onError: () => console.error(JSON.stringify({level:"error",message:"S11 private workflow progression failed."})),
    }) : undefined;

  const recoveryQueueRegistry =
    new BullMqStepJobQueueRegistry(
      createStepJobPublisherRedisConnection(
        redisConnection,
        config.recoveryPollIntervalMs,
      ),
    );

  const recoveryPublisher =
    new BullMqStepJobRecoveryPublisher(
      recoveryQueueRegistry,
      {
        admissionCoordinator:
          new PostgresStepJobAdmissionCoordinator(
            pool,
            5,
          ),
        admissionLimit:
          config.preS11QueueAdmissionLimit,
        onDeferred: (reason) =>
          metrics.recordAdmissionDeferral(reason),
      },
    );

  const reconstructStepJobs =
    new ReconstructStepJobs(
      recoveryRepository,
      recoveryPublisher,
    );

  const recoveryRunner =
    new StepJobRecoveryRunner(
      reconstructStepJobs,
      {
        batchSize:
          config.recoveryBatchSize,

        pollIntervalMs:
          config.recoveryPollIntervalMs,

        onResult: (result) => {
          metrics.recordRecovery(result);
          if (
            result.selectedCount > 0
          ) {
            console.info(
              JSON.stringify({
                level: "info",
                message:
                  "Step jobs reconstructed",
                relayId:
                  config.relayId,
                ...result,
              }),
            );
          }
        },

        onError: (error) => {
          console.error(
            JSON.stringify({
              level: "error",
              message:
                "Step job recovery iteration failed",
              relayId:
                config.relayId,
              error:
                error instanceof Error
                  ? error.message
                  : String(error),
            }),
          );
        },
      },
    );

  const mandatoryReadinessChecks = Object.freeze([
    {
      name: "postgresql-authorities",
      async check() {
        const result = await pool.query<{
          authority_table: string | null;
          migration_applied: boolean;
        }>(`
          SELECT
            to_regclass('production_quality_policy_authorities')::text
              AS authority_table,
            EXISTS (
              SELECT 1 FROM schema_migrations
              WHERE name = '0025_runtime_hardening'
                AND checksum IS NOT NULL
            ) AS migration_applied
        `);
        const row = result.rows[0];
        if (row?.authority_table === null || row?.migration_applied !== true) {
          throw new Error("Runtime authority migration is absent");
        }
      },
    },
    {
      name: "redis",
      async check() { await outboxQueue.waitUntilReady(); },
    },
    {
      name: "pre-s11-worker-connection",
      async check() { await preS11StepWorker!.checkReadiness(); },
    },
    {
      name: "kickoff-consumer-connection",
      async check() { await kickoffConsumer.checkReadiness(); },
    },
    {
      name: "object-storage",
      async check() { await productionRuntime.storage.head("readiness/probe"); },
    },
    {
      name: "host-ffmpeg",
      async check() { await commandReady("ffmpeg", ["-version"]); },
    },
    {
      name: "pinned-video-runtime",
      async check() {
        await checkProductionDockerRuntimeBoundary(
          config.productionRuntime.dockerHost,
          config.productionRuntime.temporaryRoot,
        );
      },
    },
    ...productionRuntime.providerReadinessChecks,
    ...(directImageInspector === undefined ? [] : [{
      name: "clamav",
      async check() { await directImageInspector.checkReadiness(); },
    }]),
  ]);
  const mandatoryReadiness = new RuntimeReadiness(mandatoryReadinessChecks);
  const productionWorkflow = config.s11PrivateWorkflowEnabled ? resolveS11UploadWorkflowAuthority(config.s11UploadWorkflowVersion) : {
    definitionId: PRE_S11_WORKFLOW_DEFINITION_ID, key: youtubeLongformPreS11WorkflowV2.key,
    version: youtubeLongformPreS11WorkflowV2.versionNumber,
    contentHash: computeWorkflowContentHash(youtubeLongformPreS11WorkflowV2.graph), graph: youtubeLongformPreS11WorkflowV2.graph,
  };
  const productionAdmission = new ProductionAdmission(
    new PostgresProductionAdmissionAuthorityReader(pool),
    new PostgresAssetCatalogRepository(pool),
    productionRuntime.storage,
    mandatoryReadiness,
    {
      rightsUseContext: {
        platform: "YOUTUBE",
        territory: config.productionRuntime.assetTerritory,
        transformations:
          config.productionRuntime.assetTransformations,
        attributionApplied:
          config.productionRuntime.assetAttributionApplied,
      },
      maximumCatalogVersions: assetCatalogMaximumVersionsV1,
      requiredReadinessDependencies:
        mandatoryReadinessChecks.map((check) => check.name),
      workflow: productionWorkflow,
      scriptPrompt: {
        key: productionScriptPromptKey,
        version: productionScriptPromptVersionNumberV6,
      },
    },
  );
  const productionBootstrapRunner =
    new ProductionBootstrapRecoveryRunner(
      config.s11PrivateWorkflowEnabled
        ? new RecoverS11PrivateProductionBootstraps(new PostgresProductionBootstrapRepository(pool), productionAdmission, resolveS11UploadWorkflowAuthority(config.s11UploadWorkflowVersion))
        : new RecoverProductionBootstraps(new PostgresProductionBootstrapRepository(pool), productionAdmission),
      {
        batchSize:
          config.productionBootstrapBatchSize,
        pollIntervalMs:
          config.productionBootstrapPollIntervalMs,
        onResult: (result) => {
          if (
            result.selectedCount > 0 ||
            result.failures.length > 0
          ) {
            console.info(
              JSON.stringify({
                level:
                  result.failures.length === 0
                    ? "info"
                    : "error",
                message:
                  "PRE-S11 production bootstraps recovered from PostgreSQL",
                selectedCount: result.selectedCount,
                bootstrappedCount:
                  result.bootstrappedCount,
                failures:
                  result.failures.map(
                    (failure) => ({
                      kickoffReceiptId:
                        failure.kickoffReceiptId,
                      error:
                        failure.error instanceof Error
                          ? failure.error.message
                          : String(failure.error),
                      admissionReasons:
                        failure.error instanceof ProductionAdmissionError
                          ? failure.error.details.reasons
                          : undefined,
                    }),
                  ),
              }),
            );
          }
        },
        onError: (error) => {
          console.error(
            JSON.stringify({
              level: "error",
              message:
                "PRE-S11 production bootstrap recovery iteration failed",
              error:
                error instanceof Error
                  ? error.message
                  : String(error),
            }),
          );
        },
      },
    );
  const activationState = new RuntimeActivationState();
  const readiness = new RuntimeReadiness([
    ...mandatoryReadinessChecks,
    activationState,
  ]);
  const activationGate = new RuntimeActivationGate(
    mandatoryReadiness,
    {
      async activate() {
        await kickoffConsumer.start();
        await preS11StepWorker!.start();
      },
      async deactivateAfterFailedActivation() {
        await Promise.allSettled([
          kickoffConsumer.close(),
          preS11StepWorker!.close(),
        ]);
      },
    },
    activationState,
  );
  const readinessServer = new RuntimeReadinessServer(
    readiness,
    metrics,
    config.productionRuntime.readinessPort,
  );
  const abortController =
    new AbortController();

  const shutdown = (): void => {
    abortController.abort();
  };

  process.once(
    "SIGINT",
    shutdown,
  );

  process.once(
    "SIGTERM",
    shutdown,
  );

  try {
    await readinessServer.listen();
    await activationGate.waitUntilActivated(
      abortController.signal,
      5_000,
    );

    console.info(
      JSON.stringify({
        level: "info",
        message:
          "MediaPilot Scheduler started",
        relayId:
          config.relayId,
        queue:
          OUTBOX_QUEUE_NAME,
        recoveryBatchSize:
          config.recoveryBatchSize,
        preS11QueueAdmissionLimit:
          config.preS11QueueAdmissionLimit,
        recoveryPollIntervalMs:
          config.recoveryPollIntervalMs,
        preS11StepWorkerEnabled:
          config.preS11StepWorkerEnabled,
      }),
    );

    await Promise.all([
      ...(privateTestExecutor === undefined ? [] : [runChannelPrivateTests(privateTestExecutor, abortController.signal)]),
      outboxRunner.run(
        abortController.signal,
      ),

      kickoffRecoveryRunner.run(
        abortController.signal,
      ),

      productionBootstrapRunner.run(
        abortController.signal,
      ),

      ...(s11DagProgressionRunner === undefined ? [] : [s11DagProgressionRunner.run(abortController.signal)]),
      dagProgressionRunner.run(
        abortController.signal,
      ),

      recoveryRunner.run(
        abortController.signal,
      ),

      telemetrySampler.run(
        abortController.signal,
        config.telemetryPollIntervalMs,
      ),

      ...(directImageInspectionRunner === undefined
        ? []
        : [directImageInspectionRunner.run(abortController.signal)]),
    ]);
  } finally {
    process.removeListener(
      "SIGINT",
      shutdown,
    );

    process.removeListener(
      "SIGTERM",
      shutdown,
    );

    await closeSchedulerResources(
      [
        outboxPublisher,
        kickoffConsumer,
        recoveryPublisher,
        telemetrySampler,
        ...(preS11StepWorker
          ? [preS11StepWorker]
          : []),
      ],
      pool,
    );
    await readinessServer.close();

    console.info(
      JSON.stringify({
        level: "info",
        message:
          "MediaPilot Scheduler stopped",
        relayId:
          config.relayId,
      }),
    );
  }
}

if (import.meta.main) void runScheduler().catch(
  (error: unknown) => {
    console.error(
      JSON.stringify({
        level: "fatal",
        message:
          "MediaPilot Scheduler failed",
        error:
          error instanceof Error
            ? error.message
            : String(error),
      }),
    );

    process.exitCode = 1;
  },
);
