import type {
  HumanProductionReviewAuthority,
  ProductionReviewAuthorityReader,
  ProductionReviewReadAuthorityReader,
} from "@mediapilot/application";
import type { Pool, QueryResultRow } from "pg";

import {
  PostgresPreThumbnailQualityEvidenceRepository,
  PostgresThumbnailCandidateSetRepository,
} from "./postgres-production-review-evidence.repository.js";

interface RuntimeRow extends QueryResultRow {
  workspace_id: string;
  production_run_id: string;
  workflow_run_id: string;
  workflow_definition_id:string;
  story_id: string;
  channel_profile_id: string;
  strategy_version_id: string;
  template_version_id: string;
}
interface RoleRow extends QueryResultRow { role: "OWNER" | "EDITOR" | "REVIEWER" | "OPERATOR" | "VIEWER"; }

/** Reconstructs the immutable D9/D10 authority graph without policy re-evaluation. */
export class PostgresProductionReviewAuthorityReader implements ProductionReviewAuthorityReader, ProductionReviewReadAuthorityReader {
  private readonly quality: PostgresPreThumbnailQualityEvidenceRepository;
  private readonly candidates: PostgresThumbnailCandidateSetRepository;

  public constructor(private readonly pool: Pool) {
    this.quality = new PostgresPreThumbnailQualityEvidenceRepository(pool);
    this.candidates = new PostgresThumbnailCandidateSetRepository(pool);
  }

  public async findForHumanDecision(input: Readonly<{ workspaceId: string; productionRunId: string }>): Promise<HumanProductionReviewAuthority | null> {
    return this.find(input.workspaceId, input.productionRunId, null, null, true);
  }

  public async findReviewReadScope(input: Readonly<{ workspaceId: string; productionRunId: string }>) {
    const result = await this.pool.query<RuntimeRow>(`SELECT workspace_id, channel_profile_id, id AS production_run_id FROM production_runs WHERE workspace_id = $1 AND id = $2`, [input.workspaceId, input.productionRunId]);
    const row = result.rows[0];
    return row ? { workspaceId: row.workspace_id, channelProfileId: row.channel_profile_id, productionRunId: row.production_run_id } : null;
  }

  public async findForReviewRead(input: Readonly<{ workspaceId: string; productionRunId: string }>): Promise<HumanProductionReviewAuthority | null> {
    const result = await this.pool.query<RuntimeRow>(`SELECT production.workspace_id, production.id AS production_run_id, workflow.id AS workflow_run_id,workflow.workflow_definition_id, production.story_id, production.channel_profile_id, production.strategy_version_id, production.template_version_id
      FROM production_runs AS production JOIN workflow_runs AS workflow ON workflow.id = production.workflow_run_id AND workflow.workspace_id = production.workspace_id
      WHERE production.workspace_id = $1 AND production.id = $2`, [input.workspaceId, input.productionRunId]);
    const row = result.rows[0];
    return row ? this.assemble(row) : null;
  }

  public async findForStep(input: Readonly<{ workflowRunId: string; stepRunId: string }>): Promise<HumanProductionReviewAuthority | null> {
    const result = await this.pool.query<RuntimeRow>(
      `SELECT production.workspace_id, production.id AS production_run_id,
          workflow.id AS workflow_run_id,workflow.workflow_definition_id, production.story_id,
          production.channel_profile_id, production.strategy_version_id,
          production.template_version_id
       FROM workflow_runs AS workflow
       JOIN production_runs AS production ON production.workflow_run_id = workflow.id
         AND production.workspace_id = workflow.workspace_id
       JOIN step_runs AS step ON step.id = $2 AND step.workflow_run_id = workflow.id
         AND step.step_key = 'review.production' AND step.status = 'RUNNING'
       LEFT JOIN production_review_decisions AS decision ON decision.production_run_id = production.id
         AND decision.workspace_id = production.workspace_id AND decision.workflow_run_id = workflow.id
       WHERE workflow.id = $1 AND workflow.status IN ('RUNNING', 'WAITING_REVIEW')
         AND (production.status = 'READY_FOR_REVIEW'
           OR (production.status = 'COMPLETED' AND decision.decision = 'APPROVE' AND decision.quality_control_report IS NOT NULL)
           OR (production.status = 'REJECTED' AND decision.decision = 'REJECT' AND decision.quality_control_report IS NULL))`,
      [input.workflowRunId, input.stepRunId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) throw new Error("Production-review StepRun authority is ambiguous.");
    const row = result.rows[0];
    return this.assemble(row);
  }

  public async findReviewerRole(input: Readonly<{ workspaceId: string; reviewerId: string }>): Promise<RoleRow["role"] | null> {
    const result = await this.pool.query<RoleRow>(
      `SELECT role FROM workspace_memberships
       WHERE workspace_id = $1 AND user_id = $2`,
      [input.workspaceId, input.reviewerId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) throw new Error("Workspace reviewer role authority is ambiguous.");
    return result.rows[0].role;
  }

  private async find(workspaceId: string, productionRunId: string, workflowRunId: string | null, stepRunId: string | null, waiting: boolean): Promise<HumanProductionReviewAuthority | null> {
    const result = await this.pool.query<RuntimeRow>(
      `SELECT production.workspace_id, production.id AS production_run_id,
          workflow.id AS workflow_run_id,workflow.workflow_definition_id, production.story_id,
          production.channel_profile_id, production.strategy_version_id,
          production.template_version_id
       FROM production_runs AS production
       JOIN workflow_runs AS workflow ON workflow.id = production.workflow_run_id
         AND workflow.workspace_id = production.workspace_id
       JOIN step_runs AS step ON step.workflow_run_id = workflow.id
         AND step.step_key = 'review.production'
       WHERE production.workspace_id = $1 AND production.id = $2
         AND ($3::uuid IS NULL OR workflow.id = $3)
         AND ($4::uuid IS NULL OR step.id = $4)
         AND production.status = 'READY_FOR_REVIEW'
         AND (($5 AND workflow.status = 'WAITING_REVIEW' AND step.status = 'BLOCKED' AND step.attempt_count = 0)
           OR (NOT $5 AND step.status = 'RUNNING'))`,
      [workspaceId, productionRunId, workflowRunId, stepRunId, waiting],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) throw new Error("Production-review authority is ambiguous.");
    return this.assemble(result.rows[0]);
  }

  private async assemble(row: RuntimeRow): Promise<HumanProductionReviewAuthority | null> {
    const [quality, candidates] = await Promise.all([
      this.quality.find({ workspaceId: row.workspace_id, productionRunId: row.production_run_id }),
      this.candidates.find({ workspaceId: row.workspace_id, productionRunId: row.production_run_id }),
    ]);
    if (quality === null || candidates === null) return null;
    const binding = quality.qualityControlInput.productionRun;
    if (quality.workflowRunId !== row.workflow_run_id || candidates.workflowRunId !== row.workflow_run_id || candidates.channelProfileId !== row.channel_profile_id || binding.workspaceId !== row.workspace_id || binding.productionRunId !== row.production_run_id || binding.storyId !== row.story_id || binding.channelProfileId !== row.channel_profile_id || binding.strategyVersionId !== row.strategy_version_id || binding.templateVersionId !== row.template_version_id) throw new Error("Production-review frozen authority graph is scope-divergent.");
    return Object.freeze({ workflowDefinitionId:row.workflow_definition_id,workspaceId: row.workspace_id, storyId: row.story_id, productionRunId: row.production_run_id, workflowRunId: row.workflow_run_id, finalMediaIdentity: quality.finalMediaIdentity, qualityEvidence: quality, candidates, qualityControlInput: quality.qualityControlInput });
  }
}
