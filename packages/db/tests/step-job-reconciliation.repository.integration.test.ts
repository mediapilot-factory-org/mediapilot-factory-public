import { pinLegacyThumbnailMigrationFixture } from "./helpers/thumbnail-profile-migration-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";

import { JobIdentityV1 } from "@mediapilot/domain";

import {
  PostgresAudioMasterRepository,
  PostgresCockpitRepository,
  PostgresStepJobReconciliationRepository,
  PostgresStepJobRecoveryRepository,
  PostgresStepWorkerRepository,
  PostgresTTSProviderRunRepository,
  createDatabasePool,
  publishPromptsV1,
} from "../src/index.js";
import { officialGoogleNeural2TtsPricingPolicyV1 } from "../../application/src/tts/tts-pricing-policy.js";
import { officialGoogleNeural2TtsQuotaPolicyV1 } from "../../application/src/tts/tts-quota-policy.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("Step reconciliation integration requires the disposable test database.");
}

const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 4 });
const repository = new PostgresStepJobReconciliationRepository(pool);
const cockpit = new PostgresCockpitRepository(pool);
const recovery = new PostgresStepJobRecoveryRepository(pool);
const worker = new PostgresStepWorkerRepository(pool);
const ttsRepository = new PostgresTTSProviderRunRepository(pool);
const productionRunId = "9a000000-0000-4000-8000-000000000001";
const workflowRunId = "9a000000-0000-4000-8000-000000000002";
const reviewStepRunId = "9a000000-0000-4000-8000-000000000003";
const voiceStepRunId = "9a000000-0000-4000-8000-000000000004";
const jobAttemptId = "9a000000-0000-4000-8000-000000000005";
const correlationId = "9a000000-0000-4000-8000-000000000006";
const scriptVersionId = "9a000000-0000-4000-8000-000000000007";
const viewerId = "9a000000-0000-4000-8000-000000000008";
const generationId = "9a000000-0000-4000-8000-000000000009";
const unknownProviderRunId = "9a000000-0000-4000-8000-000000000010";
const idempotencyKey = `workflow:${workflowRunId}:step:media.generate_voice`;
const jobId = JobIdentityV1.derive({
  queueName: "mediapilot-steps",
  jobType: "media.generate_voice",
  stepRunId: voiceStepRunId,
  idempotencyKey,
  attemptNumber: 1,
});

async function cleanup(): Promise<void> {
  await pool.query("DELETE FROM audit_logs WHERE resource_id = $1", [jobAttemptId]);
  await pool.query("TRUNCATE TABLE production_runs CASCADE");
  await pool.query(
    "DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2",
    [PILOT_FIXTURES.workspace.id, viewerId],
  );
  await pool.query("DELETE FROM users WHERE id = $1", [viewerId]);
}

async function seedCandidate(): Promise<void> {
  await pool.query(
    `
      INSERT INTO users (id, email, display_name, status)
      VALUES ($1, 'runtime-viewer@example.invalid', 'Runtime Viewer', 'ACTIVE')
      ON CONFLICT (id) DO NOTHING
    `,
    [viewerId],
  );
  await pool.query(
    `
      INSERT INTO workspace_memberships (workspace_id, user_id, role)
      VALUES ($1, $2, 'VIEWER')
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [PILOT_FIXTURES.workspace.id, viewerId],
  );
  await pool.query(
    `
      INSERT INTO production_runs (
        id, workspace_id, story_id, channel_profile_id,
        format_type, status, strategy_version_id,
        template_version_id, requested_by
      ) VALUES (
        $1, $2, $3, $4, 'YOUTUBE_LONG', 'RUNNING',
        '9a000000-0000-4000-8000-000000000011',
        '9a000000-0000-4000-8000-000000000012', $5
      )
    `,
    [
      productionRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.story.id,
      PILOT_FIXTURES.channelProfile.id,
      PILOT_FIXTURES.owner.id,
    ],
  );
  await pinLegacyThumbnailMigrationFixture(pool, productionRunId);
  await pool.query(
    `
      INSERT INTO workflow_runs (
        id, workspace_id, workflow_definition_id, production_run_id,
        status, current_stage, correlation_id, started_at
      ) VALUES (
        $1, $2, $3, $4, 'RUNNING', 'media.generate_voice', $5, now()
      )
    `,
    [
      workflowRunId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.workflowDefinition.id,
      productionRunId,
      correlationId,
    ],
  );
  await pool.query(
    "UPDATE production_runs SET workflow_run_id = $2 WHERE id = $1",
    [productionRunId, workflowRunId],
  );
  await pool.query(
    `
      INSERT INTO step_runs (
        id, workflow_run_id, step_key, status, attempt_count,
        max_attempts, max_manual_retries, output_ref, finished_at
      ) VALUES (
        $1, $2, 'review.script', 'SUCCEEDED', 1, 1, 1,
        jsonb_build_object('scriptVersionId', $3::text), now()
      )
    `,
    [reviewStepRunId, workflowRunId, scriptVersionId],
  );
  await pool.query(
    `
      INSERT INTO step_runs (
        id, workflow_run_id, step_key, status, attempt_count,
        max_attempts, max_manual_retries, lease_owner, lease_expires_at,
        started_at
      ) VALUES (
        $1, $2, 'media.generate_voice', 'RUNNING', 1, 1, 0,
        'interrupted-voice-worker', now() + interval '1 minute', now()
      )
    `,
    [voiceStepRunId, workflowRunId],
  );
  await pool.query(
    "UPDATE step_runs SET lease_expires_at = now() - interval '1 minute' WHERE id = $1",
    [voiceStepRunId],
  );
  const payload = {
    contractVersion: 1,
    jobType: "media.generate_voice",
    stepKey: "media.generate_voice",
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId: voiceStepRunId,
    resourceId: PILOT_FIXTURES.story.id,
    attemptNumber: 1,
    correlationId,
    idempotencyKey,
    jobId,
  };
  await pool.query(
    `
      INSERT INTO job_attempts (
        id, step_run_id, job_id, queue_name, attempt_number,
        worker_id, status, started_at, recovery_policy, job_payload
      ) VALUES (
        $1, $2, $3, 'mediapilot-steps', 1,
        'interrupted-voice-worker', 'ACTIVE', now(),
        'RECONCILE_BEFORE_REPLAY', $4::jsonb
      )
    `,
    [jobAttemptId, voiceStepRunId, jobId, payload],
  );
}

async function seedTerminalAudioGeneration(): Promise<void> {
  const prompts = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: new Date("2026-09-04T16:00:00.000Z"),
  });
  const prompt = prompts.find(
    (candidate) => candidate.definition.key === "script.youtube-long.fr",
  );
  assert.ok(prompt);
  await pool.query(
    `
      INSERT INTO script_versions (
        id, story_id, version_number, format_key, prompt_version_id,
        provider_run_id, language, story_version, facts_version,
        output_schema_id, input_hash, output_hash, structured_output,
        title_candidate, script_text, word_count, estimated_duration_ms,
        fact_map, status, approved_by, approved_at
      ) VALUES (
        $1, $2, 1, 'youtube-long', $3, NULL, 'fr-FR', 1, 1,
        'mediapilot://prompts/script/output/v1', $4, $5, '{}'::jsonb,
        'Terminal voice reconciliation', 'Texte approuve.', 2, 1200,
        '{}'::jsonb, 'APPROVED', $6, '2026-09-04T16:05:00.000Z'
      ) ON CONFLICT (id) DO NOTHING
    `,
    [scriptVersionId, PILOT_FIXTURES.story.id, prompt.version.id,
     "a".repeat(64), "b".repeat(64), PILOT_FIXTURES.owner.id],
  );
  await pool.query(
    `
      INSERT INTO audio_master_generations (
        id, workspace_id, production_run_id, workflow_run_id,
        step_run_id, script_version_id, generation_key, status,
        voice_config_version, voice_config_content_hash,
        voice_profile_key, ssml_builder_version, ssml_hash,
        input_characters, lease_owner, lease_expires_at, version,
        correlation_id, attempt_number, created_at, updated_at,
        invalid_at, invalid_code
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, 'INVALID',
        'voice-config-fr-mvp-v1', $8, 'french-mvp-v1',
        'audio-master-ssml-v2', $9, 100,
        NULL, NULL, 2, $10, 1,
        '2026-09-04T16:06:00.000Z', '2026-09-04T16:06:30.000Z',
        '2026-09-04T16:07:00.000Z', 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
      )
    `,
    [generationId, PILOT_FIXTURES.workspace.id, productionRunId,
     workflowRunId, voiceStepRunId, scriptVersionId,
     'amg-terminal-no-provider', "c".repeat(64), "d".repeat(64), correlationId],
  );
}

test.before(async () => {
  await runMigrations({ connectionString: databaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: databaseUrl });
});
test.beforeEach(async () => { await cleanup(); await seedCandidate(); });
test.after(async () => { await cleanup(); await pool.end(); });

async function cockpitReconciliationAttempt() {
  const detail = await cockpit.production(PILOT_FIXTURES.workspace.id, productionRunId);
  assert.ok(detail);
  const step = (detail.steps as Record<string, unknown>[]).find((row) => row.id === voiceStepRunId);
  assert.ok(step);
  return step.reconciliationAttemptId;
}

test("UNKNOWN_RESULT replay requires an exact authorized durable reconciliation", async () => {
  assert.equal(await cockpitReconciliationAttempt(), jobAttemptId);
  await pool.query("UPDATE step_runs SET lease_expires_at = now() + interval '5 minutes' WHERE id = $1", [voiceStepRunId]);
  assert.equal(await cockpitReconciliationAttempt(), null);
  await pool.query("UPDATE step_runs SET lease_expires_at = now() - interval '1 minute' WHERE id = $1", [voiceStepRunId]);
  assert.deepEqual(
    await recovery.listReconstructible({ batchSize: 10, now: new Date() }),
    [],
  );

  const unauthorized = await repository.reconcile({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId: voiceStepRunId,
    jobAttemptId,
    reconciledBy: viewerId,
    correlationId,
    reason: "Verified no provider call occurred.",
    now: new Date(),
  });
  assert.deepEqual(unauthorized, { outcome: "NOT_ALLOWED" });

  const exactInput = {
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId: voiceStepRunId,
    jobAttemptId,
    reconciledBy: PILOT_FIXTURES.owner.id,
    correlationId,
    reason: "Verified no provider call occurred.",
    now: new Date(),
  };
  const authorized = await repository.reconcile(exactInput);
  assert.equal(authorized.outcome, "AUTHORIZED");
  assert.equal(await cockpitReconciliationAttempt(), null);
  if (authorized.outcome !== "AUTHORIZED") return;
  assert.equal(authorized.value.outcome, "NO_PROVIDER_CALL");
  assert.match(authorized.value.evidenceHash, /^[0-9a-f]{64}$/u);

  const replay = await repository.reconcile({ ...exactInput, now: new Date() });
  assert.deepEqual(replay, authorized);

  const reconstructible = await recovery.listReconstructible({
    batchSize: 10,
    now: new Date(),
  });
  assert.equal(reconstructible.length, 1);
  assert.equal(reconstructible[0]?.jobId, jobId);
  assert.deepEqual(reconstructible[0]?.jobPayload, {
    contractVersion: 1,
    jobType: "media.generate_voice",
    stepKey: "media.generate_voice",
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId: voiceStepRunId,
    resourceId: PILOT_FIXTURES.story.id,
    attemptNumber: 1,
    correlationId,
    idempotencyKey,
    jobId,
  });

  const audit = await pool.query<{
    actor_id: string;
    correlation_id: string;
  }>(`
    SELECT actor_id, correlation_id::text
    FROM audit_logs
    WHERE action = 'STEP_REPLAY_RECONCILED'
      AND resource_id = $1
  `, [jobAttemptId]);
  assert.deepEqual(audit.rows, [{
    actor_id: PILOT_FIXTURES.owner.id,
    correlation_id: correlationId,
  }]);
});

test("a divergent correlation fails closed without replay authorization", async () => {
  const result = await repository.reconcile({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId: voiceStepRunId,
    jobAttemptId,
    reconciledBy: PILOT_FIXTURES.owner.id,
    correlationId: "9a000000-0000-4000-8000-000000000099",
    reason: "Verified no provider call occurred.",
    now: new Date(),
  });
  assert.deepEqual(result, { outcome: "NOT_FOUND" });
  const state = await pool.query<{ replay_authorized_at: Date | null }>(
    "SELECT replay_authorized_at FROM job_attempts WHERE id = $1",
    [jobAttemptId],
  );
  assert.equal(state.rows[0]?.replay_authorized_at, null);
});

test("terminal UNKNOWN_RESULT with no provider call authorizes one reconciled replay attempt", async () => {
  await pool.query(
    "UPDATE step_runs SET lease_expires_at = now() + interval '5 minutes' WHERE id = $1",
    [voiceStepRunId],
  );
  await pool.query(
    `UPDATE step_runs
     SET status = 'BLOCKED', lease_owner = NULL, lease_expires_at = NULL,
         error_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT',
         error_details = '{"classification":"PERMANENT","retryable":false,"details":{"recoveryPolicy":"RECONCILE_BEFORE_REPLAY"}}'::jsonb,
         finished_at = now(), version = version + 1
     WHERE id = $1`,
    [voiceStepRunId],
  );
  await pool.query(
    `UPDATE job_attempts
     SET status = 'FAILED', finished_at = now(),
         error_code = 'AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
     WHERE id = $1`,
    [jobAttemptId],
  );
  await seedTerminalAudioGeneration();
  assert.equal(await cockpitReconciliationAttempt(), jobAttemptId);

  const result = await repository.reconcile({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId: voiceStepRunId,
    jobAttemptId,
    reconciledBy: PILOT_FIXTURES.owner.id,
    correlationId,
    reason: "Verified no provider call occurred for the terminal voice attempt.",
    now: new Date(),
  });

  assert.equal(result.outcome, "AUTHORIZED");
  assert.equal(await cockpitReconciliationAttempt(), null);
  if (result.outcome !== "AUTHORIZED") return;
  assert.equal(result.value.outcome, "NO_PROVIDER_CALL");

  const attemptState = await pool.query<{
    attempt_number: number; status: string; replay_authorized_at: Date | null;
  }>(
    "SELECT attempt_number, status, replay_authorized_at FROM job_attempts WHERE step_run_id = $1 ORDER BY attempt_number",
    [voiceStepRunId],
  );
  assert.equal(attemptState.rows.length, 2);
  assert.deepEqual(attemptState.rows.map(({ attempt_number, status }) => ({ attempt_number, status })), [
    { attempt_number: 1, status: "FAILED" },
    { attempt_number: 2, status: "QUEUED" },
  ]);
  assert.ok(attemptState.rows[0]!.replay_authorized_at instanceof Date);

  const generation = await pool.query<{
    status: string; attempt_number: number; invalid_code: string | null;
    artifact_id: string | null; provider_run_id: string | null;
  }>(
    `SELECT status, attempt_number, invalid_code, artifact_id, provider_run_id
     FROM audio_master_generations WHERE id = $1`,
    [generationId],
  );
  assert.deepEqual(generation.rows, [{
    status: "CREATING", attempt_number: 2, invalid_code: null,
    artifact_id: null, provider_run_id: null,
  }]);

  const replayJobId = JobIdentityV1.derive({
    queueName: "mediapilot-steps",
    jobType: "media.generate_voice",
    stepRunId: voiceStepRunId,
    idempotencyKey,
    attemptNumber: 2,
  });
  const reconstructible = await recovery.listReconstructible({ batchSize: 10, now: new Date() });
  assert.equal(reconstructible.length, 1);
  assert.equal(reconstructible[0]!.jobId, replayJobId);
  assert.equal(reconstructible[0]!.jobPayload.attemptNumber, 2);

  const claimed = await worker.claim({
    workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId,
    stepRunId: voiceStepRunId,
    stepKey: "media.generate_voice",
    jobId: replayJobId,
    queueName: "mediapilot-steps",
    attemptNumber: 2,
    workerId: "reconciled-worker",
    leaseDurationMs: 30_000,
  });
  assert.equal(claimed.outcome, "CLAIMED");
  if (claimed.outcome === "CLAIMED") {
    assert.equal(claimed.stepRun.attemptCount, 2);
    assert.equal(claimed.stepRun.reconciledReplayCount, 1);
    assert.equal(claimed.stepRun.manualRetry, false);
  }
});


async function seedTerminalAudioGenerationWithUnknownProvider(): Promise<void> {
  const prompts = await publishPromptsV1(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    publishedBy: PILOT_FIXTURES.owner.id,
    publishedAt: new Date("2026-09-04T16:00:00.000Z"),
  });
  const prompt = prompts.find(
    (candidate) => candidate.definition.key === "script.youtube-long.fr",
  );
  assert.ok(prompt);
  await pool.query(
    `
      INSERT INTO script_versions (
        id, story_id, version_number, format_key, prompt_version_id,
        provider_run_id, language, story_version, facts_version,
        output_schema_id, input_hash, output_hash, structured_output,
        title_candidate, script_text, word_count, estimated_duration_ms,
        fact_map, status, approved_by, approved_at
      ) VALUES (
        $1, $2, 1, 'youtube-long', $3, NULL, 'fr-FR', 1, 1,
        'mediapilot://prompts/script/output/v1', $4, $5, '{}'::jsonb,
        'Partial TTS reconciliation', 'Texte approuve.', 2, 1200,
        '{}'::jsonb, 'APPROVED', $6, '2026-09-04T16:05:00.000Z'
      ) ON CONFLICT (id) DO NOTHING
    `,
    [
      scriptVersionId,
      PILOT_FIXTURES.story.id,
      prompt.version.id,
      "a".repeat(64),
      "b".repeat(64),
      PILOT_FIXTURES.owner.id,
    ],
  );
  await pool.query(
    `
      INSERT INTO audio_master_generations (
        id, workspace_id, production_run_id, workflow_run_id, step_run_id,
        script_version_id, generation_key, status, voice_config_version,
        voice_config_content_hash, voice_profile_key, ssml_builder_version,
        ssml_hash, input_characters, lease_owner, lease_expires_at, version,
        correlation_id, attempt_number, created_at, updated_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,'CREATING','voice-config-fr-mvp-v1',$8,
        'french-mvp-v1','audio-master-ssml-v2',$9,11452,'tts-test-worker',
        '2026-09-04T17:10:00.000Z',1,$10,1,
        '2026-09-04T17:09:12.000Z','2026-09-04T17:09:12.000Z'
      )
    `,
    [
      generationId,
      PILOT_FIXTURES.workspace.id,
      productionRunId,
      workflowRunId,
      voiceStepRunId,
      scriptVersionId,
      "amg-terminal-partial-provider",
      "c".repeat(64),
      "d".repeat(64),
      correlationId,
    ],
  );
  const metadata = {
    version: 1 as const,
    family: "NEURAL2",
    sku: "FEBD-04B6-769B",
    attemptNumber: 1,
    maxAttempts: 1,
    correlationId,
    generationId,
    scriptVersionId,
    voiceConfigVersion: "voice-config-fr-mvp-v1",
    voiceConfigHash: "c".repeat(64),
    ssmlHash: "d".repeat(64),
    countingPolicyId: "google-ssml-billing-v1",
    countingPolicyVersion: "1",
    countingPolicyHash: "e".repeat(64),
    pricingPolicyId: officialGoogleNeural2TtsPricingPolicyV1.id,
    pricingPolicyVersion: String(officialGoogleNeural2TtsPricingPolicyV1.version),
    pricingPolicyHash: officialGoogleNeural2TtsPricingPolicyV1.contentHash,
    quotaPolicyId: officialGoogleNeural2TtsQuotaPolicyV1.id,
    quotaPolicyVersion: String(officialGoogleNeural2TtsQuotaPolicyV1.version),
    quotaPolicyHash: officialGoogleNeural2TtsQuotaPolicyV1.contentHash,
    inputCharacters: 11452,
    billableCharacters: 8167,
  };
  await ttsRepository.start({
    id: unknownProviderRunId,
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    providerType: "TTS",
    providerName: "GOOGLE",
    operation: "media.generate_voice",
    requestFingerprint: "9".repeat(64),
    startedAt: new Date("2026-09-04T17:09:12.809Z"),
    metadata,
  });
  await ttsRepository.finalize({
    id: unknownProviderRunId,
    costLedgerEntryId: "9a000000-0000-4000-8000-000000000011",
    workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId,
    providerType: "TTS",
    status: "UNKNOWN",
    externalRequestId: null,
    inputCharacters: null,
    billableCharacters: null,
    chargeableCharacters: 8167,
    latencyMs: 4486,
    errorClassification: "UNKNOWN_RESULT",
    errorCode: "TTS_PROVIDER_UNTYPED_ERROR",
    finishedAt: new Date("2026-09-04T17:09:17.295Z"),
    costStatus: "ESTIMATED",
    quotaScopeKey: "google-test-scope",
    quotaPeriod: "2026-09",
    scopeAuthority: "UNKNOWN",
    pricingPolicy: officialGoogleNeural2TtsPricingPolicyV1,
    quotaPolicy: officialGoogleNeural2TtsQuotaPolicyV1,
  });
  await pool.query(
    `
      UPDATE audio_master_generations
      SET status='INVALID',
          lease_owner=NULL,
          lease_expires_at=NULL,
          invalid_at='2026-09-04T17:09:17.300Z',
          invalid_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT',
          version=version+1,
          updated_at='2026-09-04T17:09:17.300Z'
      WHERE id=$1
    `,
    [generationId],
  );
}

test(
  "terminal UNKNOWN_RESULT with one externally observed partial TTS success authorizes one reconciled replay",
  async () => {
    await pool.query(
      "UPDATE step_runs SET lease_expires_at = now() + interval '5 minutes' WHERE id = $1",
      [voiceStepRunId],
    );
    await pool.query(
      `
        UPDATE step_runs
        SET status='BLOCKED',
            lease_owner=NULL,
            lease_expires_at=NULL,
            error_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT',
            error_details='{"classification":"PERMANENT","retryable":false,"details":{"recoveryPolicy":"RECONCILE_BEFORE_REPLAY"}}'::jsonb,
            finished_at=now(),
            version=version+1
        WHERE id=$1
      `,
      [voiceStepRunId],
    );
    await pool.query(
      `
        UPDATE job_attempts
        SET status='FAILED',
            finished_at=now(),
            error_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
        WHERE id=$1
      `,
      [jobAttemptId],
    );
    await seedTerminalAudioGenerationWithUnknownProvider();

    const result = await repository.reconcile({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId,
      stepRunId: voiceStepRunId,
      jobAttemptId,
      reconciledBy: PILOT_FIXTURES.owner.id,
      correlationId,
      reason:
        "Google Monitoring proves one successful synchronous segment, but no reusable AudioMaster exists.",
      now: new Date("2026-09-05T00:20:00.000Z"),
      externalEvidence: {
        source: "GOOGLE_CLOUD_MONITORING",
        service: "texttospeech.googleapis.com",
        method:
          "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech",
        providerRunId: unknownProviderRunId,
        windowStart: "2026-09-04T17:08:51.001Z",
        windowEnd: "2026-09-04T17:09:51.000Z",
        observedRequestCount: 1,
        successfulRequestCount: 1,
      },
    } as Parameters<typeof repository.reconcile>[0] & {
      externalEvidence: Readonly<Record<string, unknown>>;
    });

    assert.equal(result.outcome, "AUTHORIZED");
    if (result.outcome !== "AUTHORIZED") return;
    assert.equal(
      result.value.outcome,
      "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE",
    );
    assert.match(result.value.evidenceHash, /^[0-9a-f]{64}$/u);

    const providers = await pool.query(
      "SELECT id::text,status,external_request_id FROM provider_runs WHERE id=$1",
      [unknownProviderRunId],
    );
    assert.deepEqual(providers.rows, [{
      id: unknownProviderRunId,
      status: "UNKNOWN",
      external_request_id: null,
    }]);

    const attempts = await pool.query(
      "SELECT attempt_number,status FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",
      [voiceStepRunId],
    );
    assert.deepEqual(attempts.rows, [
      { attempt_number: 1, status: "FAILED" },
      { attempt_number: 2, status: "QUEUED" },
    ]);

    const priorMetadata = await pool.query<{
      metadata: Parameters<typeof ttsRepository.start>[0]["metadata"];
    }>(
      "SELECT metadata FROM provider_runs WHERE id = $1",
      [unknownProviderRunId],
    );
    assert.ok(priorMetadata.rows[0]);
    const replayProviderRunId =
      "9a000000-0000-4000-8000-000000000012";
    await ttsRepository.start({
      id: replayProviderRunId,
      workspaceId: PILOT_FIXTURES.workspace.id,
      productionRunId,
      providerType: "TTS",
      providerName: "GOOGLE",
      operation: "media.generate_voice",
      requestFingerprint: "8".repeat(64),
      startedAt: new Date("2026-09-05T00:20:01.000Z"),
      metadata: {
        ...priorMetadata.rows[0].metadata,
        attemptNumber: 2,
        maxAttempts: 2,
      },
    });

    const providerAttempts = await pool.query<{
      id: string;
      status: string;
      attempt_number: string;
      max_attempts: string;
    }>(`
      SELECT id::text, status,
             metadata ->> 'attemptNumber' AS attempt_number,
             metadata ->> 'maxAttempts' AS max_attempts
      FROM provider_runs
      WHERE audio_master_generation_id = $1
      ORDER BY (metadata ->> 'attemptNumber')::int
    `, [generationId]);
    assert.deepEqual(providerAttempts.rows, [
      {
        id: unknownProviderRunId,
        status: "UNKNOWN",
        attempt_number: "1",
        max_attempts: "1",
      },
      {
        id: replayProviderRunId,
        status: "STARTED",
        attempt_number: "2",
        max_attempts: "2",
      },
    ]);
  },
);


test("a root-cause-fixed second partial TTS failure authorizes one final reconciled attempt 3", seedQueuedThirdAttempt);

async function seedQueuedThirdAttempt(): Promise<void> {
    await pool.query(
      "UPDATE step_runs SET lease_expires_at = now() + interval '5 minutes' WHERE id = $1",
      [voiceStepRunId],
    );
    await pool.query(
      `UPDATE step_runs
       SET status='BLOCKED', lease_owner=NULL, lease_expires_at=NULL,
           error_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT',
           error_details='{"classification":"PERMANENT","retryable":false,"details":{"recoveryPolicy":"RECONCILE_BEFORE_REPLAY"}}'::jsonb,
           finished_at=now(), version=version+1
       WHERE id=$1`,
      [voiceStepRunId],
    );
    await pool.query(
      `UPDATE job_attempts
       SET status='FAILED', finished_at=now(),
           error_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
       WHERE id=$1`,
      [jobAttemptId],
    );
    await seedTerminalAudioGenerationWithUnknownProvider();

    const first = await repository.reconcile({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId,
      stepRunId: voiceStepRunId,
      jobAttemptId,
      reconciledBy: PILOT_FIXTURES.owner.id,
      correlationId,
      reason: "First partial Google TTS effect is externally proven non-reusable.",
      now: new Date("2026-09-05T00:20:00.000Z"),
      externalEvidence: {
        source: "GOOGLE_CLOUD_MONITORING",
        service: "texttospeech.googleapis.com",
        method: "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech",
        providerRunId: unknownProviderRunId,
        windowStart: "2026-09-04T17:08:51.001Z",
        windowEnd: "2026-09-04T17:09:51.000Z",
        observedRequestCount: 1,
        successfulRequestCount: 1,
      },
    });
    assert.equal(first.outcome, "AUTHORIZED");

    const secondAttempt = await pool.query<{
      id: string; job_id: string;
    }>(
      `SELECT id::text, job_id
       FROM job_attempts
       WHERE step_run_id=$1 AND attempt_number=2`,
      [voiceStepRunId],
    );
    const attempt2 = secondAttempt.rows[0];
    assert.ok(attempt2);

    const claimed = await worker.claim({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId,
      stepRunId: voiceStepRunId,
      stepKey: "media.generate_voice",
      jobId: attempt2.job_id,
      queueName: "mediapilot-steps",
      attemptNumber: 2,
      workerId: "reconciled-worker-2",
      leaseDurationMs: 30_000,
    });
    assert.equal(claimed.outcome, "CLAIMED");

    const provider2 = "9a000000-0000-4000-8000-000000000012";
    const priorMetadata = await pool.query<{
      metadata: Parameters<typeof ttsRepository.start>[0]["metadata"];
    }>("SELECT metadata FROM provider_runs WHERE id=$1", [unknownProviderRunId]);
    assert.ok(priorMetadata.rows[0]);
    await ttsRepository.start({
      id: provider2,
      workspaceId: PILOT_FIXTURES.workspace.id,
      productionRunId,
      providerType: "TTS",
      providerName: "GOOGLE",
      operation: "media.generate_voice",
      requestFingerprint: "8".repeat(64),
      startedAt: new Date("2026-09-05T02:06:15.979Z"),
      metadata: {
        ...priorMetadata.rows[0].metadata,
        attemptNumber: 2,
        maxAttempts: 2,
      },
    });
    await ttsRepository.finalize({
      id: provider2,
      costLedgerEntryId: "9a000000-0000-4000-8000-000000000013",
      workspaceId: PILOT_FIXTURES.workspace.id,
      productionRunId,
      providerType: "TTS",
      status: "UNKNOWN",
      externalRequestId: null,
      inputCharacters: null,
      billableCharacters: null,
      chargeableCharacters: 8167,
      latencyMs: 4126,
      errorClassification: "UNKNOWN_RESULT",
      errorCode: "TTS_PROVIDER_UNTYPED_ERROR",
      finishedAt: new Date("2026-09-05T02:06:20.105Z"),
      costStatus: "ESTIMATED",
      quotaScopeKey: "google-test-scope",
      quotaPeriod: "2026-09",
      scopeAuthority: "UNKNOWN",
      pricingPolicy: officialGoogleNeural2TtsPricingPolicyV1,
      quotaPolicy: officialGoogleNeural2TtsQuotaPolicyV1,
    });
    await pool.query(
      `UPDATE audio_master_generations
       SET status='INVALID', lease_owner=NULL, lease_expires_at=NULL,
           invalid_at='2026-09-05T02:06:20.110Z',
           invalid_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT',
           version=version+1, updated_at='2026-09-05T02:06:20.110Z'
       WHERE id=$1`,
      [generationId],
    );
    await pool.query(
      `UPDATE step_runs
       SET status='BLOCKED', lease_owner=NULL, lease_expires_at=NULL,
           error_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT',
           error_details='{"classification":"PERMANENT","retryable":false,"details":{"recoveryPolicy":"RECONCILE_BEFORE_REPLAY"}}'::jsonb,
           finished_at=now(), version=version+1
       WHERE id=$1`,
      [voiceStepRunId],
    );
    await pool.query(
      `UPDATE job_attempts
       SET status='FAILED', finished_at=now(),
           error_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'
       WHERE id=$1`,
      [attempt2.id],
    );

    const second = await repository.reconcile({
      workspaceId: PILOT_FIXTURES.workspace.id,
      workflowRunId,
      stepRunId: voiceStepRunId,
      jobAttemptId: attempt2.id,
      reconciledBy: PILOT_FIXTURES.owner.id,
      correlationId,
      reason:
        "GOOGLE_TTS_BASE64_STACK_OVERFLOW root cause fixed; second partial effect is externally proven non-reusable.",
      now: new Date("2026-09-05T02:30:00.000Z"),
      externalEvidence: {
        source: "GOOGLE_CLOUD_MONITORING",
        service: "texttospeech.googleapis.com",
        method: "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech",
        providerRunId: provider2,
        windowStart: "2026-09-05T02:05:45.000Z",
        windowEnd: "2026-09-05T02:06:45.000Z",
        observedRequestCount: 1,
        successfulRequestCount: 1,
      },
    });

    assert.equal(second.outcome, "AUTHORIZED");
    if (second.outcome !== "AUTHORIZED") return;
    assert.equal(second.value.outcome, "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE");

    const step = await pool.query<{
      status: string; attempt_count: number; reconciled_replay_count: number;
    }>(
      "SELECT status,attempt_count,reconciled_replay_count FROM step_runs WHERE id=$1",
      [voiceStepRunId],
    );
    assert.deepEqual(step.rows, [{
      status: "QUEUED",
      attempt_count: 2,
      reconciled_replay_count: 2,
    }]);

    const attempts = await pool.query<{
      attempt_number: number; status: string;
    }>(
      "SELECT attempt_number,status FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number",
      [voiceStepRunId],
    );
    assert.deepEqual(attempts.rows, [
      { attempt_number: 1, status: "FAILED" },
      { attempt_number: 2, status: "FAILED" },
      { attempt_number: 3, status: "QUEUED" },
    ]);

    const generation = await pool.query<{
      status: string; attempt_number: number; invalid_code: string | null;
    }>(
      "SELECT status,attempt_number,invalid_code FROM audio_master_generations WHERE id=$1",
      [generationId],
    );
    assert.deepEqual(generation.rows, [{
      status: "CREATING",
      attempt_number: 3,
      invalid_code: null,
    }]);
}

const provider3Id = "9a000000-0000-4000-8000-000000000014";
const provider4Id = "9a000000-0000-4000-8000-000000000016";
type StartInput = Parameters<typeof ttsRepository.start>[0];
async function voiceStartInput(id: string, attempt: number): Promise<StartInput> {
  const previous = await pool.query<{ metadata: StartInput["metadata"] }>(
    "SELECT metadata FROM provider_runs WHERE id=$1", [unknownProviderRunId]);
  assert.ok(previous.rows[0]);
  return { id, workspaceId: PILOT_FIXTURES.workspace.id, productionRunId,
    providerType: "TTS", providerName: "GOOGLE", operation: "media.generate_voice",
    requestFingerprint: String(attempt).repeat(64),
    startedAt: new Date("2026-09-05T11:46:22.254Z"),
    metadata: { ...previous.rows[0].metadata, attemptNumber: attempt, maxAttempts: attempt } };
}
function successInput(id: string, costId: string): Parameters<typeof ttsRepository.finalize>[0] {
  return { id, costLedgerEntryId: costId, workspaceId: PILOT_FIXTURES.workspace.id,
    productionRunId, providerType: "TTS", status: "SUCCEEDED", externalRequestId: null,
    inputCharacters: 11452, billableCharacters: 8167, chargeableCharacters: 8167,
    latencyMs: 11025, errorClassification: null, errorCode: null,
    finishedAt: new Date("2026-09-05T11:46:33.279Z"), costStatus: "ESTIMATED",
    quotaScopeKey: "google-test-scope", quotaPeriod: "2026-09", scopeAuthority: "UNKNOWN",
    pricingPolicy: officialGoogleNeural2TtsPricingPolicyV1,
    quotaPolicy: officialGoogleNeural2TtsQuotaPolicyV1 };
}
async function seedFailedThirdSuccess(): Promise<string> {
  await seedQueuedThirdAttempt();
  const attempt = (await pool.query<{ id: string; job_id: string }>(
    "SELECT id,job_id FROM job_attempts WHERE step_run_id=$1 AND attempt_number=3",
    [voiceStepRunId])).rows[0];
  assert.ok(attempt);
  const claim = await worker.claim({ workspaceId: PILOT_FIXTURES.workspace.id,
    workflowRunId, stepRunId: voiceStepRunId, stepKey: "media.generate_voice",
    jobId: attempt.job_id, queueName: "mediapilot-steps", attemptNumber: 3,
    workerId: "third-voice-worker", leaseDurationMs: 300000 });
  assert.equal(claim.outcome, "CLAIMED");
  await ttsRepository.start(await voiceStartInput(provider3Id, 3));
  await ttsRepository.finalize(successInput(provider3Id, "9a000000-0000-4000-8000-000000000015"));
  await pool.query(`UPDATE step_runs SET status='BLOCKED', lease_owner=NULL,
    lease_expires_at=NULL, error_code='MEDIA_PRODUCTION_UNEXPECTED_ERROR',
    error_details='{"classification":"PERMANENT","retryable":false}'::jsonb,
    finished_at=now(),version=version+1 WHERE id=$1`, [voiceStepRunId]);
  await pool.query(`UPDATE job_attempts SET status='FAILED',finished_at=now(),
    error_code='MEDIA_PRODUCTION_UNEXPECTED_ERROR' WHERE id=$1`, [attempt.id]);
  return attempt.id;
}
function fourthApprovalInput(attemptId: string): Parameters<typeof repository.reconcile>[0] {
  return { workspaceId: PILOT_FIXTURES.workspace.id, workflowRunId,
    stepRunId: voiceStepRunId, jobAttemptId: attemptId, reconciledBy: PILOT_FIXTURES.owner.id,
    correlationId, reason: "Explicit operator approval after verified 0029 and irrecoverable attempt 3 bytes.",
    now: new Date(), approval: { kind: "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE",
      scope: "S10BIS_019_ATTEMPT4_VOICE_RECOVERY", providerRunId: provider3Id,
      expectedNextAttempt: 4, exactlyOneProviderCall: true } };
}
test("fourth recovery rejects missing or wrong approval without mutating durable state", async () => {
  const attemptId = await seedFailedThirdSuccess();
  const valid = fourthApprovalInput(attemptId);
  const { approval: _approval, ...withoutApproval } = valid;
  const snapshot = async () => (await pool.query(`SELECT
    (SELECT to_jsonb(s) FROM step_runs s WHERE id=$1) AS step,
    (SELECT to_jsonb(g) FROM audio_master_generations g WHERE id=$2) AS generation,
    (SELECT jsonb_agg(to_jsonb(j) ORDER BY attempt_number) FROM job_attempts j WHERE step_run_id=$1) AS attempts`,
    [voiceStepRunId, generationId])).rows;
  const before = await snapshot();
  const invalids = [withoutApproval, ...[
    { providerRunId: unknownProviderRunId }, { scope: "WRONG" },
    { unsupportedApprovalField: true },
    { exactlyOneProviderCall: false }, { expectedNextAttempt: 5 },
  ].map((patch) => ({ ...valid, approval: { ...valid.approval, ...patch } }))];
  for (const input of invalids) {
    const result = await repository.reconcile(input as Parameters<typeof repository.reconcile>[0]);
    assert.notEqual(result.outcome, "AUTHORIZED");
    assert.deepEqual(await snapshot(), before);
  }
  const denied = await repository.reconcile({ ...valid, reconciledBy: viewerId });
  assert.equal(denied.outcome, "NOT_ALLOWED");
  const wrongRun = await repository.reconcile({ ...valid, workflowRunId: productionRunId });
  assert.notEqual(wrongRun.outcome, "AUTHORIZED");
  const wrongCorrelation = await repository.reconcile({ ...valid, correlationId: productionRunId });
  assert.notEqual(wrongCorrelation.outcome, "AUTHORIZED");
  assert.deepEqual(await snapshot(), before);
});
test("exact fourth approval is concurrent-idempotent and preserves all third-provider evidence", async () => {
  const attemptId = await seedFailedThirdSuccess();
  const input = fourthApprovalInput(attemptId);
  const generationBefore = (await pool.query("SELECT * FROM audio_master_generations WHERE id=$1", [generationId])).rows;
  const providerBefore = (await pool.query("SELECT * FROM provider_runs WHERE id=$1", [provider3Id])).rows;
  const [first, second] = await Promise.all([repository.reconcile(input), repository.reconcile(input)]);
  assert.equal(first.outcome, "AUTHORIZED");
  assert.deepEqual(second, first);
  if (first.outcome !== "AUTHORIZED") throw new Error("Expected authorization");
  assert.equal(first.value.outcome, "PROVIDER_SUCCESS_BYTES_IRRECOVERABLE");
  assert.deepEqual((await pool.query("SELECT * FROM audio_master_generations WHERE id=$1", [generationId])).rows, generationBefore);
  assert.deepEqual((await pool.query("SELECT * FROM provider_runs WHERE id=$1", [provider3Id])).rows, providerBefore);
  assert.deepEqual((await pool.query("SELECT attempt_number,status FROM job_attempts WHERE step_run_id=$1 ORDER BY attempt_number", [voiceStepRunId])).rows,
    [{attempt_number:1,status:"FAILED"},{attempt_number:2,status:"FAILED"},{attempt_number:3,status:"FAILED"},{attempt_number:4,status:"QUEUED"}]);
  assert.deepEqual((await pool.query("SELECT status,attempt_count,max_attempts,manual_retry_count,reconciled_replay_count FROM step_runs WHERE id=$1", [voiceStepRunId])).rows,
    [{status:"QUEUED",attempt_count:3,max_attempts:1,manual_retry_count:0,reconciled_replay_count:3}]);
  const missing = { ...input }; delete missing.approval;
  assert.notEqual((await repository.reconcile(missing)).outcome, "AUTHORIZED");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0063_channel_private_test_receipts");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0060_cockpit_browser_auth");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0059_youtube_oauth_audit_expiry");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0058_editorial_dossier_revisions");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0057_production_start_successors");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0056_thumbnail_profile_versions");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0055_explicit_production_start");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0054_editorial_browser_auth");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0053_editorial_review_decisions");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0052_editorial_dossiers");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0051_google_readiness_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0050_youtube_approved_upload_v2");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0049_youtube_authorized_data_erasure");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0048_youtube_quota");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0047_youtube_analytics");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0046_youtube_video_details");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0045_publication_attempts");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0044_youtube_resumable_upload_sessions");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0043_youtube_channel_verification");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0042_platform_connections_oauth_tokens");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0041_s10bis019_quality_retry_after_rights_schema");
assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0040_template_only_rights_evidence");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0039_s10bis019_subtitle_fontselect_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0038_s10bis019_subtitle_stderr_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0037_s10bis019_subtitle_timeout_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0036_s10bis019_warning_acceptance_retry_budget");
    assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0035_s10bis019_final_manual_retry_budget");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0034_render_video_subtitle_continuation");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0033_render_video_continuation");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0032_render_video_recovery");
  assert.equal((await runMigrations({ connectionString: databaseUrl!, direction: "down" })).rolledBack, "0031_render_variety_recovery");
  await assert.rejects(runMigrations({ connectionString: databaseUrl!, direction: "down" }), /fourth voice recovery evidence/);
  assert.deepEqual((await runMigrations({ connectionString: databaseUrl!, direction: "up" })).applied, ["0031_render_variety_recovery", "0032_render_video_recovery", "0033_render_video_continuation", "0034_render_video_subtitle_continuation", "0035_s10bis019_final_manual_retry_budget", "0036_s10bis019_warning_acceptance_retry_budget", "0037_s10bis019_subtitle_timeout_retry_budget", "0038_s10bis019_subtitle_stderr_retry_budget", "0039_s10bis019_subtitle_fontselect_retry_budget", "0040_template_only_rights_evidence", "0041_s10bis019_quality_retry_after_rights_schema", "0042_platform_connections_oauth_tokens", "0043_youtube_channel_verification", "0044_youtube_resumable_upload_sessions", "0045_publication_attempts", "0046_youtube_video_details", "0047_youtube_analytics", "0048_youtube_quota", "0049_youtube_authorized_data_erasure", "0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
});

test("attempt 4 provider persistence refuses absent durable operator authority", async () => {
  await seedFailedThirdSuccess();
  await assert.rejects(ttsRepository.start(await voiceStartInput(provider4Id, 4)));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM provider_runs WHERE id=$1", [provider4Id])).rows[0]?.n, 0);
});
test("authorized fourth financial finalization replaces only the winner link and retains successful attempt 3", async () => {
  const attemptId = await seedFailedThirdSuccess();
  assert.equal((await repository.reconcile(fourthApprovalInput(attemptId))).outcome, "AUTHORIZED");
  const next = (await pool.query<{job_id:string}>("SELECT job_id FROM job_attempts WHERE step_run_id=$1 AND attempt_number=4", [voiceStepRunId])).rows[0];
  assert.ok(next);
  const claim = await worker.claim({ workspaceId:PILOT_FIXTURES.workspace.id, workflowRunId,
    stepRunId:voiceStepRunId,stepKey:"media.generate_voice",jobId:next.job_id,
    queueName:"mediapilot-steps",attemptNumber:4,workerId:"fourth-voice-worker",leaseDurationMs:300000 });
  assert.equal(claim.outcome,"CLAIMED");
  const acquired=await new PostgresAudioMasterRepository(pool).acquire({
    id:generationId,workspaceId:PILOT_FIXTURES.workspace.id,productionRunId,workflowRunId,
    stepRunId:voiceStepRunId,scriptVersionId,generationKey:"amg-terminal-partial-provider",
    voiceConfigVersion:"voice-config-fr-mvp-v1",voiceConfigContentHash:"c".repeat(64),
    voiceProfileKey:"french-mvp-v1",ssmlBuilderVersion:"audio-master-ssml-v2",ssmlHash:"d".repeat(64),
    inputCharacters:11452,leaseOwner:"fourth-voice-worker",leaseDurationMs:300000,
    correlationId,attemptNumber:4,now:new Date(),
  });
  assert.equal(acquired.outcome,"ACQUIRED");
  const thirdBefore=(await pool.query("SELECT * FROM provider_runs WHERE id=$1",[provider3Id])).rows;
  const input=await voiceStartInput(provider4Id,4);
  await ttsRepository.start(input);
  await ttsRepository.start(input);
  await assert.rejects(ttsRepository.start({...input,id:"9a000000-0000-4000-8000-000000000099"}));
  const financial=successInput(provider4Id,"9a000000-0000-4000-8000-000000000017");
  const first=await ttsRepository.finalize(financial);
  assert.deepEqual(await ttsRepository.finalize(financial),first);
  assert.deepEqual((await pool.query("SELECT * FROM provider_runs WHERE id=$1",[provider3Id])).rows,thirdBefore);
  assert.equal((await pool.query("SELECT provider_run_id FROM audio_master_generations WHERE id=$1",[generationId])).rows[0]?.provider_run_id,provider4Id);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM cost_ledger_entries WHERE provider_run_id=$1",[provider4Id])).rows[0]?.n,1);
});
test("0030 rejects a fabricated count-three recovery without retained operator evidence", async () => {
  await seedFailedThirdSuccess();
  await assert.rejects(pool.query(`UPDATE step_runs SET status='QUEUED',
    reconciled_replay_count=3,error_code=NULL,started_at=NULL,finished_at=NULL,
    error_details=jsonb_build_object('reconciledReplayPending',true,
      'reconciliationOutcome','PROVIDER_SUCCESS_BYTES_IRRECOVERABLE',
      'reconciliationEvidenceHash',repeat('0',64)),version=version+1
    WHERE id=$1`,[voiceStepRunId]));
  assert.equal((await pool.query("SELECT reconciled_replay_count FROM step_runs WHERE id=$1",[voiceStepRunId])).rows[0]?.reconciled_replay_count,2);
});

test("fourth recovery preserves database-enforced immutable prior reconciliation evidence", async () => {
  const attemptId = await seedFailedThirdSuccess();
  const readProof = async () => (await pool.query(`SELECT reconciliation_evidence
    FROM job_attempts WHERE step_run_id=$1 AND attempt_number IN (1,2)
    ORDER BY attempt_number`, [voiceStepRunId])).rows;
  const before = await readProof();
  await assert.rejects(pool.query(`UPDATE job_attempts SET reconciliation_evidence =
    jsonb_set(reconciliation_evidence, '{evidenceHash}', to_jsonb(repeat('0', 64)))
    WHERE step_run_id=$1 AND attempt_number=2`, [voiceStepRunId]),
    /A final job attempt cannot be modified/);
  assert.deepEqual(await readProof(), before);
  assert.equal((await repository.reconcile(fourthApprovalInput(attemptId))).outcome, "AUTHORIZED");
  assert.deepEqual(await readProof(), before);
});
