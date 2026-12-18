import assert from "node:assert/strict";
import test from "node:test";

import type {
  ReconcileStepJobInput,
  ReconcileStepJobResult,
  StepJobReconciliationRepository,
} from "@mediapilot/application";

import { buildApp } from "../src/app.js";
import {
  FakeApiActorRepository,
  testActorId,
} from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const workflowRunId = "22222222-2222-4222-8222-222222222222";
const stepRunId = "33333333-3333-4333-8333-333333333333";
const jobAttemptId = "44444444-4444-4444-8444-444444444444";
const correlationId = "55555555-5555-4555-8555-555555555555";
const authorization = `Bearer ${"runtime-operator-token-".padEnd(40, "x")}`;

class FakeReconciliationRepository implements StepJobReconciliationRepository {
  public input: ReconcileStepJobInput | null = null;

  public async reconcile(input: ReconcileStepJobInput): Promise<ReconcileStepJobResult> {
    this.input = input;
    return {
      outcome: "AUTHORIZED",
      value: {
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId,
        stepRunId: input.stepRunId,
        jobAttemptId: input.jobAttemptId,
        replayAuthorizedAt: input.now,
        evidenceHash: "a".repeat(64),
        outcome: "NO_PROVIDER_CALL",
      },
    };
  }
}

function url(): string {
  return `/api/v1/workflows/${workflowRunId}/steps/${stepRunId}/attempts/${jobAttemptId}/reconcile`;
}

test("authenticated operators bind durable actor and correlation identities", async (context) => {
  const repository = new FakeReconciliationRepository();
  const actors = new FakeApiActorRepository("OPERATOR");
  const app = buildApp({
    logger: false,
    apiActorRepository: actors,
    stepJobReconciliationRepository: repository,
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url: url(),
    headers: {
      authorization,
      "x-correlation-id": correlationId,
    },
    payload: { workspaceId, reason: "Verified no provider call occurred." },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(repository.input?.reconciledBy, testActorId);
  assert.equal(repository.input?.correlationId, correlationId);
  assert.equal(repository.input?.workspaceId, workspaceId);
  assert.equal(repository.input?.jobAttemptId, jobAttemptId);
});

test("unauthenticated and wrong-role recovery is denied before persistence", async (context) => {
  const repository = new FakeReconciliationRepository();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository("VIEWER"),
    stepJobReconciliationRepository: repository,
  });
  context.after(async () => app.close());

  const unauthenticated = await app.inject({
    method: "POST",
    url: url(),
    headers: { "x-correlation-id": correlationId },
    payload: { workspaceId, reason: "Verified no provider call occurred." },
  });
  assert.equal(unauthenticated.statusCode, 401);

  const unauthorized = await app.inject({
    method: "POST",
    url: url(),
    headers: { authorization, "x-correlation-id": correlationId },
    payload: { workspaceId, reason: "Verified no provider call occurred." },
  });
  assert.equal(unauthorized.statusCode, 403);
  assert.equal(repository.input, null);
});

test("reconciliation rejects caller-supplied privileged identities", async (context) => {
  const repository = new FakeReconciliationRepository();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository("OPERATOR"),
    stepJobReconciliationRepository: repository,
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url: url(),
    headers: { authorization, "x-correlation-id": correlationId },
    payload: {
      workspaceId,
      reason: "Verified no provider call occurred.",
      reconciledBy: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      correlationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    },
  });
  assert.equal(response.statusCode, 422);
  assert.equal(repository.input, null);
});

test("partial TTS external evidence is strictly bound to the reconciliation input", async (context) => {
  const repository = new FakeReconciliationRepository();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository("OWNER"),
    stepJobReconciliationRepository: repository,
  });
  context.after(async () => app.close());
  const externalEvidence = {
    source: "GOOGLE_CLOUD_MONITORING" as const,
    service: "texttospeech.googleapis.com" as const,
    method: "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech" as const,
    providerRunId: "66666666-6666-4666-8666-666666666666",
    windowStart: "2026-09-04T17:08:51.001Z",
    windowEnd: "2026-09-04T17:09:51.000Z",
    observedRequestCount: 1 as const,
    successfulRequestCount: 1 as const,
  };
  const response = await app.inject({
    method: "POST",
    url: url(),
    headers: { authorization, "x-correlation-id": correlationId },
    payload: { workspaceId, reason: "Externally reconciled partial TTS effect.", externalEvidence },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(repository.input?.externalEvidence, externalEvidence);
});
test("partial TTS external evidence rejects forged authority before persistence", async (context) => {
  const repository = new FakeReconciliationRepository();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository("OWNER"),
    stepJobReconciliationRepository: repository,
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url: url(),
    headers: { authorization, "x-correlation-id": correlationId },
    payload: {
      workspaceId,
      reason: "Externally reconciled partial TTS effect.",
      externalEvidence: {
        source: "GOOGLE_CLOUD_MONITORING",
        service: "texttospeech.googleapis.com",
        method: "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech",
        providerRunId: "66666666-6666-4666-8666-666666666666",
        windowStart: "2026-09-04T17:08:51.001Z",
        windowEnd: "2026-09-04T17:09:51.000Z",
        observedRequestCount: 2,
        successfulRequestCount: 1,
      },
    },
  });
  assert.equal(response.statusCode, 422);
  assert.equal(repository.input, null);
});

test("irrecoverable successful-provider approval is parsed exactly and bound to reconciliation", async (context) => {
  const repository = new FakeReconciliationRepository();
  const app = buildApp({
    logger: false,
    apiActorRepository: new FakeApiActorRepository("OWNER"),
    stepJobReconciliationRepository: repository,
  });
  context.after(async () => app.close());
  const approval = {
    kind: "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE",
    scope: "S10BIS_019_ATTEMPT4_VOICE_RECOVERY",
    providerRunId: "66666666-6666-4666-8666-666666666666",
    expectedNextAttempt: 4,
    exactlyOneProviderCall: true,
  };
  const response = await app.inject({
    method: "POST",
    url: url(),
    headers: { authorization, "x-correlation-id": correlationId },
    payload: {
      workspaceId,
      reason: "Approved one final provider call after irrecoverable response bytes.",
      approval,
    },
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(repository.input?.approval, approval);
});

test("fourth approval rejects malformed, extra and coerced fields before persistence", async (context) => {
  const repository = new FakeReconciliationRepository();
  const app = buildApp({ logger: false,
    apiActorRepository: new FakeApiActorRepository("OWNER"),
    stepJobReconciliationRepository: repository });
  context.after(async () => app.close());
  const valid = { kind: "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE",
    scope: "S10BIS_019_ATTEMPT4_VOICE_RECOVERY",
    providerRunId: "66666666-6666-4666-8666-666666666666",
    expectedNextAttempt: 4, exactlyOneProviderCall: true };
  const cases: unknown[] = [null, false, "approved", [], {},
    ...[{ scope: "OTHER" }, { kind: "OTHER" }, { providerRunId: "invalid" },
      { expectedNextAttempt: 5 }, { expectedNextAttempt: "4" },
      { exactlyOneProviderCall: false }, { exactlyOneProviderCall: "true" },
      { actorId: testActorId }].map((patch) => ({ ...valid, ...patch }))];
  for (const key of Object.keys(valid)) {
    const missing = { ...valid } as Record<string, unknown>; delete missing[key]; cases.push(missing);
  }
  for (const approval of cases) {
    const response = await app.inject({ method: "POST", url: url(),
      headers: { authorization, "x-correlation-id": correlationId },
      payload: { workspaceId, reason: "Reject malformed fourth recovery authorization.", approval } });
    assert.equal(response.statusCode, 422, JSON.stringify(approval));
    assert.equal(repository.input, null);
  }
});
