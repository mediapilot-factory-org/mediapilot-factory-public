import { applyRecordedRenderVarietyRecoveryV1, buildRenderPlanSourceV1 } from "@mediapilot/application";
import { DomainError, evaluateVarietyV1 } from "@mediapilot/domain";
import { readRenderVarietyRecovery, assertRenderVarietyRecoveryUse } from "./render-variety-recovery-evidence.js";
import { PostgresAssetResolutionSnapshotRepository } from "../media-production/postgres-asset-resolution-snapshot.repository.js";
import {
  PRE_S11_WORKFLOW_DEFINITION_ID,
  S11_PRIVATE_WORKFLOW_AUTHORITY,S11_UPLOAD_WORKFLOW_AUTHORITY_V2,
  type ApprovedRenderScriptAuthority,
  type ReadyRenderAudioMasterAuthority,
  type RenderAssetAuthorityReader,
  type RenderPipelineAuthorityReader,
  type RenderPipelineRuntimeAuthority,
  type RenderPlanBuildAuthority,
  type RenderVideoAuthority,
} from "@mediapilot/application";
import {
  approvedVarietyPolicyV1,
  createScriptVersion,
  createNarrativeTiming,
  rehydrateRenderPlanFreezeV1,
  type NarrativeTiming,
  type RenderPlanFreezeV1,
  type ScriptVersion,
  type ScriptUnit,
  type VarietyComparableRenderPlanV1,
} from "@mediapilot/domain";
import type { Pool, QueryResultRow } from "pg";

import { PostgresApprovedScriptForAudioReader } from "../audio-master/postgres-approved-script-for-audio.reader.js";
import { PostgresTemplateVersionAuthorityRepository } from "../authority/postgres-template-version-authority.repository.js";
import { PostgresStrategyVersionRepository } from "../authority/postgres-strategy-version.repository.js";
import { PostgresRenderAssetAuthorityReader } from "./postgres-render-asset-authority.reader.js";

interface RuntimeRow extends QueryResultRow {
  workflow_run_id: string;
  production_run_id: string;
  workspace_id: string;
  channel_profile_id: string;
  story_id: string;
  step_run_id: string;
  step_key: "render.build_plan" | "render.video";
  correlation_id: string;
  strategy_version_id: string;
  template_version_id: string;
  production_created_at: Date;
  workflow_status: "RUNNING";
  production_status: "RUNNING";
}

interface AudioTimingRow extends QueryResultRow {
  generation_id: string;
  workspace_id: string;
  production_run_id: string;
  workflow_run_id: string;
  script_version_id: string;
  voice_config_version: string;
  artifact_id: string;
  object_key: string;
  size_bytes: string | number;
  sha256: string;
  duration_ms: string | number;
  timing_id: string;
  timing_schema_version: string;
  mapper_version: string;
  estimation_algorithm_version: string;
  ssml_builder_version: string;
  provenance: NarrativeTiming["provenance"];
  timing_hash: string;
  timing_created_at: Date;
  timing_ready_at: Date;
}

interface TimingUnitRow extends QueryResultRow {
  script_unit_id: string;
  position: number;
  unit_type: NarrativeTiming["units"][number]["unitType"];
  mark_name: string;
  start_ms: string | number;
  end_ms: string | number;
  duration_ms: string | number;
  provenance: NarrativeTiming["provenance"];
  provider_time_ms: string | number | null;
}

interface ScriptRow extends QueryResultRow {
  id: string; story_id: string; version_number: number; format_key: string; prompt_version_id: string;
  provider_run_id: string | null; language: string; story_version: number; facts_version: number;
  output_schema_id: string; input_hash: string; output_hash: string; structured_output: ScriptVersion["structuredOutput"];
  title_candidate: string; script_text: string; word_count: number; estimated_duration_ms: number;
  status: "APPROVED"; approved_by: string; approved_at: Date; created_at: Date;
}

interface ScriptUnitRow extends QueryResultRow {
  id: string; script_version_id: string; position: number; unit_type: ScriptUnit["unitType"];
  text: string; visual_intent: string; fact_ids: readonly string[]; estimated_duration_ms: number;
}

interface NarrationRow extends QueryResultRow {
  id: string; artifact_id: string; generation_key: string; step_run_id: string; correlation_id: string;
  attempt_number: number; status: "READY"; version: string | number; manifest_json: import("@mediapilot/application").AudioMasterManifestV1;
  manifest_sha256: string; ready_at: Date; object_key: string; size_bytes: string | number; sha256: string; duration_ms: string | number;
  assessment_id: string; assessment_schema_version: import("@mediapilot/application").AudioQualityAssessmentEvidenceRecord["schemaVersion"];
  assessment_workspace_id: string; assessment_generation_id: string; assessment_artifact_id: string;
  policy_id: string; policy_version: string; policy_hash: string; assessment_hash: string;
  decision: import("@mediapilot/application").AudioQualityAssessmentEvidenceRecord["decision"]; requires_review: boolean;
  input_measurements: import("@mediapilot/application").AudioQualityAssessmentEvidenceRecord["inputMeasurements"];
  output_measurements: import("@mediapilot/application").AudioQualityAssessmentEvidenceRecord["outputMeasurements"];
  script_estimated_duration_ms: string | number | null; normalization_applied: boolean;
  assessment_manifest_schema_version: string; assessment_manifest_json: import("@mediapilot/application").AudioQualityManifestV1;
  assessment_manifest_sha256: string;
}

function safeInteger(value: string | number, field: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`${field} is not a positive safe integer.`);
  return parsed;
}

export class PostgresRenderPipelineAuthorityReader implements RenderPipelineAuthorityReader {
  private readonly scripts: PostgresApprovedScriptForAudioReader;
  private readonly templates: PostgresTemplateVersionAuthorityRepository;
  private readonly strategies: PostgresStrategyVersionRepository;

  public constructor(
    private readonly pool: Pool,
    private readonly assets: RenderAssetAuthorityReader = new PostgresRenderAssetAuthorityReader(pool),
  ) {
    this.scripts = new PostgresApprovedScriptForAudioReader(pool);
    this.templates = new PostgresTemplateVersionAuthorityRepository(pool);
    this.strategies = new PostgresStrategyVersionRepository(pool);
  }

  public async findForBuildStep(input: Readonly<{ workflowRunId: string; stepRunId: string }>): Promise<RenderPlanBuildAuthority | null> {
    return this.buildAuthority(input, false);
  }
  public async findForVarietyRecovery(input: Readonly<{ workflowRunId: string; stepRunId: string }>): Promise<RenderPlanBuildAuthority | null> {
    return this.buildAuthority(input, true);
  }
  private async buildAuthority(input: Readonly<{ workflowRunId: string; stepRunId: string }>, sourceOnly: boolean): Promise<RenderPlanBuildAuthority | null> {
    const runtime = await this.runtime(input, "render.build_plan", sourceOnly ? "BLOCKED" : "RUNNING");
    if (runtime === null) return null;
    const pair = await this.audioTiming(runtime);
    if (pair === null) return null;
    const scriptEvidence = await this.scripts.findApprovedById({ workspaceId: runtime.workspaceId, scriptVersionId: pair.audioMaster.scriptVersionId });
    if (scriptEvidence === null) return null;
    const script: ApprovedRenderScriptAuthority = Object.freeze({
      id: scriptEvidence.id,
      workspaceId: scriptEvidence.workspaceId,
      storyId: runtime.storyId,
      status: "APPROVED" as const,
      outputHash: scriptEvidence.outputHash,
      units: Object.freeze(scriptEvidence.units.map((unit) => Object.freeze({ id: unit.id, position: unit.position }))),
    });
    const templateAuthority = await this.templates.getExact({
      workspaceId: runtime.workspaceId,
      channelProfileId: runtime.channelProfileId,
      templateVersionId: runtime.frozenTemplateVersionId,
    });
    if (templateAuthority === null) return null;
    const strategyAuthority = await this.strategies.getExact({
      workspaceId: runtime.workspaceId,
      channelProfileId: runtime.channelProfileId,
      strategyVersionId: runtime.frozenStrategyVersionId,
    });
    if (strategyAuthority === null) return null;
    const existing = await this.freezeForProduction(runtime);
    if (existing !== null) {
      this.assertFreezeAuthority(existing, runtime, script, pair.audioMaster, pair.timing, templateAuthority.content);
      return Object.freeze({ outcome: "FROZEN" as const, runtime, freeze: existing, script, audioMaster: pair.audioMaster, narrativeTiming: pair.timing, template: templateAuthority.content });
    }
    const resolvedAssets = await this.assets.findResolvedForBuild({ runtime, script, audioMaster: pair.audioMaster, narrativeTiming: pair.timing, template: templateAuthority.content });
    if (resolvedAssets === null) return null;
    const authority = Object.freeze({
      outcome: "READY_TO_BUILD" as const,
      runtime,
      script,
      audioMaster: pair.audioMaster,
      narrativeTiming: pair.timing,
      template: templateAuthority.content,
      resolvedAssets,
      historicalRenderPlans: await this.history(runtime, resolvedAssets.resolvedAt),
    });
    if (sourceOnly) return authority;
    const recovery = await readRenderVarietyRecovery(this.pool, runtime.workflowRunId);
    if (recovery === null) return authority;
    const snapshot = await new PostgresAssetResolutionSnapshotRepository(this.pool).findByStepRun({ stepRunId: recovery.evidence.sourceStepRunId });
    if (snapshot === null) throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID", "Recovery source snapshot is absent.");
    assertRenderVarietyRecoveryUse(recovery, runtime, snapshot);
    const projected = applyRecordedRenderVarietyRecoveryV1(recovery.evidence, buildRenderPlanSourceV1(authority), resolvedAssets);
    const derived = Object.freeze({ ...authority, resolvedAssets: projected, ...(recovery.evidence.varietyReview===undefined?{}:{varietyReview:recovery.evidence.varietyReview,freezeAt:recovery.evidence.approvedAt}) });
    const report = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: buildRenderPlanSourceV1(derived),
      sceneSelections: projected.sceneSelections, historicalRenderPlans: derived.historicalRenderPlans });
    if (report.contentHash !== recovery.evidence.derivedReport.contentHash) {
      throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID", "Recovery historical Variety evidence diverges.");
    }
    return derived;
  }

  public async findForVideoStep(input: Readonly<{ workflowRunId: string; stepRunId: string }>): Promise<RenderVideoAuthority | null> {
    const runtime = await this.runtime(input, "render.video");
    if (runtime === null) return null;
    const pair = await this.audioTiming(runtime);
    if (pair === null) return null;
    const scriptEvidence = await this.scripts.findApprovedById({ workspaceId: runtime.workspaceId, scriptVersionId: pair.audioMaster.scriptVersionId });
    const scriptVersion = await this.fullScript(runtime, pair.audioMaster.scriptVersionId);
    if (scriptEvidence === null || scriptVersion === null) return null;
    const script: ApprovedRenderScriptAuthority = Object.freeze({
      id: scriptEvidence.id, workspaceId: scriptEvidence.workspaceId, storyId: runtime.storyId, status: "APPROVED",
      outputHash: scriptEvidence.outputHash,
      units: Object.freeze(scriptEvidence.units.map((unit) => Object.freeze({ id: unit.id, position: unit.position }))),
    });
    const templateAuthority = await this.templates.getExact({ workspaceId: runtime.workspaceId, channelProfileId: runtime.channelProfileId, templateVersionId: runtime.frozenTemplateVersionId });
    const strategyAuthority = await this.strategies.getExact({ workspaceId: runtime.workspaceId, channelProfileId: runtime.channelProfileId, strategyVersionId: runtime.frozenStrategyVersionId });
    const narration = await this.audioNarration(runtime, pair.audioMaster);
    if (templateAuthority === null || strategyAuthority === null || narration === null) return null;
    const freeze = await this.freezeForProduction(runtime);
    if (freeze === null) return null;
    this.assertFreezeAuthority(freeze, runtime, script, pair.audioMaster, pair.timing, templateAuthority.content);
    const predecessorFreeze = await this.predecessorFreeze(runtime);
    return Object.freeze({
      runtime,
      freeze,
      script,
      scriptVersion,
      audioMaster: pair.audioMaster,
      audioMasterNarration: narration,
      narrativeTiming: pair.timing,
      template: templateAuthority.content,
      physicalSources: await this.assets.findPhysicalSourcesForRender({ runtime, freeze }),
      ...(predecessorFreeze === null ? {} : { predecessorFreeze }),
    });
  }

  private async fullScript(runtime: RenderPipelineRuntimeAuthority, scriptVersionId: string): Promise<ScriptVersion | null> {
    const result = await this.pool.query<ScriptRow>(
      `SELECT script.id, script.story_id, script.version_number, script.format_key, script.prompt_version_id,
          script.provider_run_id, script.language, script.story_version, script.facts_version, script.output_schema_id,
          script.input_hash, script.output_hash, script.structured_output, script.title_candidate, script.script_text,
          script.word_count, script.estimated_duration_ms, script.status, script.approved_by, script.approved_at, script.created_at
       FROM script_versions AS script INNER JOIN stories AS story ON story.id = script.story_id
       WHERE script.id = $1 AND script.story_id = $2 AND story.workspace_id = $3 AND script.status = 'APPROVED'`,
      [scriptVersionId, runtime.storyId, runtime.workspaceId],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined || row.approved_by === null || row.approved_at === null) return null;
    const unitsResult = await this.pool.query<ScriptUnitRow>(
      `SELECT id, script_version_id, position, unit_type, text, visual_intent, fact_ids, estimated_duration_ms
       FROM script_units WHERE script_version_id = $1 ORDER BY position`, [scriptVersionId],
    );
    const units = unitsResult.rows.map((unit) => ({ id: unit.id, scriptVersionId: unit.script_version_id, position: unit.position, unitType: unit.unit_type, text: unit.text, visualIntent: unit.visual_intent, factIds: unit.fact_ids, estimatedDurationMs: unit.estimated_duration_ms }));
    return createScriptVersion({
      id: row.id, storyId: row.story_id, versionNumber: row.version_number, formatKey: row.format_key,
      promptVersionId: row.prompt_version_id, providerRunId: row.provider_run_id, language: row.language,
      storyVersion: row.story_version, factsVersion: row.facts_version, outputSchemaId: row.output_schema_id,
      inputHash: row.input_hash, outputHash: row.output_hash, structuredOutput: row.structured_output,
      titleCandidate: row.title_candidate, scriptText: row.script_text, wordCount: row.word_count,
      estimatedDurationMs: row.estimated_duration_ms,
      factMap: { version: 1, units: units.map((unit) => ({ position: unit.position, factIds: unit.factIds })) },
      status: "APPROVED", approvedBy: row.approved_by, approvedAt: row.approved_at, createdAt: row.created_at, units,
    });
  }

  private async audioNarration(runtime: RenderPipelineRuntimeAuthority, audio: ReadyRenderAudioMasterAuthority): Promise<Omit<import("@mediapilot/application").AudioMixNarrationV1, "bytes"> | null> {
    const result = await this.pool.query<NarrationRow>(
      `SELECT generation.id, generation.artifact_id, generation.generation_key, generation.step_run_id,
          generation.correlation_id, generation.attempt_number, generation.status, generation.version,
          generation.manifest_json, generation.manifest_sha256, generation.ready_at,
          artifact.object_key, artifact.size_bytes, artifact.sha256, artifact.duration_ms,
          assessment.id AS assessment_id, assessment.schema_version AS assessment_schema_version,
          assessment.workspace_id AS assessment_workspace_id, assessment.generation_id AS assessment_generation_id,
          assessment.artifact_id AS assessment_artifact_id, assessment.policy_id, assessment.policy_version,
          assessment.policy_hash, assessment.assessment_hash, assessment.decision, assessment.requires_review,
          assessment.input_measurements, assessment.output_measurements, assessment.script_estimated_duration_ms,
          assessment.normalization_applied, assessment.manifest_schema_version AS assessment_manifest_schema_version,
          assessment.manifest_json AS assessment_manifest_json, assessment.manifest_sha256 AS assessment_manifest_sha256
       FROM audio_master_generations AS generation
       INNER JOIN artifacts AS artifact ON artifact.id = generation.artifact_id AND artifact.workspace_id = generation.workspace_id AND artifact.status = 'READY'
       INNER JOIN audio_quality_assessments AS assessment ON assessment.generation_id = generation.id AND assessment.artifact_id = artifact.id AND assessment.workspace_id = generation.workspace_id AND assessment.status = 'READY'
       WHERE generation.id = $1 AND generation.workspace_id = $2 AND generation.production_run_id = $3
         AND generation.workflow_run_id = $4 AND generation.artifact_id = $5 AND generation.status = 'READY'`,
      [audio.generationId, runtime.workspaceId, runtime.productionRunId, runtime.workflowRunId, audio.artifactId],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined || row.ready_at === null) return null;
    const manifest = row.assessment_manifest_json;
    return Object.freeze({
      generation: Object.freeze({ id: row.id, workspaceId: runtime.workspaceId, artifactId: row.artifact_id, generationKey: row.generation_key, stepRunId: row.step_run_id, correlationId: row.correlation_id, attemptNumber: row.attempt_number, status: "READY", leaseOwner: null, leaseExpiresAt: null, version: safeInteger(row.version, "AudioMaster version"), invalidCode: null, manifestSha256: row.manifest_sha256, readyAt: row.ready_at }),
      manifest: row.manifest_json,
      artifact: Object.freeze({ id: row.artifact_id, objectKey: row.object_key, sizeBytes: safeInteger(row.size_bytes, "AudioMaster sizeBytes"), sha256: row.sha256, durationMs: safeInteger(row.duration_ms, "AudioMaster durationMs") }),
      assessment: Object.freeze({ assessmentId: row.assessment_id, schemaVersion: row.assessment_schema_version, workspaceId: row.assessment_workspace_id, generationId: row.assessment_generation_id, artifactId: row.assessment_artifact_id, policyId: row.policy_id, policyVersion: row.policy_version, policyHash: row.policy_hash, assessmentHash: row.assessment_hash, decision: row.decision, requiresReview: row.requires_review, status: "READY", inputMeasurements: row.input_measurements, outputMeasurements: row.output_measurements, scriptEstimatedDurationMs: row.script_estimated_duration_ms === null ? null : Number(row.script_estimated_duration_ms), normalizationApplied: row.normalization_applied, ruleResults: manifest.ruleResults, manifestSchemaVersion: row.assessment_manifest_schema_version, manifest, manifestSha256: row.assessment_manifest_sha256 }),
    });
  }

  private async runtime(input: Readonly<{ workflowRunId: string; stepRunId: string }>, stepKey: RuntimeRow["step_key"], stepStatus: "RUNNING" | "BLOCKED" = "RUNNING"): Promise<RenderPipelineRuntimeAuthority | null> {
    const result = await this.pool.query<RuntimeRow>(
      `SELECT workflow.id AS workflow_run_id, production.id AS production_run_id,
          workflow.workspace_id, production.channel_profile_id, production.story_id,
          step.id AS step_run_id, step.step_key, workflow.correlation_id,
          production.strategy_version_id, production.template_version_id, production.created_at AS production_created_at,
          workflow.status AS workflow_status, production.status AS production_status
       FROM workflow_runs AS workflow
       INNER JOIN production_runs AS production ON production.id = workflow.production_run_id
         AND production.workflow_run_id = workflow.id AND production.workspace_id = workflow.workspace_id
       INNER JOIN step_runs AS step ON step.workflow_run_id = workflow.id AND step.id = $2
       INNER JOIN stories AS story ON story.id = production.story_id
         AND story.workspace_id = production.workspace_id
         AND story.channel_profile_id = production.channel_profile_id
         AND story.frozen_strategy_version_id = production.strategy_version_id
         AND story.frozen_template_version_id = production.template_version_id
         AND story.status = 'APPROVED'
       WHERE workflow.id = $1 AND (workflow.workflow_definition_id = $3 OR (
           workflow.workflow_definition_id = $6 AND EXISTS (
             SELECT 1 FROM workflow_definitions definition WHERE definition.id = workflow.workflow_definition_id
               AND definition.key = $7 AND definition.version_number = $8
               AND definition.content_hash = $9 AND definition.graph = $10::jsonb
               AND definition.status IN ('PUBLISHED','RETIRED'))) OR (
           workflow.workflow_definition_id=$11 AND EXISTS (
             SELECT 1 FROM workflow_definitions definition WHERE definition.id=workflow.workflow_definition_id
               AND definition.key=$12 AND definition.version_number=$13 AND definition.content_hash=$14 AND definition.graph=$15::jsonb
               AND definition.status IN ('PUBLISHED','RETIRED'))))
         AND workflow.status = 'RUNNING' AND production.status = 'RUNNING'
         AND step.step_key = $4 AND step.status = $5`,
      [input.workflowRunId, input.stepRunId, PRE_S11_WORKFLOW_DEFINITION_ID, stepKey, stepStatus,
        S11_PRIVATE_WORKFLOW_AUTHORITY.definitionId, S11_PRIVATE_WORKFLOW_AUTHORITY.key,
        S11_PRIVATE_WORKFLOW_AUTHORITY.version, S11_PRIVATE_WORKFLOW_AUTHORITY.contentHash,
        JSON.stringify(S11_PRIVATE_WORKFLOW_AUTHORITY.graph),S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId,
        S11_UPLOAD_WORKFLOW_AUTHORITY_V2.key,S11_UPLOAD_WORKFLOW_AUTHORITY_V2.version,
        S11_UPLOAD_WORKFLOW_AUTHORITY_V2.contentHash,JSON.stringify(S11_UPLOAD_WORKFLOW_AUTHORITY_V2.graph)],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) return null;
    return Object.freeze({
      workflowRunId: row.workflow_run_id,
      productionRunId: row.production_run_id,
      workspaceId: row.workspace_id,
      channelProfileId: row.channel_profile_id,
      storyId: row.story_id,
      stepRunId: row.step_run_id,
      stepKey: row.step_key,
      correlationId: row.correlation_id,
      frozenStrategyVersionId: row.strategy_version_id,
      frozenTemplateVersionId: row.template_version_id,
      productionCreatedAt: row.production_created_at.toISOString(),
      workflowStatus: row.workflow_status,
      productionStatus: row.production_status,
    });
  }

  private async freezeForProduction(runtime: RenderPipelineRuntimeAuthority): Promise<RenderPlanFreezeV1 | null> {
    const result = await this.pool.query<{ snapshot: unknown }>(
      `SELECT snapshot FROM render_plan_freeze_snapshots
       WHERE workspace_id = $1 AND production_run_id = $2`,
      [runtime.workspaceId, runtime.productionRunId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) throw new Error("ProductionRun has multiple durable RenderPlan freezes.");
    const freeze = rehydrateRenderPlanFreezeV1(result.rows[0].snapshot);
    if (freeze.workspaceId !== runtime.workspaceId || freeze.productionRunId !== runtime.productionRunId || freeze.storyId !== runtime.storyId || freeze.channelProfileId !== runtime.channelProfileId) {
      throw new Error("Durable RenderPlan freeze diverges from ProductionRun authority.");
    }
    const recovery = await readRenderVarietyRecovery(this.pool, runtime.workflowRunId);
    if (recovery !== null && (freeze.freezeIdentity !== recovery.evidence.expectedFreezeIdentity || freeze.freezeContentHash !== recovery.evidence.expectedFreezeHash)) {
      throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID", "Durable freeze does not match retained recovery provenance.");
    }
    return freeze;
  }

  private async predecessorFreeze(runtime: RenderPipelineRuntimeAuthority): Promise<RenderPlanFreezeV1 | null> {
    const result = await this.pool.query<{ snapshot: unknown; predecessor_run_id: string }>(
      `SELECT previous_freeze.snapshot, previous_run.id AS predecessor_run_id
         FROM production_runs current_run
         JOIN production_runs previous_run
           ON previous_run.kickoff_receipt_id = current_run.previous_kickoff_receipt_id
          AND previous_run.workspace_id = current_run.workspace_id
          AND previous_run.channel_profile_id = current_run.channel_profile_id
          AND previous_run.story_id = current_run.story_id
         JOIN render_plan_freeze_snapshots previous_freeze
           ON previous_freeze.production_run_id = previous_run.id
          AND previous_freeze.workspace_id = previous_run.workspace_id
          AND previous_freeze.channel_profile_id = previous_run.channel_profile_id
          AND previous_freeze.story_id = previous_run.story_id
        WHERE current_run.id = $1 AND current_run.workspace_id = $2
          AND current_run.channel_profile_id = $3 AND current_run.story_id = $4
          AND EXISTS (
            SELECT 1 FROM step_runs step
             WHERE step.workflow_run_id = previous_run.workflow_run_id
               AND step.step_key = 'render.video' AND step.status = 'SUCCEEDED'
          )`,
      [runtime.productionRunId, runtime.workspaceId, runtime.channelProfileId, runtime.storyId],
    );
    const row = result.rows[0];
    if (row === undefined) return null;
    if (result.rows.length !== 1) throw new Error("The correction predecessor has multiple durable RenderPlan freezes.");
    const freeze = rehydrateRenderPlanFreezeV1(row.snapshot);
    if (freeze.workspaceId !== runtime.workspaceId || freeze.channelProfileId !== runtime.channelProfileId ||
        freeze.storyId !== runtime.storyId || freeze.productionRunId !== row.predecessor_run_id ||
        freeze.productionRunId === runtime.productionRunId) {
      throw new Error("The correction predecessor freeze diverges from its durable lineage.");
    }
    return freeze;
  }

  private assertFreezeAuthority(
    freeze: RenderPlanFreezeV1,
    runtime: RenderPipelineRuntimeAuthority,
    script: ApprovedRenderScriptAuthority,
    audio: ReadyRenderAudioMasterAuthority,
    timing: NarrativeTiming,
    template: import("@mediapilot/domain").TemplateVersionV1,
  ): void {
    const plan = freeze.frozenRenderPlan;
    if (
      freeze.workspaceId !== runtime.workspaceId || freeze.productionRunId !== runtime.productionRunId ||
      freeze.storyId !== runtime.storyId || freeze.channelProfileId !== runtime.channelProfileId ||
      plan.scriptVersionId !== script.id || plan.scriptContentHash !== script.outputHash ||
      plan.audioMaster.generationId !== audio.generationId || plan.audioMaster.artifactId !== audio.artifactId ||
      plan.audioMaster.artifactSha256 !== audio.artifactSha256 || plan.audioMaster.durationMs !== audio.durationMs ||
      plan.narrativeTiming.timingId !== timing.timingId || plan.narrativeTiming.timingHash !== timing.timingHash ||
      plan.narrativeTiming.generationId !== timing.generationId || plan.narrativeTiming.artifactId !== timing.artifactId ||
      plan.narrativeTiming.durationMs !== timing.audioDurationMs ||
      plan.templateVersion.templateVersionId !== template.templateVersionId || plan.templateVersion.templateVersion !== template.templateVersion ||
      plan.templateVersion.contentHash !== template.contentHash
    ) throw new Error("Durable RenderPlan freeze diverges from the exact ProductionRun authority graph.");
  }

  private async audioTiming(runtime: RenderPipelineRuntimeAuthority): Promise<Readonly<{ audioMaster: ReadyRenderAudioMasterAuthority; timing: NarrativeTiming }> | null> {
    const result = await this.pool.query<AudioTimingRow>(
      `SELECT generation.id AS generation_id, generation.workspace_id, generation.production_run_id,
          generation.workflow_run_id, generation.script_version_id, generation.voice_config_version,
          artifact.id AS artifact_id, artifact.object_key, artifact.size_bytes, artifact.sha256,
          artifact.duration_ms, timing.id AS timing_id, timing.schema_version AS timing_schema_version,
          timing.mapper_version, timing.estimation_algorithm_version, timing.ssml_builder_version,
          timing.provenance, timing.timing_hash, timing.created_at AS timing_created_at,
          timing.ready_at AS timing_ready_at
       FROM audio_master_generations AS generation
       INNER JOIN artifacts AS artifact ON artifact.id = generation.artifact_id
         AND artifact.workspace_id = generation.workspace_id AND artifact.status = 'READY'
       INNER JOIN narrative_timings AS timing ON timing.generation_id = generation.id
         AND timing.artifact_id = artifact.id AND timing.script_version_id = generation.script_version_id
         AND timing.workspace_id = generation.workspace_id AND timing.status = 'READY'
       INNER JOIN script_versions AS script ON script.id = generation.script_version_id AND script.status = 'APPROVED'
       INNER JOIN stories AS story ON story.id = script.story_id AND story.id = $4 AND story.workspace_id = generation.workspace_id
       WHERE generation.workspace_id = $1 AND generation.production_run_id = $2
         AND generation.workflow_run_id = $3 AND generation.status = 'READY'`,
      [runtime.workspaceId, runtime.productionRunId, runtime.workflowRunId, runtime.storyId],
    );
    const row = result.rows[0];
    if (result.rowCount !== 1 || row === undefined) return null;
    const unitsResult = await this.pool.query<TimingUnitRow>(
      `SELECT script_unit_id, position, unit_type, mark_name, start_ms, end_ms,
          duration_ms, provenance, provider_time_ms
       FROM narrative_timing_units WHERE timing_id = $1 ORDER BY position`,
      [row.timing_id],
    );
    const durationMs = safeInteger(row.duration_ms, "AudioMaster durationMs");
    const timing = createNarrativeTiming({
      timingId: row.timing_id,
      workspaceId: row.workspace_id,
      generationId: row.generation_id,
      artifactId: row.artifact_id,
      scriptVersionId: row.script_version_id,
      schemaVersion: row.timing_schema_version,
      mapperVersion: row.mapper_version,
      estimationAlgorithmVersion: row.estimation_algorithm_version,
      ssmlBuilderVersion: row.ssml_builder_version,
      provenance: row.provenance,
      audioDurationMs: durationMs,
      unitCount: unitsResult.rows.length,
      timingHash: row.timing_hash,
      status: "READY",
      units: unitsResult.rows.map((unit) => ({
        scriptUnitId: unit.script_unit_id,
        position: unit.position,
        unitType: unit.unit_type,
        markName: unit.mark_name,
        startMs: Number(unit.start_ms),
        endMs: Number(unit.end_ms),
        durationMs: Number(unit.duration_ms),
        provenance: unit.provenance,
        providerTimeMs: unit.provider_time_ms === null ? null : Number(unit.provider_time_ms),
      })),
      createdAt: row.timing_created_at,
      readyAt: row.timing_ready_at,
      invalidAt: null,
      invalidCode: null,
    });
    const audioMaster: ReadyRenderAudioMasterAuthority = Object.freeze({
      status: "READY",
      workspaceId: row.workspace_id,
      productionRunId: row.production_run_id,
      workflowRunId: row.workflow_run_id,
      scriptVersionId: row.script_version_id,
      generationId: row.generation_id,
      artifactId: row.artifact_id,
      artifactSha256: row.sha256,
      artifactObjectKey: row.object_key,
      artifactSizeBytes: safeInteger(row.size_bytes, "AudioMaster sizeBytes"),
      durationMs,
      voiceConfigVersion: row.voice_config_version,
    });
    return Object.freeze({ audioMaster, timing });
  }

  private async history(runtime: RenderPipelineRuntimeAuthority, resolvedAt: string): Promise<readonly VarietyComparableRenderPlanV1[]> {
    const result = await this.pool.query<{ snapshot: unknown }>(
      `SELECT snapshot FROM render_plan_freeze_snapshots
       WHERE workspace_id = $1 AND channel_profile_id = $2 AND production_run_id <> $3
         AND frozen_at <= $4::timestamptz
       ORDER BY frozen_at DESC, render_plan_id DESC LIMIT $5`,
      [runtime.workspaceId, runtime.channelProfileId, runtime.productionRunId, resolvedAt, approvedVarietyPolicyV1.thresholds.historicalPlanLimit],
    );
    return Object.freeze(result.rows.map(({ snapshot }) => {
      const freeze = rehydrateRenderPlanFreezeV1(snapshot);
      return Object.freeze({ renderPlan: freeze.frozenRenderPlan, sceneSelections: freeze.sceneSelections });
    }));
  }
}
