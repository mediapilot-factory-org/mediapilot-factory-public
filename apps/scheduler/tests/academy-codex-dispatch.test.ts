import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { codexCloudExecutionChallenge } from "@mediapilot/application";
import type { CodexCloudDispatchClaim, CodexCloudDispatchScope } from "@mediapilot/db";
import { createAcademyCodexDispatchIteration, type AcademyDispatchApproval, type AuthenticatedAcademyDispatchController } from "../src/recovery/academy-codex-dispatch.js";
import { PreS11DagProgressionRecoveryRunner } from "../src/recovery/pre-s11-dag-progression-recovery-runner.js";
import { runScheduler } from "../src/server.js";
import { createAcademyTestDispatchRunner } from "../src/operations/academy-test-scheduler.js";
import { RuntimeReadiness } from "../src/operations/runtime-readiness-server.js";

function fixture() {
  const repositorySha = "a".repeat(40);
  const binding = {
    workspaceId: randomUUID(), workflowRunId: randomUUID(), attemptId: randomUUID(),
    stepRunId: randomUUID(), channelId: randomUUID(), missionId: randomUUID(),
    executorId: "codex-vps:fixture-thread", roleId: "PENELOPE", mandateVersion: "1", inputVersion: "1",
    claimVersion: 1, leaseOwner: "worker",
  };
  const coreFence = {lockId: randomUUID(), revision: "7", expiresAt: Date.now() + 90_000};
  const claim: CodexCloudDispatchClaim = {
    dispatchId: randomUUID(), claimId: randomUUID(), binding, repositorySha, coreFence,
    challengeSha256: codexCloudExecutionChallenge(binding, repositorySha),
  };
  const scope: CodexCloudDispatchScope = {
    dispatchId: claim.dispatchId, workspaceId: binding.workspaceId, workflowRunId: binding.workflowRunId,
    attemptId: binding.attemptId, executorId: binding.executorId, challengeSha256: claim.challengeSha256, repositorySha,
  };
  const approval: AcademyDispatchApproval = {
    scope, environment: "TEST", ownerAuthorized: true, coreJournalVerified: true, previousBatchClosed: true,
    coreFence,
    expiresAt: Date.now() + 60_000, accountId: "fixture-account", authMode: "chatgpt", paidFallbackAllowed: false, quotaObservedAt: Date.now(),
    rateLimits: {
      primary: { windowDurationMins: 300, usedPercent: 20, resetsAt: Math.ceil(Date.now() / 1000) + 60 },
      secondary: { windowDurationMins: 10080, usedPercent: 61, resetsAt: Math.ceil(Date.now() / 1000) + 60 },
      credits: { hasCredits: false, unlimited: false },
    },
  };
  const actions: string[] = [];
  const state = {approval: approval as AcademyDispatchApproval | null, claimed: false, active: true};
  const repository = {
    async claimNext(target?: CodexCloudDispatchScope, fence?: CodexCloudDispatchClaim["coreFence"]) {
      actions.push("claim");
      assert.deepEqual(fence, coreFence);
      assert.deepEqual(target, scope);
      if (state.claimed) return null;
      state.claimed = true;
      return claim;
    },
    async findActiveClaim(target: CodexCloudDispatchScope) {
      assert.deepEqual(target, scope);
      return state.claimed && state.active ? claim : null;
    },
  };
  const controller: AuthenticatedAcademyDispatchController = {
    async nextApprovedDispatch() { return state.approval; },
    async startClaimedDispatch(active) { assert.deepEqual(active, claim); actions.push("start"); },
    async reconcileClaimedDispatch(active) { assert.deepEqual(active, claim); actions.push("reconcile"); },
  };
  return {approval, actions, state, repository, controller, repositorySha, signal: new AbortController().signal};
}

test("a fresh approved claim starts once and a restarted Scheduler only reconciles it", async () => {
  const f = fixture();
  await createAcademyCodexDispatchIteration(f)(f.signal);
  await createAcademyCodexDispatchIteration(f)(f.signal);
  assert.deepEqual(f.actions, ["claim", "start", "reconcile"]);
  f.state.active = false;
  await createAcademyCodexDispatchIteration(f)(f.signal);
  assert.deepEqual(f.actions, ["claim", "start", "reconcile", "claim"]);
});

test("a lost provider response is reconciled on restart and not submitted a second time", async () => {
  const f = fixture();
  const start = f.controller.startClaimedDispatch;
  f.controller.startClaimedDispatch = async (...args) => { await start(...args); throw Error("disconnected"); };
  await assert.rejects(createAcademyCodexDispatchIteration(f)(f.signal), /disconnected/u);
  await createAcademyCodexDispatchIteration(f)(f.signal);
  assert.deepEqual(f.actions, ["claim", "start", "reconcile"]);
});

test("missing Core permission, lock, TEST restriction or scope never reaches the claim", async () => {
  const f = fixture();
  const tick = createAcademyCodexDispatchIteration(f);
  f.state.approval = null;
  await tick(f.signal);
  for (const override of [
    {environment: "LIVE"}, {ownerAuthorized: false}, {coreJournalVerified: false}, {previousBatchClosed: false},
    {coreFence: {...f.approval.coreFence, expiresAt: Date.now() - 1}},
    {expiresAt: Date.now() - 1}, {scope: {...f.approval.scope, repositorySha: "b".repeat(40)}},
    {scope: {...f.approval.scope, executorId: "codex-cloud:fixture-thread"}},
  ]) {
    f.state.approval = {...f.approval, ...override} as AcademyDispatchApproval;
    await assert.rejects(tick(f.signal), /ACADEMY_DISPATCH_ACCESS_DENIED/u);
  }
  assert.deepEqual(f.actions, []);
});

test("the latest authenticated weekly and shorter windows must leave included quota and prohibit paid fallback", async () => {
  const f = fixture();
  const tick = createAcademyCodexDispatchIteration(f);
  const limits = f.approval.rateLimits!;
  for (const override of [
    {authMode: "apiKey"}, {paidFallbackAllowed: true}, {quotaObservedAt: Date.now() - 31_000},
    {rateLimits: {...limits, secondary: null}},
    {rateLimits: {...limits, secondary: {...limits.secondary, usedPercent: 100}}},
    {rateLimits: {...limits, primary: {...limits.primary, usedPercent: 100}}},
    {rateLimits: {...limits, credits: {hasCredits: true, unlimited: false}}},
  ]) {
    f.state.approval = {...f.approval, ...override} as AcademyDispatchApproval;
    await assert.rejects(tick(f.signal), /ACADEMY_DISPATCH_INCLUDED_QUOTA_UNAVAILABLE/u);
  }
  assert.deepEqual(f.actions, []);
});

test("included usage remains available until provider exhaustion", async () => {
  for (const usedPercent of [84.9, 85, 90, 94, 95, 99, 99.9]) {
    const f = fixture();
    const limits = f.approval.rateLimits!;
    f.state.approval = {...f.approval, rateLimits: {...limits,
      primary: {...limits.primary!, usedPercent},
      secondary: {...limits.secondary!, usedPercent}}};
    await createAcademyCodexDispatchIteration(f)(f.signal);
    assert.deepEqual(f.actions, ["claim", "start"]);
  }
});

test("an authorized request can start after fresh included quota renews", async () => {
  const f = fixture();
  const limits = f.approval.rateLimits!;
  f.state.approval = {...f.approval, rateLimits: {...limits,
    secondary: {...limits.secondary!, usedPercent: 100}}};
  const tick = createAcademyCodexDispatchIteration(f);
  await assert.rejects(tick(f.signal), /ACADEMY_DISPATCH_INCLUDED_QUOTA_UNAVAILABLE/u);
  assert.deepEqual(f.actions, []);
  f.state.approval = {...f.approval, quotaObservedAt: Date.now(), rateLimits: {...limits,
    secondary: {...limits.secondary!, usedPercent: 0}}};
  await tick(f.signal);
  assert.deepEqual(f.actions, ["claim", "start"]);
});

test("healthy Academy TEST readiness still requires the existing authenticated dispatch fence", async () => {
  for (const unauthorized of ["LIVE", "quota", "no-approval", "approved"] as const) {
    const f = fixture();
    if (unauthorized === "LIVE") f.state.approval = {...f.approval, environment: "LIVE"} as unknown as AcademyDispatchApproval;
    if (unauthorized === "quota") {
      f.state.approval = {...f.approval, rateLimits: {...f.approval.rateLimits!,
        secondary: {...f.approval.rateLimits!.secondary!, usedPercent: 100}}};
    }
    if (unauthorized === "no-approval") f.state.approval = null;
    const abort = new AbortController();
    const tick = createAcademyCodexDispatchIteration(f);
    const readiness = new RuntimeReadiness([{name: "academy", async check() {}}]);
    const runner = createAcademyTestDispatchRunner(readiness, async signal => {
      await tick(signal);
      abort.abort();
    }, () => abort.abort(), 1);
    await runner.run(abort.signal);
    assert.deepEqual(f.actions, unauthorized === "approved" ? ["claim", "start"] : []);
  }
});

test("a PostgreSQL claim with a different recorded fence cannot be started", async () => {
  const f = fixture();
  const find = f.repository.findActiveClaim;
  f.repository.findActiveClaim = async target => {
    const claim = await find(target);
    return claim ? {...claim, coreFence: {...f.approval.coreFence, revision: "8"}} : null;
  };
  await createAcademyCodexDispatchIteration(f)(f.signal);
  assert.deepEqual(f.actions, ["claim"]);
});

test("an existing claim can be reconciled without quota and never makes a new claim", async () => {
  const f = fixture();
  f.state.claimed = true;
  f.state.approval = {...f.approval, authMode: null, quotaObservedAt: null, rateLimits: null};
  await createAcademyCodexDispatchIteration(f)(f.signal);
  assert.deepEqual(f.actions, ["reconcile"]);
});

test("an abort between durable claim and provider call prevents start and leaves the claim for reconciliation", async () => {
  const f = fixture();
  const abort = new AbortController();
  const find = f.repository.findActiveClaim;
  f.repository.findActiveClaim = target => { if (f.state.claimed) abort.abort(); return find(target); };
  await assert.rejects(createAcademyCodexDispatchIteration(f)(abort.signal), {name: "AbortError"});
  assert.deepEqual(f.actions, ["claim"]);
  f.repository.findActiveClaim = find;
  await createAcademyCodexDispatchIteration(f)(f.signal);
  assert.deepEqual(f.actions, ["claim", "reconcile"]);
});

test("dispatch shares the Scheduler recovery poll and a denied operation leaves the next iteration available", async () => {
  const abort = new AbortController();
  const events: string[] = [];
  const result = {selectedCount: 0, progressedCount: 0, queuedJobCount: 0, terminalizedCount: 0, failures: []};
  const runner = new PreS11DagProgressionRecoveryRunner({async execute() { events.push("recovery"); return result; }}, {
    batchSize: 1, pollIntervalMs: 1000,
    academyDispatch: {
      async execute() {
        events.push("dispatch");
        if (events.length === 2) throw Error("denied");
        abort.abort();
      },
      onError() { events.push("denied"); },
    },
    async sleep() { events.push("sleep"); },
  });
  await runner.run(abort.signal);
  assert.deepEqual(events, ["recovery", "dispatch", "denied", "sleep", "recovery", "dispatch"]);
});

test("a stalled controller times out without blocking or overlapping the next recovery iteration", async context => {
  const abort = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  context.mock.method(AbortSignal, "timeout", () => timeout(10));
  const events: string[] = [];
  const stalled = Promise.withResolvers<void>();
  const result = {selectedCount: 0, progressedCount: 0, queuedJobCount: 0, terminalizedCount: 0, failures: []};
  let polls = 0;
  const runner = new PreS11DagProgressionRecoveryRunner({async execute() {
    events.push("recovery");
    if (++polls === 3) abort.abort();
    return result;
  }}, {
    batchSize: 1, pollIntervalMs: 1000,
    academyDispatch: {
      async execute() { events.push("dispatch"); await stalled.promise; },
      onError(error) { assert.equal((error as Error).name, "TimeoutError"); events.push("timeout"); },
    },
    async sleep() { events.push("sleep"); },
  });
  try {
    await runner.run(abort.signal);
    assert.deepEqual(events, ["recovery", "dispatch", "timeout", "sleep", "recovery", "sleep", "recovery"]);
  } finally {
    stalled.resolve();
  }
});

test("the normal Scheduler entry point refuses activation without the authenticated controller", async () => {
  const name = "MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED";
  const previous = process.env[name];
  process.env[name] = "true";
  try {
    await assert.rejects(runScheduler(), /ACADEMY_DISPATCH_AUTHENTICATED_CONTROLLER_REQUIRED/u);
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
});
