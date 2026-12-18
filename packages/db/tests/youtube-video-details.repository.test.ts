import {recordSyntheticDisclosureDecisionV1} from "@mediapilot/domain";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Pool } from "pg";
import { canonicalizeJsonValue, type YoutubeMetadataApprovalV1 } from "@mediapilot/application";
import { composeThumbnailVariantsV1, createFfprobeQualityPolicyV1, createFfprobeQualityReportV1, createQualityControlReportV1, officialThumbnailTemplateV1 } from "@mediapilot/domain";
import { thumbnailObjectKeyV1, youtubeMetadataApprovalHashV1 } from "@mediapilot/application";
import { editorialGateReport, qcProductionRun, rightsGateReport, technicalGateReport, thumbnailSelection } from "../../domain/tests/quality-control-fixture.js";
import { thumbnailRequest } from "../../domain/tests/thumbnail-fixture.js";
import { PostgresYoutubeMetadataApprovalRepository, PostgresYoutubeVideoDetailsAuthorityReader } from "../src/youtube/postgres-youtube-video-details.repository.js";

test("metadata approval rejects missing editorial membership before inspecting content", async () => {
  const statements: string[] = [];
  const pool = { async connect() { return {
    async query(sql: string) { statements.push(sql); return { rows: [], rowCount: 0 }; }, release() {},
  }; } } as unknown as Pool;
  await assert.rejects(new PostgresYoutubeMetadataApprovalRepository(pool).approve({
    workspaceId: "a", productionRunId: "b", scriptVersionId: "c", actorId: "d", metadata: {}, occurredAt: new Date(),
  }), { code: "YOUTUBE_METADATA_APPROVAL_FORBIDDEN" });
  assert.match(statements[1]!, /workspace_memberships/u);
  assert.equal(statements.some((sql) => sql.includes("script_versions")), false);
  assert.equal(statements.at(-1), "ROLLBACK");
});

test("details require confirmed upload before loading any editorial or thumbnail evidence", async () => {
  const statements: string[] = [];
  const pool = { async query(sql: string) { statements.push(sql); return { rows: [], rowCount: 0 }; } } as unknown as Pool;
  assert.equal(await new PostgresYoutubeVideoDetailsAuthorityReader(pool).findForDetails({
    workspaceId: "a", productionRunId: "b", platformConnectionId: "c", signal: new AbortController().signal,
  }), null);
  assert.equal(statements.length, 1);
  assert.match(statements[0]!, /attempt.status = 'CONFIRMED'/u);
  assert.match(statements[0]!, /attempt.confirmed_privacy_status = 'private'/u);
});

test("0046 preserves previous publication identity and protects authority on rollback", async () => {
  const up = await readFile(new URL("../migrations/0046_youtube_video_details.up.sql", import.meta.url), "utf8");
  const down = await readFile(new URL("../migrations/0046_youtube_video_details.down.sql", import.meta.url), "utf8");
  assert.doesNotMatch(up, /ALTER TABLE publications|UPDATE publications/iu);
  assert.match(up, /REFERENCES publication_attempts\(id\)/u);
  assert.match(up, /REFERENCES youtube_metadata_approvals\(id\)/u);
  assert.match(up, /OLD.phase IN \('CONFIRMED','BLOCKED'\)/u);
  assert.match(up, /NEW.version <> OLD.version \+ 1/u);
  assert.match(down, /IF EXISTS \(SELECT 1 FROM youtube_metadata_approvals\)/u);
  assert.match(down, /RAISE EXCEPTION 'Cannot roll back 0046/u);
});

const hash = (value: unknown): string => createHash("sha256").update(canonicalizeJsonValue(value)).digest("hex");
function approvalFixture() {
  const binding = qcProductionRun;
  const sha = "c".repeat(64);
  const physical = createFfprobeQualityReportV1({
    workspaceId: binding.workspaceId, mediaSha256: sha, mediaBytes: 100, runtimeReportHash: "d".repeat(64),
    policy: createFfprobeQualityPolicyV1({ schemaVersion: "ffprobe-quality-policy.v1", policyId: "mediapilot.final-media-quality.v1", policyVersion: "1",
      allowedContainers: ["mp4"], videoStreamCount: { minimum: 1, maximum: 1 },
      video: { codecs: ["h264"], profiles: ["High"], pixelFormats: ["yuv420p"], width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" },
      audioStreamCount: { minimum: 1, maximum: 1 }, subtitleStreamCount: { minimum: 0, maximum: 0 }, duration: { expectedMs: 60_000, toleranceMs: 0 } }),
    observations: { schemaVersion: "ffprobe-media-observations.v1", container: "mp4", durationMs: 60_000, videoStreamCount: 1, audioStreamCount: 1, subtitleStreamCount: 0,
      video: { codec: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" } },
  });
  const qualityControlInput = { schemaVersion: "create-quality-control-report.v1" as const, productionRun: binding,
    rights: [rightsGateReport()], editorial: editorialGateReport(), technical: technicalGateReport() };
  const payload = { schemaVersion: "pre-thumbnail-quality-evidence.v1" as const, workspaceId: binding.workspaceId, productionRunId: binding.productionRunId,
    workflowRunId: "workflow", stepRunId: "quality-step", finalMediaIdentity: "final-media.v1:test", finalMediaObjectKey: "workspaces/test/final.mp4",
    finalMediaSha256: sha, finalMediaBytes: 100, finalMediaManifestHash: "a".repeat(64), qualityReport: physical,
    qualityControlInput, qualityControlInputHash: hash(qualityControlInput) };
  const evidenceHash = hash(payload);
  const evidence = { ...payload, evidenceHash, evidenceId: `pre-thumbnail-quality-evidence.v1:${evidenceHash}` };
  const selection = thumbnailSelection();
  const decision = { decisionId:"review-id",reviewerId:"reviewer",syntheticDisclosure:recordSyntheticDisclosureDecisionV1({decision:"NOT_REQUIRED",reasons:["Explicit simulated editorial decision"],mediaTypes:["VIDEO"],provider:null,model:null,validUntil:null},{workspaceId:binding.workspaceId,channelProfileId:binding.channelProfileId,productionRunId:binding.productionRunId,finalMediaIdentity:evidence.finalMediaIdentity,finalMediaSha256:sha,productionReviewDecisionId:"review-id",decidedBy:"reviewer"},"2026-10-01T00:00:00.000Z"),schemaVersion: "production-review-decision.v1", decision: "APPROVE", workspaceId: binding.workspaceId,
    productionRunId: binding.productionRunId, storyId: binding.storyId, workflowRunId: "workflow", correlationId: "correlation",
    finalMediaIdentity: evidence.finalMediaIdentity, preThumbnailQualityEvidenceId: evidence.evidenceId,
    preThumbnailQualityEvidenceHash: evidence.evidenceHash, qualityControlInputHash: evidence.qualityControlInputHash,
    thumbnailSelection: selection };
  const row = { review_decision_id:"review-id",reviewer_id:"reviewer",workspace_id: binding.workspaceId, production_run_id: binding.productionRunId, story_id: binding.storyId,
    channel_profile_id: binding.channelProfileId, workflow_run_id: "workflow", correlation_id: "correlation",
    strategy_version_id: binding.strategyVersionId, template_version_id: binding.templateVersionId,
    artifact_id: "artifact", object_key: evidence.finalMediaObjectKey, sha256: sha, size_bytes: 100,
    duration_ms: 60_000, final_media_identity: evidence.finalMediaIdentity, evidence_snapshot: evidence,
    decision_snapshot: decision, quality_control_report: createQualityControlReportV1({ ...qualityControlInput, thumbnailSelection: selection }) };
  const scriptRef = { schemaVersion: "approved-script-version-ref.v1", scriptVersionId: "exact-script", storyId: binding.storyId,
    storyVersion: 1, factsVersion: 1, promptVersionId: "prompt", inputHash: "e".repeat(64), outputHash: "f".repeat(64),
    approvedBy: "reviewer", approvedAt: "2026-10-15T09:00:00.000Z", status: "APPROVED" };
  const scriptRow = { script_id: scriptRef.scriptVersionId, story_id: binding.storyId, story_version: 1, facts_version: 1,
    prompt_version_id: "prompt", input_hash: scriptRef.inputHash, output_hash: scriptRef.outputHash, provider_run_id: "provider",
    approved_by: "reviewer", approved_at: new Date(scriptRef.approvedAt), script_status: "APPROVED", review_output_ref: scriptRef,
    provider_workspace_id: binding.workspaceId, provider_operation: "script.generate-version", provider_status: "SUCCEEDED",
    provider_metadata: { correlationId: "correlation", promptVersion: "prompt", inputHash: scriptRef.inputHash },
    units_json: [{ id: "unit", position: 1, visualIntent: "Relevant visual", factIds: ["fact"] }] };
  const saved: { approval: YoutubeMetadataApprovalV1 | null } = { approval: null };
  const statements: string[] = [];
  const pool = { async connect() { return { release() {}, async query(sql: string, params: unknown[] = []) {
    statements.push(sql);
    if (sql.includes("FROM workspace_memberships")) return { rowCount: 1, rows: [{ role: "OWNER" }] };
    if (sql.includes("FROM production_runs p")) return { rowCount: 1, rows: [row] };
    if (sql.includes("FROM workflow_runs AS workflow")) return { rowCount: 1, rows: [scriptRow] };
    if (sql.includes("INSERT INTO youtube_metadata_approvals")) {
      saved.approval ??= JSON.parse(params[9] as string) as YoutubeMetadataApprovalV1;
      return { rowCount: 1, rows: [] };
    }
    if (sql.includes("SELECT approval_snapshot")) return { rowCount: 1, rows: [{ approval_snapshot: saved.approval }] };
    return { rowCount: 0, rows: [] };
  } }; } } as unknown as Pool;
  const input = { workspaceId: binding.workspaceId, productionRunId: binding.productionRunId, scriptVersionId: "exact-script", actorId: "owner",
    metadata: { title: "Approved title", description: "Approved description", tags: ["Media"], chapters: [], categoryId: null },
    occurredAt: new Date("2026-10-15T10:00:00.000Z") };
  return { row, scriptRow, saved, statements, pool, input };
}

test("approval uses frozen reviewed script and returns exact original snapshot on semantic replay", async () => {
  const fixture = approvalFixture();
  const repository = new PostgresYoutubeMetadataApprovalRepository(fixture.pool);
  const first = await repository.approve(fixture.input);
  const replay = await repository.approve({ ...fixture.input, occurredAt: new Date("2026-10-15T11:00:00.000Z") });
  assert.deepEqual(replay, first);
  assert.equal(first.scriptVersionId, "exact-script");
  assert.equal(first.scriptOutputHash, fixture.scriptRow.output_hash);
  await assert.rejects(repository.approve({ ...fixture.input, metadata: { ...fixture.input.metadata, title: "Changed title" } }), { code: "YOUTUBE_METADATA_APPROVAL_CONFLICT" });
  await assert.rejects(repository.approve({ ...fixture.input, actorId: "another-editor" }), { code: "YOUTUBE_METADATA_APPROVAL_CONFLICT" });
  assert.equal(fixture.saved.approval?.id, first.id);
  assert.ok(fixture.statements.some(sql => sql.includes("review.output_ref")));
  assert.equal(fixture.statements.some(sql => /latest|ORDER BY.*created_at/iu.test(sql)), false);
});

test("approval rejects alternate scripts, corrupt frozen evidence, divergent FinalMedia duration, and wrong human selection", async () => {
  const wrongScript = approvalFixture();
  await assert.rejects(new PostgresYoutubeMetadataApprovalRepository(wrongScript.pool).approve({ ...wrongScript.input, scriptVersionId: "new-latest-script" }), { code: "YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID" });
  const wrongHash = approvalFixture();
  wrongHash.scriptRow.review_output_ref = { ...wrongHash.scriptRow.review_output_ref, outputHash: "0".repeat(64) };
  await assert.rejects(new PostgresYoutubeMetadataApprovalRepository(wrongHash.pool).approve(wrongHash.input), { code: "YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID" });
  const wrongDuration = approvalFixture();
  wrongDuration.row.duration_ms = 61_000;
  await assert.rejects(new PostgresYoutubeMetadataApprovalRepository(wrongDuration.pool).approve(wrongDuration.input), { code: "YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID" });
  const wrongSelection = approvalFixture();
  wrongSelection.row.decision_snapshot.thumbnailSelection = { ...wrongSelection.row.decision_snapshot.thumbnailSelection, selectionHash: "0".repeat(64) };
  await assert.rejects(new PostgresYoutubeMetadataApprovalRepository(wrongSelection.pool).approve(wrongSelection.input), { code: "YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID" });
  for (const fixture of [wrongScript, wrongHash, wrongDuration, wrongSelection]) assert.equal(fixture.saved.approval, null);
});

test("approval bounds chapters against physical FinalMedia duration before any immutable write", async () => {
  const fixture = approvalFixture();
  await assert.rejects(new PostgresYoutubeMetadataApprovalRepository(fixture.pool).approve({ ...fixture.input,
    metadata: { ...fixture.input.metadata, description: "0:00 One\n0:30 Two\n1:00 Three",
      chapters: [{ startSeconds: 0, title: "One" }, { startSeconds: 30, title: "Two" }, { startSeconds: 60, title: "Three" }] },
  }), { code: "YOUTUBE_METADATA_APPROVAL_INVALID" });
  assert.equal(fixture.saved.approval, null);
});

async function readerFixture() {
  const fixture = approvalFixture();
  const approval = await new PostgresYoutubeMetadataApprovalRepository(fixture.pool).approve(fixture.input);
  const request = thumbnailRequest();
  const variants = composeThumbnailVariantsV1(request);
  const binding = qcProductionRun;
  const candidates = { schemaVersion: "thumbnail-candidate-set.v1", workspaceId: binding.workspaceId, channelProfileId: binding.channelProfileId,
    productionRunId: binding.productionRunId as string, workflowRunId: "workflow", stepRunId: "thumbnail-step", storyId: binding.storyId,
    title: request.title, presentationProfileId: "profile", presentationProfileHash: "a".repeat(64), templateHash: officialThumbnailTemplateV1.contentHash,
    variants: variants.map(variant => ({ variant, objectKey: thumbnailObjectKeyV1(binding.workspaceId, binding.channelProfileId, variant), sha256: variant.svgSha256, bytes: variant.svgBytes })) };
  Object.assign(fixture.row.decision_snapshot, { thumbnailCandidateSet: candidates });
  const { decisionHash: _hash, ...composition } = request.visual.rightsDecision;
  const independent = { ...composition, decisionId: "publication-rights", usePurpose: "PUBLICATION" };
  const publication = { ...independent, decisionHash: hash(independent) };
  const state = { approval, candidates, rights: [publication] };
  const sqlCalls: string[] = [];
  const pool = { async query(sql: string) {
    sqlCalls.push(sql);
    if (sql.includes("FROM publications publication")) return { rowCount: 1, rows: [{ publication_id: "publication", upload_attempt_id: "upload-attempt",
      external_video_id: "abcdefghijk", external_channel_id: "UC" + "a".repeat(22), artifact_id: fixture.row.artifact_id,
      story_id: binding.storyId, channel_profile_id: binding.channelProfileId }] };
    if (sql.includes("FROM production_runs AS production")) return { rowCount: 1, rows: [{ ...fixture.row,
      story_title: "Legacy Story title", artifact_sha256: fixture.row.sha256, total_bytes: fixture.row.size_bytes }] };
    if (sql.includes("FROM production_runs p")) return { rowCount: 1, rows: [fixture.row] };
    if (sql.includes("FROM workflow_runs AS workflow")) return { rowCount: 1, rows: [fixture.scriptRow] };
    if (sql.includes("SELECT approval_snapshot")) return { rowCount: 1, rows: [{ approval_snapshot: state.approval }] };
    if (sql.includes("SELECT candidate_snapshot")) return { rowCount: 1, rows: [{ candidate_snapshot: state.candidates }] };
    if (sql.includes("FROM asset_catalog_rights_decisions")) return { rowCount: state.rights.length, rows: state.rights.map(decision => ({
      decision_snapshot: decision, decision_hash: decision.decisionHash, use_context_snapshot: decision.useContext,
    })) };
    throw new Error("Unexpected read query");
  } } as unknown as Pool;
  const input = { workspaceId: binding.workspaceId, productionRunId: binding.productionRunId, platformConnectionId: "connection", signal: new AbortController().signal };
  return { ...fixture, state, sqlCalls, readerPool: pool, command: input };
}

test("details reconstruct exact approved metadata, human thumbnail winner, independent publication Rights and physical duration", async () => {
  const fixture = await readerFixture();
  const authority = await new PostgresYoutubeVideoDetailsAuthorityReader(fixture.readerPool).findForDetails(fixture.command);
  assert.ok(authority);
  assert.equal(authority.publicationId, "publication");
  assert.equal(authority.videoId, "abcdefghijk");
  assert.equal(authority.durationSeconds, 60);
  assert.equal(authority.scriptVersionId, "exact-script");
  assert.equal(authority.approval.metadata.title, "Approved title");
  assert.equal(authority.thumbnail.variant.variantId, "thumbnail-b");
  assert.equal(authority.thumbnail.publicationRights.usePurpose, "PUBLICATION");
  assert.ok(fixture.sqlCalls.some(sql => sql.includes("use_purpose='PUBLICATION'")));
});

test("details fail closed for missing or ambiguous independent publication Rights", async () => {
  const fixture = await readerFixture();
  const reader = new PostgresYoutubeVideoDetailsAuthorityReader(fixture.readerPool);
  const original = fixture.state.rights[0]!;
  fixture.state.rights = [];
  assert.equal(await reader.findForDetails(fixture.command), null);
  fixture.state.rights = [original, original];
  assert.equal(await reader.findForDetails(fixture.command), null);
  const { decisionHash: _hash, ...base } = original;
  const composition = { ...base, usePurpose: "THUMBNAIL_COMPOSITION" };
  fixture.state.rights = [{ ...composition, decisionHash: hash(composition) }];
  await assert.rejects(reader.findForDetails(fixture.command));
});

test("details reject rehashed approval for a different script and candidate graph substitution", async () => {
  const fixture = await readerFixture();
  const { contentHash: _hash, ...base } = fixture.state.approval;
  const changed = { ...base, scriptVersionId: "another-script" };
  fixture.state.approval = { ...changed, contentHash: youtubeMetadataApprovalHashV1(changed) };
  await assert.rejects(new PostgresYoutubeVideoDetailsAuthorityReader(fixture.readerPool).findForDetails(fixture.command));
  const other = await readerFixture();
  other.state.candidates = { ...other.state.candidates, productionRunId: "foreign-production" };
  await assert.rejects(new PostgresYoutubeVideoDetailsAuthorityReader(other.readerPool).findForDetails(other.command));
});
