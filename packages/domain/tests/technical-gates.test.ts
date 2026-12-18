import assert from "node:assert/strict";
import test from "node:test";

import { createTemplateVersionV1, type CreateTemplateVersionV1Input, createTechnicalGateObservationsV1, evaluateTechnicalGatesV1, officialSubtitleRenderPolicyV1, rehydrateTechnicalGateEvaluationV1, rehydrateTechnicalGateObservationsV1, technicalGateEvaluationMatchesTemplateV1, technicalGateKeysV1, technicalGatePolicyV1 } from "../src/index.js";

const hash = (letter: string) => letter.repeat(64);
function observations(overrides: Record<string, unknown> = {}) {
  const base = {
    schemaVersion: "technical-gate-observations.v1" as const,
    workspaceId: "workspace-s10-004",
    audio: { evidenceStatus: "VALID" as const, entirelySilent: false, decision: "PASS" as const, assessmentHash: hash("a") },
    video: { evidenceStatus: "VALID" as const, verdict: "PASS" as const, qualityReportHash: hash("b") },
    duration: { evidenceStatus: "VALID" as const, durationMs: 555_000 },
    file: { evidenceStatus: "VALID" as const, declaredSha256: hash("c"), declaredBytes: 100, observedSha256: hash("c"), observedBytes: 100 },
  };
  return createTechnicalGateObservationsV1({ ...base, ...overrides } as typeof base);
}

test("technical gates produce a versioned deterministic PASS only from complete valid evidence", () => {
  const input = observations(); const first = evaluateTechnicalGatesV1(input); const second = evaluateTechnicalGatesV1(rehydrateTechnicalGateObservationsV1(JSON.parse(JSON.stringify(input))));
  assert.equal(first.verdict, "PASS"); assert.deepEqual(first, second); assert.equal(first.policyContentHash, technicalGatePolicyV1.contentHash); assert.deepEqual(first.ruleResults.map((result) => result.ruleId), technicalGateKeysV1.map((key) => `technical.${key.toLowerCase().replaceAll("_", "-")}`)); assert.match(first.reportHash, /^[0-9a-f]{64}$/u); assert.deepEqual(rehydrateTechnicalGateEvaluationV1(JSON.parse(JSON.stringify(first)), input), first);
});

test("S6 review observations remain WARNING instead of being rewritten as blocking failures", () => {
  const report = evaluateTechnicalGatesV1(observations({ audio: { evidenceStatus: "VALID", entirelySilent: false, decision: "WARNING", assessmentHash: hash("a") }, duration: { evidenceStatus: "VALID", durationMs: 600_001 } }));
  assert.equal(report.verdict, "WARNING");
  assert.deepEqual(report.ruleResults.filter((result) => result.outcome === "FAIL").map((result) => [result.ruleId, result.impact, result.explanationCode]), [["technical.audio-quality", "WARNING", "TECHNICAL_AUDIO_REVIEW_REQUIRED"], ["technical.duration-range", "WARNING", "TECHNICAL_DURATION_REVIEW_REQUIRED"]]);
});

test("silent audio, failing quality, corrupt file, and absent proof are blocking failures", () => {
  const report = evaluateTechnicalGatesV1(observations({ audio: { evidenceStatus: "VALID", entirelySilent: true, decision: "PASS", assessmentHash: hash("a") }, video: { evidenceStatus: "VALID", verdict: "FAIL", qualityReportHash: hash("b") }, file: { evidenceStatus: "VALID", declaredSha256: hash("c"), declaredBytes: 100, observedSha256: hash("d"), observedBytes: 101 } }));
  assert.equal(report.verdict, "FAIL"); assert.deepEqual(report.ruleResults.filter((result) => result.outcome === "FAIL").map((result) => result.explanationCode), ["TECHNICAL_AUDIO_SILENT", "TECHNICAL_VIDEO_QC_FAIL", "TECHNICAL_FILE_CORRUPT"]);
  assert.equal(evaluateTechnicalGatesV1(observations({ file: { evidenceStatus: "MISSING", declaredSha256: null, declaredBytes: null, observedSha256: null, observedBytes: null } })).verdict, "FAIL");
});

test("technical observations accept the published subtitle maximum output byte range", () => {
  const bytes = 100_000_000;
  assert.ok(bytes > 86_400_000 && bytes <= officialSubtitleRenderPolicyV1.bounds.maximumOutputBytes);
  const input = observations({ file: { evidenceStatus: "VALID", declaredSha256: hash("c"), declaredBytes: bytes, observedSha256: hash("c"), observedBytes: bytes } });
  assert.equal(input.file.declaredBytes, bytes); assert.equal(evaluateTechnicalGatesV1(input).verdict, "PASS");
});

test("technical observations do not impose an unpublished 24-hour duration ceiling", () => {
  const input = observations({ duration: { evidenceStatus: "VALID", durationMs: 86_400_001 } });
  assert.equal(input.duration.durationMs, 86_400_001);
  assert.equal(evaluateTechnicalGatesV1(input).verdict, "WARNING");
});

test("multiple violations retain every gate result in deterministic policy order", () => {
  const report = evaluateTechnicalGatesV1(observations({ audio: { evidenceStatus: "MISSING", entirelySilent: null, decision: null, assessmentHash: null }, video: { evidenceStatus: "INVALID", verdict: null, qualityReportHash: null }, duration: { evidenceStatus: "MISSING", durationMs: null }, file: { evidenceStatus: "INVALID", declaredSha256: null, declaredBytes: null, observedSha256: null, observedBytes: null } }));
  assert.equal(report.verdict, "FAIL"); assert.deepEqual(report.ruleResults.map((result) => [result.ruleId, result.outcome]), [["technical.audio-evidence", "FAIL"], ["technical.audio-quality", "PASS"], ["technical.video", "FAIL"], ["technical.duration-evidence", "FAIL"], ["technical.duration-range", "PASS"], ["technical.file", "FAIL"]]);
});

test("rehydration rejects accessors, symbols, non-enumerable fields, foreign prototypes, sparse arrays, cycles, and tampering without running getters", () => {
  const valid = JSON.parse(JSON.stringify(observations())) as Record<string, unknown>;
  let getterReads = 0;
  Object.defineProperty(valid, "workspaceId", { enumerable: true, get() { getterReads += 1; return "workspace-s10-004"; } });
  assert.throws(() => rehydrateTechnicalGateObservationsV1(valid), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" }); assert.equal(getterReads, 0);
  const symbol = JSON.parse(JSON.stringify(observations())); Object.defineProperty(symbol, Symbol("x"), { enumerable: true, value: "x" }); assert.throws(() => rehydrateTechnicalGateObservationsV1(symbol), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  const hidden = JSON.parse(JSON.stringify(observations())); Object.defineProperty(hidden.audio, "hidden", { enumerable: false, value: true }); assert.throws(() => rehydrateTechnicalGateObservationsV1(hidden), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  const foreign = Object.assign(Object.create({ foreign: true }), JSON.parse(JSON.stringify(observations()))); assert.throws(() => rehydrateTechnicalGateObservationsV1(foreign), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  const report = evaluateTechnicalGatesV1(observations()); const sparse = JSON.parse(JSON.stringify(report)); sparse.ruleResults = new Array(1); assert.throws(() => rehydrateTechnicalGateEvaluationV1(sparse, observations()), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  const cyclic = JSON.parse(JSON.stringify(observations())) as Record<string, unknown>; cyclic.loop = cyclic; assert.throws(() => rehydrateTechnicalGateObservationsV1(cyclic), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  const forged = JSON.parse(JSON.stringify(observations())) as { contentHash: string }; forged.contentHash = hash("0"); assert.throws(() => rehydrateTechnicalGateObservationsV1(forged), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
});

function frozenTemplate(launch: boolean, overrides: Partial<CreateTemplateVersionV1Input> = {}) {
  return createTemplateVersionV1({
    templateVersionId: launch ? "frozen-documentary" : "frozen-standard",
    workspaceId: "workspace-s10-004",
    channelProfileId: "channel-s10-004",
    versionNumber: 1,
    templateVersion: "1.0.0",
    status: "PUBLISHED",
    canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
    duration: launch
      ? { formatClass: "DOCUMENTARY_LAUNCH", minimumDesiredMs: 480_000, targetMs: 600_000, maximumDesiredMs: 720_000, audioMasterAuthoritative: true }
      : { formatClass: "STANDARD", minimumDesiredMs: 510_000, targetMs: 555_000, maximumDesiredMs: 600_000, audioMasterAuthoritative: true },
    maximumConcurrentAssets: 3,
    zones: [
      { name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
      { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 450_000, maximumDurationMs: 660_000 },
      { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
    ],
    createdAt: "2026-08-03T12:00:00.000Z",
    publishedBy: "human-reviewer",
    publishedAt: "2026-08-03T12:01:00.000Z",
    ...overrides,
  });
}

test("final technical gate selects only the frozen documentary duration range", () => {
  const documentary = frozenTemplate(true);
  for (const [durationMs, verdict] of [[479_999, "WARNING"], [480_000, "PASS"], [720_000, "PASS"], [720_001, "WARNING"]] as const) {
    const input = observations({ duration: { evidenceStatus: "VALID", durationMs } });
    const report = evaluateTechnicalGatesV1(input, documentary);
    assert.equal(report.verdict, verdict);
    assert.equal(report.policyVersion, "1.1.0");
    assert.deepEqual(rehydrateTechnicalGateEvaluationV1(JSON.parse(JSON.stringify(report)), input, documentary), report);
    const duration = report.ruleResults.find((rule) => rule.ruleId === "technical.duration-range");
    assert.ok(duration);
    assert.deepEqual((duration.evidence as Record<string, unknown>).frozenTemplate,
      { templateVersionId: documentary.templateVersionId, contentHash: documentary.contentHash });
  }

  const outsideStandard = observations({ duration: { evidenceStatus: "VALID", durationMs: 700_000 } });
  assert.equal(evaluateTechnicalGatesV1(outsideStandard).verdict, "WARNING");
  assert.deepEqual(evaluateTechnicalGatesV1(outsideStandard, frozenTemplate(false)), evaluateTechnicalGatesV1(outsideStandard));
  const warning = observations({
    duration: { evidenceStatus: "VALID", durationMs: 700_000 },
    audio: { evidenceStatus: "VALID", entirelySilent: false, decision: "WARNING", assessmentHash: hash("a") },
  });
  assert.deepEqual(evaluateTechnicalGatesV1(warning, documentary).ruleResults
    .filter((rule) => rule.outcome === "FAIL").map((rule) => rule.explanationCode),
    ["TECHNICAL_AUDIO_REVIEW_REQUIRED"]);
});

test("final documentary technical evidence rejects a missing, different, or unverified template", () => {
  const input = observations();
  const documentary = frozenTemplate(true);
  const report = evaluateTechnicalGatesV1(input, documentary);
  const different = frozenTemplate(true, { templateVersion: "1.0.1" });
  assert.equal(technicalGateEvaluationMatchesTemplateV1(report, documentary.templateVersionId), true);
  assert.equal(technicalGateEvaluationMatchesTemplateV1(report, "another-frozen-template"), false);
  assert.deepEqual(evaluateTechnicalGatesV1(input, frozenTemplate(true, { status: "RETIRED" })), report);
  assert.throws(() => rehydrateTechnicalGateEvaluationV1(report, input), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  assert.throws(() => rehydrateTechnicalGateEvaluationV1(report, input, different), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  assert.throws(() => evaluateTechnicalGatesV1(input, frozenTemplate(true, { workspaceId: "foreign-workspace" })), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  assert.throws(() => evaluateTechnicalGatesV1(input, frozenTemplate(true, { status: "DRAFT", publishedAt: null, publishedBy: null })), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
  assert.throws(() => evaluateTechnicalGatesV1(input, { ...documentary, contentHash: hash("0") }), { code: "TECHNICAL_GATE_EVIDENCE_INVALID" });
});
