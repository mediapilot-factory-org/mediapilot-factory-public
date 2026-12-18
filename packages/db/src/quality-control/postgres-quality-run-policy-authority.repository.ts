import {
  canonicalizeJsonValue,
  type EditorialGoldenEvaluationEvidence,
  type EditorialGoldenEvaluationWriter,
  qualityControlPolicyAuthorityHash,
  rehydrateQualityControlPolicyAuthorityV1,
  type QualityControlPolicyAuthorityV1,
  type QualityPolicyEvaluationEvidenceWriter,
  type QualityPolicyGate,
  type QualityPolicySourceType,
  type QualityRunPolicyAuthorityMaterializer,
  type QualityRunPolicyAuthorityReader,
  type RecordQualityPolicyEvaluationEvidenceInput,
  type RecordEditorialGoldenEvaluationInput,
} from "@mediapilot/application";
import {
  createTechnicalGateObservationsV1,
  evaluateEditorialQualityGateV1,
  evaluateNoAssetRightsAutomationGateV1,
  evaluateRightsAutomationGateV1,
  evaluateTechnicalGatesV1,
  rehydrateFfprobeQualityReportV1,
  rehydrateEditorialQualityMeasurementV1,
  rehydrateEditorialSourceReadinessV1,
  rehydratePolicyEvaluationReportV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateTemplateVersionAuthorityV1,
  rehydrateRightsDecisionV1,
  rehydrateTechnicalGateEvaluationV1,
  rehydrateTechnicalGateObservationsV1,
  type PolicyEvaluationReportV1,
  type RenderPlanFreezeV1,
  type TemplateVersionV1,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface AuthorityRow extends QueryResultRow {
  authority_hash: string;
  authority_snapshot: unknown;
  source_evidence_manifest: unknown;
}

interface EvidenceRow extends QueryResultRow {
  gate: QualityPolicyGate;
  report_hash: string;
  report_snapshot: unknown;
  source_type: QualityPolicySourceType;
  source_evidence_id: string;
  source_evidence_hash: string;
}

interface GoldenEvaluationRow extends QueryResultRow {
  source_evidence_id: string;
  measurement_hash: string;
  report_hash: string;
  report_snapshot: unknown;
}

interface ProductionRow extends QueryResultRow {
  workspace_id: string;
  production_run_id: string;
  workflow_run_id: string;
  channel_profile_id: string;
  story_id: string;
  format_type: "YOUTUBE_LONG";
  strategy_version_id: string;
  template_version_id: string;
}

interface TechnicalFrozenTemplateRow extends QueryResultRow {
  workspace_id: string;
  channel_profile_id: string;
  template_version_id: string;
  template_content_hash: string;
  template_snapshot: unknown;
}

function readFrozenTechnicalTemplate(row: TechnicalFrozenTemplateRow): TemplateVersionV1 {
  const template = rehydrateTemplateVersionAuthorityV1(row.template_snapshot);
  if (
    template.workspaceId !== row.workspace_id ||
    template.channelProfileId !== row.channel_profile_id ||
    template.templateVersionId !== row.template_version_id ||
    template.contentHash !== row.template_content_hash ||
    template.status === "DRAFT"
  ) {
    throw new Error("Technical policy requires the exact published frozen TemplateVersion for the ProductionRun.");
  }
  return template.content;
}

interface MaterializationArtifactRow extends TechnicalFrozenTemplateRow {
  production_run_id: string;
  workflow_run_id: string;
  step_run_id: string;
  story_id: string;
  sha256: string;
  size_bytes: string | number;
  duration_ms: string | number | null;
  metadata: unknown;
}

interface MaterializationRightsRow extends QueryResultRow {
  rights_decision_id: string;
  rights_decision_hash: string;
  rights_decision_snapshot: unknown;
}

interface MaterializationGoldenRow extends GoldenEvaluationRow {
  script_version_id: string;
}

interface MaterializationFreezeRow extends QueryResultRow {
  freeze_identity: string;
  freeze_content_hash: string;
  snapshot: unknown;
}

const expectedPolicy: Readonly<Record<QualityPolicyGate, string>> = Object.freeze({
  RIGHTS: "mediapilot.rights-automation-eligibility",
  EDITORIAL: "mediapilot.editorial-quality-gate",
  TECHNICAL: "mediapilot.technical-master-gates",
});
const expectedSource: Readonly<Record<QualityPolicyGate, QualityPolicySourceType>> = Object.freeze({
  RIGHTS: "ASSET_RIGHTS_LEDGER",
  EDITORIAL: "GOLDEN_EDITORIAL_EVALUATION",
  TECHNICAL: "FINAL_MEDIA_TECHNICAL_EVIDENCE",
});
const expectedProducer: Readonly<Record<QualityPolicyGate, string>> = Object.freeze({
  RIGHTS: "mediapilot.rights-automation",
  EDITORIAL: "mediapilot.golden-evaluator",
  TECHNICAL: "mediapilot.technical-master-gates",
});

function sourceAllowed(
  gate: QualityPolicyGate,
  sourceType: QualityPolicySourceType,
): boolean {
  if (gate === "RIGHTS") {
    return sourceType === "ASSET_RIGHTS_LEDGER" ||
      sourceType === "RENDER_PLAN_NO_ASSET_EVIDENCE";
  }
  return sourceType === expectedSource[gate];
}

function assertNoAssetFreeze(
  freeze: RenderPlanFreezeV1,
  input: Readonly<{
    workspaceId: string;
    productionRunId: string;
  }>,
): void {
  if (
    freeze.workspaceId !== input.workspaceId ||
    freeze.productionRunId !== input.productionRunId ||
    freeze.expectedUsageLedgerEntries.length !== 0 ||
    freeze.assets.length !== 0 ||
    freeze.sceneSelections.length === 0 ||
    freeze.sceneSelections.some((selection) =>
      selection.outcome !== "TEMPLATE_ONLY" ||
      selection.asset !== null
    )
  ) {
    throw new Error(
      "No-asset Rights provenance requires an exact all-TEMPLATE_ONLY RenderPlan freeze.",
    );
  }
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try { await client.query("ROLLBACK"); } catch { /* preserve original */ }
}

function object(value: unknown, name: string): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object.`);
  }
  return value as Readonly<Record<string, unknown>>;
}

function editorialGoldenIdentity(report: PolicyEvaluationReportV1): Readonly<{
  scriptVersionId: string;
  measurementHash: string;
  sourceEvidenceId: string;
}> {
  let scriptVersionId: string | undefined;
  let measurementHash: string | undefined;
  for (const result of report.ruleResults) {
    const evidence = object(result.evidence, "Editorial policy evidence");
    const readiness = object(evidence["sourceReadiness"], "Golden source readiness");
    const readinessAuthority = object(readiness["authority"], "Golden source authority");
    const measurement = object(evidence["qualityMeasurement"], "Golden quality measurement");
    const measurementAuthority = object(measurement["authority"], "Golden measurement authority");
    const candidateScript = measurement["scriptVersionId"];
    const candidateHash = measurement["measurementHash"];
    if (
      readinessAuthority["evaluatorId"] !== "mediapilot.golden-evaluator" ||
      measurementAuthority["evaluatorId"] !== "mediapilot.golden-evaluator" ||
      typeof candidateScript !== "string" || candidateScript.trim() === "" ||
      typeof candidateHash !== "string" || !/^[0-9a-f]{64}$/u.test(candidateHash)
    ) {
      throw new Error("Editorial policy evidence lacks genuine Golden evaluator provenance.");
    }
    scriptVersionId ??= candidateScript;
    measurementHash ??= candidateHash;
    if (scriptVersionId !== candidateScript || measurementHash !== candidateHash) {
      throw new Error("Editorial policy rules do not share one exact Golden measurement.");
    }
  }
  if (scriptVersionId === undefined || measurementHash === undefined) {
    throw new Error("Editorial policy evidence is empty.");
  }
  return Object.freeze({
    scriptVersionId,
    measurementHash,
    sourceEvidenceId: `golden-editorial:${scriptVersionId}:${measurementHash}`,
  });
}

export class PostgresEditorialGoldenEvaluationRepository
  implements EditorialGoldenEvaluationWriter {
  public constructor(private readonly pool: Pool) {}

  public async record(
    input: RecordEditorialGoldenEvaluationInput,
  ): Promise<EditorialGoldenEvaluationEvidence> {
    const sourceReadiness = rehydrateEditorialSourceReadinessV1(input.sourceReadiness);
    const measurement = rehydrateEditorialQualityMeasurementV1(input.measurement);
    if (
      sourceReadiness.subject.storyId !== input.storyId ||
      measurement.subject.scriptVersionId !== input.scriptVersionId ||
      sourceReadiness.execution !== "GENERATE"
    ) {
      throw new Error("Golden evaluation is outside its immutable Story and ScriptVersion scope.");
    }
    const report = evaluateEditorialQualityGateV1({ sourceReadiness, measurement });
    const sourceEvidenceId =
      `golden-editorial:${input.scriptVersionId}:${measurement.measurementHash}`;

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const authority = await client.query(
        `SELECT 1
         FROM script_versions AS script
         JOIN stories AS story ON story.id = script.story_id
         JOIN script_review_decisions AS review
           ON review.script_version_id = script.id AND review.decision = 'APPROVE'
         WHERE story.workspace_id = $1 AND story.id = $2 AND script.id = $3
           AND script.status = 'APPROVED'
         FOR SHARE OF script, story, review`,
        [input.workspaceId, input.storyId, input.scriptVersionId],
      );
      if (authority.rowCount !== 1) {
        throw new Error("Golden evaluation requires the exact approved, reviewed ScriptVersion.");
      }
      await client.query(
        `INSERT INTO editorial_golden_evaluations (
           source_evidence_id, workspace_id, story_id, script_version_id,
           source_readiness_hash, source_readiness_snapshot,
           measurement_hash, measurement_snapshot, report_hash, report_snapshot,
           produced_by_type, produced_by_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10::jsonb,
           'SYSTEM', 'mediapilot.golden-evaluator'
         ) ON CONFLICT DO NOTHING`,
        [
          sourceEvidenceId, input.workspaceId, input.storyId, input.scriptVersionId,
          sourceReadiness.sourceReadinessHash, JSON.stringify(sourceReadiness),
          measurement.measurementHash, JSON.stringify(measurement),
          report.reportHash, JSON.stringify(report),
        ],
      );
      const persisted = await client.query<GoldenEvaluationRow>(
        `SELECT source_evidence_id, measurement_hash, report_hash, report_snapshot
         FROM editorial_golden_evaluations WHERE script_version_id = $1 FOR SHARE`,
        [input.scriptVersionId],
      );
      const row = persisted.rows[0];
      if (
        row === undefined || row.source_evidence_id !== sourceEvidenceId ||
        row.measurement_hash !== measurement.measurementHash ||
        row.report_hash !== report.reportHash ||
        canonicalizeJsonValue(row.report_snapshot) !== canonicalizeJsonValue(report)
      ) {
        throw new Error("Golden evaluation idempotency conflicts with immutable evidence.");
      }
      await client.query("COMMIT");
      return Object.freeze({
        sourceEvidenceId,
        sourceEvidenceHash: measurement.measurementHash,
        report,
      });
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

export class PostgresQualityPolicyEvaluationEvidenceRepository
  implements QualityPolicyEvaluationEvidenceWriter {
  public constructor(private readonly pool: Pool) {}

  public async record(input: RecordQualityPolicyEvaluationEvidenceInput): Promise<void> {
    const report = rehydratePolicyEvaluationReportV1(input.report);
    if (
      report.policyId !== expectedPolicy[input.gate] ||
      !sourceAllowed(input.gate, input.sourceType) ||
      !/^[0-9a-f]{64}$/u.test(input.sourceEvidenceHash) ||
      input.sourceEvidenceId.trim() === "" || input.sourceEvidenceId.length > 1_024
    ) {
      throw new Error("Quality policy source evidence contract is invalid.");
    }
    const golden = input.gate === "EDITORIAL" ? editorialGoldenIdentity(report) : undefined;
    if (
      golden !== undefined &&
      (input.sourceEvidenceId !== golden.sourceEvidenceId ||
        input.sourceEvidenceHash !== golden.measurementHash)
    ) {
      throw new Error("Editorial policy source does not match its immutable Golden measurement.");
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const scope = await client.query(
        `SELECT 1 FROM production_runs AS production
         JOIN workflow_runs AS workflow ON workflow.id = production.workflow_run_id
           AND workflow.production_run_id = production.id
           AND workflow.workspace_id = production.workspace_id
         WHERE production.workspace_id = $1 AND production.id = $2 AND workflow.id = $3
         FOR SHARE OF production, workflow`,
        [input.workspaceId, input.productionRunId, input.workflowRunId],
      );
      if (scope.rowCount !== 1) throw new Error("Quality policy evidence is outside its ProductionRun.");

      let provenanceCount = 0;
      if (input.gate === "RIGHTS") {
        if (input.sourceType === "ASSET_RIGHTS_LEDGER") {
          const provenance = await client.query<{
            decision_snapshot: unknown;
          }>(
            `SELECT rights.decision_snapshot
             FROM asset_catalog_rights_decisions AS rights
             JOIN production_runs AS production ON production.id = $2
               AND production.workspace_id = rights.workspace_id
               AND production.channel_profile_id IS NOT DISTINCT FROM rights.channel_profile_id
             WHERE rights.workspace_id = $1
               AND rights.decision_id = $3 AND rights.decision_hash = $4`,
            [input.workspaceId, input.productionRunId, input.sourceEvidenceId, input.sourceEvidenceHash],
          );
          const snapshot = provenance.rows[0]?.decision_snapshot;
          if (snapshot !== undefined) {
            const decision = rehydrateRightsDecisionV1(snapshot);
            const expected = evaluateRightsAutomationGateV1({
              decision,
              assetVersionId: decision.assetVersionId,
              workspaceId: decision.workspaceId,
              channelProfileId: decision.channelProfileId,
              usePurpose: decision.usePurpose,
              useContext: decision.useContext,
              at: decision.evaluatedAt,
            });
            provenanceCount =
              canonicalizeJsonValue(expected) === canonicalizeJsonValue(report) ? 1 : 0;
          }
        } else {
          const provenance = await client.query<MaterializationFreezeRow>(
            `SELECT freeze_identity, freeze_content_hash, snapshot
             FROM render_plan_freeze_snapshots
             WHERE workspace_id = $1 AND production_run_id = $2
               AND freeze_identity = $3 AND freeze_content_hash = $4
             FOR SHARE`,
            [input.workspaceId, input.productionRunId, input.sourceEvidenceId, input.sourceEvidenceHash],
          );
          const row = provenance.rows[0];
          if (provenance.rowCount === 1 && row !== undefined) {
            const freeze = rehydrateRenderPlanFreezeV1(row.snapshot);
            assertNoAssetFreeze(freeze, input);
            const expected = evaluateNoAssetRightsAutomationGateV1({
              workspaceId: freeze.workspaceId,
              channelProfileId: freeze.channelProfileId,
              productionRunId: freeze.productionRunId,
              renderPlanId: freeze.renderPlanId,
              freezeIdentity: freeze.freezeIdentity,
              freezeContentHash: freeze.freezeContentHash,
              at: freeze.frozenAt,
            });
            provenanceCount =
              row.freeze_identity === freeze.freezeIdentity &&
              row.freeze_content_hash === freeze.freezeContentHash &&
              canonicalizeJsonValue(expected) === canonicalizeJsonValue(report)
                ? 1
                : 0;
          }
        }
      } else if (input.gate === "TECHNICAL") {
        const firstRule = report.ruleResults[0];
        const ruleEvidence = object(firstRule?.evidence, "Technical policy evidence");
        const observations = rehydrateTechnicalGateObservationsV1(
          ruleEvidence["observations"],
        );
        const provenance = await client.query<TechnicalFrozenTemplateRow & {
          sha256: string;
          size_bytes: string | number;
          duration_ms: string | number | null;
          metadata: unknown;
        }>(
          `SELECT artifact.sha256, artifact.size_bytes, artifact.duration_ms, artifact.metadata,
                  production.workspace_id, production.channel_profile_id, production.template_version_id,
                  template.content_hash AS template_content_hash, template.snapshot AS template_snapshot
           FROM artifacts AS artifact
           JOIN production_runs AS production ON production.id = artifact.production_run_id
             AND production.workspace_id = artifact.workspace_id
           JOIN template_versions AS template ON template.id = production.template_version_id
             AND template.workspace_id = production.workspace_id
             AND template.channel_profile_id = production.channel_profile_id
           WHERE artifact.workspace_id = $1 AND artifact.production_run_id = $2
             AND artifact.artifact_type = 'VIDEO_MASTER' AND artifact.status = 'READY'
             AND artifact.metadata ->> 'finalMediaIdentity' = $3
             AND artifact.metadata ->> 'finalMediaManifestContentHash' = $4
           FOR SHARE OF artifact, production, template`,
          [input.workspaceId, input.productionRunId, input.sourceEvidenceId, input.sourceEvidenceHash],
        );
        const artifact = provenance.rowCount === 1 ? provenance.rows[0] : undefined;
        if (artifact !== undefined) {
          rehydrateTechnicalGateEvaluationV1(report, observations, readFrozenTechnicalTemplate(artifact));
        }
        const artifactMetadata = artifact === undefined
          ? undefined
          : object(artifact.metadata, "Technical FinalMedia metadata");
        provenanceCount =
          artifact !== undefined && artifactMetadata !== undefined &&
          observations.workspaceId === input.workspaceId &&
          observations.audio.evidenceStatus === "VALID" &&
          observations.audio.assessmentHash === artifactMetadata["audioMixQualityAssessmentHash"] &&
          observations.audio.decision === artifactMetadata["audioMixQualityDecision"] &&
          observations.audio.entirelySilent === artifactMetadata["audioMixEntirelySilent"] &&
          observations.file.evidenceStatus === "VALID" &&
          observations.file.declaredSha256 === artifact.sha256 &&
          observations.file.observedSha256 === artifact.sha256 &&
          observations.file.declaredBytes === Number(artifact.size_bytes) &&
          observations.file.observedBytes === Number(artifact.size_bytes) &&
          observations.duration.evidenceStatus === "VALID" &&
          observations.duration.durationMs === Number(artifact.duration_ms)
            ? 1
            : 0;
      } else {
        const provenance = await client.query<GoldenEvaluationRow>(
          `SELECT golden.source_evidence_id, golden.measurement_hash,
                  golden.report_hash, golden.report_snapshot
           FROM production_runs AS production
           JOIN editorial_golden_evaluations AS golden
             ON golden.story_id = production.story_id
             AND golden.workspace_id = production.workspace_id
             AND golden.script_version_id::text = $3
           WHERE production.workspace_id = $1 AND production.id = $2
             AND golden.source_evidence_id = $4 AND golden.measurement_hash = $5
           FOR SHARE OF production, golden`,
          [
            input.workspaceId, input.productionRunId, golden!.scriptVersionId,
            input.sourceEvidenceId, input.sourceEvidenceHash,
          ],
        );
        const source = provenance.rows[0];
        provenanceCount =
          source !== undefined &&
          source.report_hash === report.reportHash &&
          canonicalizeJsonValue(source.report_snapshot) === canonicalizeJsonValue(report)
            ? 1
            : 0;
      }
      if (provenanceCount < 1) {
        throw new Error("Quality policy evidence has no matching immutable upstream provenance.");
      }

      await client.query(
        `INSERT INTO quality_policy_evaluation_evidence (
           id, workspace_id, production_run_id, workflow_run_id, gate,
           report_hash, report_snapshot, source_type, source_evidence_id,
           source_evidence_hash, produced_by_type, produced_by_id
         ) VALUES (
           gen_random_uuid(), $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9,
           'SYSTEM', $10
         ) ON CONFLICT DO NOTHING`,
        [
          input.workspaceId, input.productionRunId, input.workflowRunId, input.gate,
          report.reportHash, JSON.stringify(report), input.sourceType,
          input.sourceEvidenceId, input.sourceEvidenceHash, expectedProducer[input.gate],
        ],
      );
      const persisted = await client.query<EvidenceRow>(
        `SELECT gate, report_hash, report_snapshot, source_type,
                source_evidence_id, source_evidence_hash
         FROM quality_policy_evaluation_evidence
         WHERE production_run_id = $1 AND gate = $2
           AND source_evidence_id = $3 AND source_evidence_hash = $4`,
        [input.productionRunId, input.gate, input.sourceEvidenceId, input.sourceEvidenceHash],
      );
      const row = persisted.rows[0];
      if (
        row === undefined || row.report_hash !== report.reportHash ||
        canonicalizeJsonValue(row.report_snapshot) !== canonicalizeJsonValue(report)
      ) {
        throw new Error("Quality policy source evidence idempotency conflict.");
      }
      await client.query("COMMIT");
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

/**
 * Materializes quality-policy evidence from the immutable authorities already
 * consumed by the PRE-S11 run. It accepts no policy report from a caller.
 */
export class PostgresQualityPolicyProvenanceMaterializer
  implements QualityRunPolicyAuthorityMaterializer {
  private readonly evidence: PostgresQualityPolicyEvaluationEvidenceRepository;

  public constructor(private readonly pool: Pool) {
    this.evidence = new PostgresQualityPolicyEvaluationEvidenceRepository(pool);
  }

  public async materializeForQualityRun(input: Parameters<
    QualityRunPolicyAuthorityMaterializer["materializeForQualityRun"]
  >[0]): Promise<void> {
    const physical = rehydrateFfprobeQualityReportV1(input.physicalQualityReport);
    if (
      physical.workspaceId !== input.workspaceId ||
      physical.mediaSha256 !== input.finalMediaSha256 ||
      physical.mediaBytes !== input.finalMediaBytes ||
      physical.verdict !== "PASS"
    ) {
      throw new Error("Physical FinalMedia quality evidence is outside the materialization scope.");
    }

    const client = await this.pool.connect();
    let artifact: MaterializationArtifactRow;
    let metadata: Readonly<Record<string, unknown>>;
    let golden: MaterializationGoldenRow;
    let frozenTemplate: TemplateVersionV1;
    let rightsRows: readonly MaterializationRightsRow[] = [];
    let noAssetFreeze: RenderPlanFreezeV1 | null = null;
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const artifacts = await client.query<MaterializationArtifactRow>(
        `SELECT production.workspace_id, production.id AS production_run_id,
                workflow.id AS workflow_run_id, step.id AS step_run_id,
                production.story_id, production.channel_profile_id,
                artifact.sha256, artifact.size_bytes, artifact.duration_ms,
                artifact.metadata, production.template_version_id,
                template.content_hash AS template_content_hash, template.snapshot AS template_snapshot
         FROM production_runs AS production
         JOIN template_versions AS template ON template.id = production.template_version_id
           AND template.workspace_id = production.workspace_id
           AND template.channel_profile_id = production.channel_profile_id
         JOIN workflow_runs AS workflow ON workflow.id = production.workflow_run_id
           AND workflow.production_run_id = production.id
           AND workflow.workspace_id = production.workspace_id
         JOIN step_runs AS step ON step.id = $4 AND step.workflow_run_id = workflow.id
           AND step.step_key = 'quality.run' AND step.status = 'RUNNING'
         JOIN artifacts AS artifact ON artifact.workspace_id = production.workspace_id
           AND artifact.production_run_id = production.id
           AND artifact.artifact_type = 'VIDEO_MASTER' AND artifact.status = 'READY'
         WHERE production.workspace_id = $1 AND production.id = $2
           AND workflow.id = $3 AND production.status = 'RUNNING'
           AND workflow.status = 'RUNNING'
         FOR SHARE OF production, workflow, step, artifact, template`,
        [input.workspaceId, input.productionRunId, input.workflowRunId, input.stepRunId],
      );
      if (artifacts.rowCount !== 1 || artifacts.rows[0] === undefined) {
        throw new Error("Quality provenance requires one exact running FinalMedia authority.");
      }
      artifact = artifacts.rows[0];
      frozenTemplate = readFrozenTechnicalTemplate(artifact);
      metadata = object(artifact.metadata, "FinalMedia artifact metadata");
      const scriptVersionId = metadata["scriptVersionId"];
      const renderPlanId = metadata["renderPlanId"];
      const frozenRenderPlanContentHash = metadata["frozenRenderPlanContentHash"];
      const audioMixManifestContentHash = metadata["audioMixManifestContentHash"];
      const audioMixQualityAssessmentHash = metadata["audioMixQualityAssessmentHash"];
      const audioMixQualityDecision = metadata["audioMixQualityDecision"];
      const audioMixEntirelySilent = metadata["audioMixEntirelySilent"];
      if (
        typeof scriptVersionId !== "string" || scriptVersionId.trim() === "" ||
        typeof renderPlanId !== "string" || renderPlanId.trim() === "" ||
        typeof frozenRenderPlanContentHash !== "string" ||
        !/^[0-9a-f]{64}$/u.test(frozenRenderPlanContentHash) ||
        typeof audioMixManifestContentHash !== "string" ||
        !/^[0-9a-f]{64}$/u.test(audioMixManifestContentHash) ||
        typeof audioMixQualityAssessmentHash !== "string" ||
        !/^[0-9a-f]{64}$/u.test(audioMixQualityAssessmentHash) ||
        (audioMixQualityDecision !== "PASS" && audioMixQualityDecision !== "WARNING" &&
          audioMixQualityDecision !== "FAIL") ||
        typeof audioMixEntirelySilent !== "boolean" ||
        metadata["finalMediaIdentity"] !== input.finalMediaIdentity ||
        metadata["finalMediaManifestContentHash"] !== input.finalMediaManifestHash ||
        artifact.sha256 !== input.finalMediaSha256 ||
        Number(artifact.size_bytes) !== input.finalMediaBytes ||
        Number(artifact.duration_ms) !== input.finalMediaDurationMs
      ) {
        throw new Error("FinalMedia artifact identity, manifest, bytes, or duration diverges.");
      }

      const goldenRows = await client.query<MaterializationGoldenRow>(
        `SELECT golden.source_evidence_id, golden.measurement_hash,
                golden.report_hash, golden.report_snapshot,
                golden.script_version_id::text
         FROM script_versions AS script
         JOIN stories AS story ON story.id = script.story_id
         JOIN script_review_decisions AS review
           ON review.script_version_id = script.id AND review.decision = 'APPROVE'
         JOIN editorial_golden_evaluations AS golden
           ON golden.script_version_id = script.id
           AND golden.story_id = story.id
           AND golden.workspace_id = story.workspace_id
         WHERE story.workspace_id = $1 AND story.id = $2
           AND script.id::text = $3 AND script.status = 'APPROVED'
         FOR SHARE OF script, story, review, golden`,
        [input.workspaceId, artifact.story_id, scriptVersionId],
      );
      if (goldenRows.rowCount !== 1 || goldenRows.rows[0] === undefined) {
        throw new Error("Quality provenance requires genuine immutable Golden evidence for the approved ScriptVersion.");
      }
      golden = goldenRows.rows[0];

      const rights = await client.query<MaterializationRightsRow>(
        `SELECT rights_decision_id, rights_decision_hash, rights_decision_snapshot
         FROM asset_usage_ledger_entries
         WHERE workspace_id = $1 AND production_run_id = $2
           AND channel_profile_id = $3 AND usage_kind = 'RENDER_PLAN'
           AND render_plan_id = $4 AND render_plan_hash = $5
         ORDER BY rights_decision_id, rights_decision_hash, usage_identity
         FOR SHARE`,
        [input.workspaceId, input.productionRunId, artifact.channel_profile_id,
          renderPlanId, frozenRenderPlanContentHash],
      );
      if (rights.rowCount === 0) {
        const freezes = await client.query<MaterializationFreezeRow>(
          `SELECT freeze_identity, freeze_content_hash, snapshot
           FROM render_plan_freeze_snapshots
           WHERE workspace_id = $1 AND production_run_id = $2
             AND channel_profile_id = $3 AND render_plan_id = $4
             AND frozen_render_plan_content_hash = $5
           FOR SHARE`,
          [
            input.workspaceId,
            input.productionRunId,
            artifact.channel_profile_id,
            renderPlanId,
            frozenRenderPlanContentHash,
          ],
        );
        const freezeRow = freezes.rows[0];
        if (freezes.rowCount !== 1 || freezeRow === undefined) {
          throw new Error(
            "Quality provenance requires exact RenderPlan Rights ledger or one no-asset freeze authority.",
          );
        }
        const freeze = rehydrateRenderPlanFreezeV1(freezeRow.snapshot);
        assertNoAssetFreeze(freeze, input);
        if (
          freeze.channelProfileId !== artifact.channel_profile_id ||
          freeze.renderPlanId !== renderPlanId ||
          freeze.frozenRenderPlanContentHash !== frozenRenderPlanContentHash ||
          freeze.freezeIdentity !== freezeRow.freeze_identity ||
          freeze.freezeContentHash !== freezeRow.freeze_content_hash
        ) {
          throw new Error("No-asset RenderPlan freeze provenance is scope-divergent.");
        }
        noAssetFreeze = freeze;
      } else {
        rightsRows = rights.rows;
      }
      await client.query("COMMIT");
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }

    const distinctRights = new Map<string, Readonly<{
      readonly decisionId: string;
      readonly decisionHash: string;
      readonly report: PolicyEvaluationReportV1;
    }>>();
    for (const row of rightsRows) {
      const decision = rehydrateRightsDecisionV1(row.rights_decision_snapshot);
      if (
        decision.decisionId !== row.rights_decision_id ||
        decision.decisionHash !== row.rights_decision_hash ||
        decision.workspaceId !== input.workspaceId ||
        decision.channelProfileId !== artifact.channel_profile_id ||
        decision.decision !== "ALLOW"
      ) {
        throw new Error("RenderPlan Rights ledger evidence is non-canonical or outside the ProductionRun.");
      }
      const key = `${decision.decisionId}\u0000${decision.decisionHash}`;
      distinctRights.set(key, Object.freeze({
        decisionId: decision.decisionId,
        decisionHash: decision.decisionHash,
        report: evaluateRightsAutomationGateV1({
          decision,
          assetVersionId: decision.assetVersionId,
          workspaceId: decision.workspaceId,
          channelProfileId: decision.channelProfileId,
          usePurpose: decision.usePurpose,
          useContext: decision.useContext,
          at: decision.evaluatedAt,
        }),
      }));
    }

    const editorialReport = rehydratePolicyEvaluationReportV1(golden.report_snapshot);
    if (editorialReport.reportHash !== golden.report_hash) {
      throw new Error("Golden report snapshot diverges from its immutable hash.");
    }
    const technicalObservations = createTechnicalGateObservationsV1({
      schemaVersion: "technical-gate-observations.v1",
      workspaceId: input.workspaceId,
      audio: {
        evidenceStatus: "VALID",
        entirelySilent: metadata["audioMixEntirelySilent"] as boolean,
        decision: metadata["audioMixQualityDecision"] as "PASS" | "WARNING" | "FAIL",
        assessmentHash: metadata["audioMixQualityAssessmentHash"] as string,
      },
      video: {
        evidenceStatus: "VALID",
        verdict: physical.verdict,
        qualityReportHash: physical.contentHash,
      },
      duration: { evidenceStatus: "VALID", durationMs: input.finalMediaDurationMs },
      file: {
        evidenceStatus: "VALID",
        declaredSha256: artifact.sha256,
        declaredBytes: Number(artifact.size_bytes),
        observedSha256: physical.mediaSha256,
        observedBytes: physical.mediaBytes,
      },
    });
    const technicalReport = evaluateTechnicalGatesV1(technicalObservations, frozenTemplate);

    for (const source of [...distinctRights.values()].sort((left, right) =>
      left.decisionId.localeCompare(right.decisionId) ||
      left.decisionHash.localeCompare(right.decisionHash))) {
      await this.evidence.record({
        workspaceId: input.workspaceId,
        productionRunId: input.productionRunId,
        workflowRunId: input.workflowRunId,
        gate: "RIGHTS",
        report: source.report,
        sourceType: "ASSET_RIGHTS_LEDGER",
        sourceEvidenceId: source.decisionId,
        sourceEvidenceHash: source.decisionHash,
      });
    }
    if (noAssetFreeze !== null) {
      await this.evidence.record({
        workspaceId: input.workspaceId,
        productionRunId: input.productionRunId,
        workflowRunId: input.workflowRunId,
        gate: "RIGHTS",
        report: evaluateNoAssetRightsAutomationGateV1({
          workspaceId: noAssetFreeze.workspaceId,
          channelProfileId: noAssetFreeze.channelProfileId,
          productionRunId: noAssetFreeze.productionRunId,
          renderPlanId: noAssetFreeze.renderPlanId,
          freezeIdentity: noAssetFreeze.freezeIdentity,
          freezeContentHash: noAssetFreeze.freezeContentHash,
          at: noAssetFreeze.frozenAt,
        }),
        sourceType: "RENDER_PLAN_NO_ASSET_EVIDENCE",
        sourceEvidenceId: noAssetFreeze.freezeIdentity,
        sourceEvidenceHash: noAssetFreeze.freezeContentHash,
      });
    }
    await this.evidence.record({
      workspaceId: input.workspaceId,
      productionRunId: input.productionRunId,
      workflowRunId: input.workflowRunId,
      gate: "EDITORIAL",
      report: editorialReport,
      sourceType: "GOLDEN_EDITORIAL_EVALUATION",
      sourceEvidenceId: golden.source_evidence_id,
      sourceEvidenceHash: golden.measurement_hash,
    });
    await this.evidence.record({
      workspaceId: input.workspaceId,
      productionRunId: input.productionRunId,
      workflowRunId: input.workflowRunId,
      gate: "TECHNICAL",
      report: technicalReport,
      sourceType: "FINAL_MEDIA_TECHNICAL_EVIDENCE",
      sourceEvidenceId: input.finalMediaIdentity,
      sourceEvidenceHash: input.finalMediaManifestHash,
    });
  }
}

export class PostgresQualityRunPolicyAuthorityRepository
  implements QualityRunPolicyAuthorityReader {
  public constructor(private readonly pool: Pool) {}

  public async findForQualityRun(input: Readonly<{
    workspaceId: string;
    productionRunId: string;
    workflowRunId: string;
  }>): Promise<QualityControlPolicyAuthorityV1 | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const production = await client.query<ProductionRow>(
        `SELECT production.workspace_id, production.id AS production_run_id,
                workflow.id AS workflow_run_id, production.channel_profile_id,
                production.story_id, production.format_type,
                production.strategy_version_id, production.template_version_id
         FROM production_runs AS production
         JOIN workflow_runs AS workflow ON workflow.id = production.workflow_run_id
           AND workflow.production_run_id = production.id
           AND workflow.workspace_id = production.workspace_id
         WHERE production.workspace_id = $1 AND production.id = $2 AND workflow.id = $3
         FOR SHARE OF production, workflow`,
        [input.workspaceId, input.productionRunId, input.workflowRunId],
      );
      const binding = production.rows[0];
      if (binding === undefined) {
        await client.query("COMMIT");
        return null;
      }
      const evidence = await client.query<EvidenceRow>(
        `SELECT gate, report_hash, report_snapshot, source_type,
                source_evidence_id, source_evidence_hash
         FROM quality_policy_evaluation_evidence
         WHERE workspace_id = $1 AND production_run_id = $2 AND workflow_run_id = $3
         ORDER BY gate, report_hash
         FOR SHARE`,
        [input.workspaceId, input.productionRunId, input.workflowRunId],
      );
      const rights = evidence.rows.filter((row) => row.gate === "RIGHTS");
      const editorial = evidence.rows.filter((row) => row.gate === "EDITORIAL");
      const technical = evidence.rows.filter((row) => row.gate === "TECHNICAL");
      if (rights.length < 1 || editorial.length !== 1 || technical.length !== 1) {
        await client.query("COMMIT");
        return null;
      }
      const authority = rehydrateQualityControlPolicyAuthorityV1({
        schemaVersion: "create-quality-control-report.v1",
        productionRun: {
          productionRunId: binding.production_run_id,
          workspaceId: binding.workspace_id,
          channelProfileId: binding.channel_profile_id,
          storyId: binding.story_id,
          formatType: binding.format_type,
          strategyVersionId: binding.strategy_version_id,
          templateVersionId: binding.template_version_id,
        },
        rights: rights.map((row) => rehydratePolicyEvaluationReportV1(row.report_snapshot)),
        editorial: rehydratePolicyEvaluationReportV1(editorial[0]!.report_snapshot),
        technical: rehydratePolicyEvaluationReportV1(technical[0]!.report_snapshot),
      });
      const authorityHash = qualityControlPolicyAuthorityHash(authority);
      const sourceManifest = evidence.rows.map((row) => ({
        gate: row.gate,
        reportHash: row.report_hash,
        sourceType: row.source_type,
        sourceEvidenceId: row.source_evidence_id,
        sourceEvidenceHash: row.source_evidence_hash,
      }));
      await client.query(
        `INSERT INTO production_quality_policy_authorities (
           id, workspace_id, production_run_id, workflow_run_id,
           authority_hash, authority_snapshot, source_evidence_manifest,
           produced_by_type, produced_by_id
         ) VALUES (
           gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6::jsonb,
           'SYSTEM', 'mediapilot.quality-authority-assembler'
         ) ON CONFLICT (production_run_id) DO NOTHING`,
        [input.workspaceId, input.productionRunId, input.workflowRunId,
          authorityHash, JSON.stringify(authority), JSON.stringify(sourceManifest)],
      );
      const persisted = await client.query<AuthorityRow>(
        `SELECT authority_hash, authority_snapshot, source_evidence_manifest
         FROM production_quality_policy_authorities
         WHERE production_run_id = $1 FOR SHARE`,
        [input.productionRunId],
      );
      const row = persisted.rows[0];
      if (
        row === undefined || row.authority_hash !== authorityHash ||
        canonicalizeJsonValue(row.authority_snapshot) !== canonicalizeJsonValue(authority) ||
        canonicalizeJsonValue(row.source_evidence_manifest) !== canonicalizeJsonValue(sourceManifest)
      ) {
        throw new Error("Quality policy authority provenance is ambiguous or contradictory.");
      }
      await client.query("COMMIT");
      return rehydrateQualityControlPolicyAuthorityV1(row.authority_snapshot);
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
