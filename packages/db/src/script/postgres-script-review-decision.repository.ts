import {
  canonicalizeJsonValue,
  type ScriptReviewDecisionRepository,
  type ScriptReviewDecisionV1,
} from "@mediapilot/application";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface RuntimeRow extends QueryResultRow {
  script_status: string;
}

interface DecisionRow extends QueryResultRow {
  decision_snapshot: ScriptReviewDecisionV1;
}

const same = (left: unknown, right: unknown): boolean =>
  canonicalizeJsonValue(left) === canonicalizeJsonValue(right);

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original transaction failure.
  }
}

export class PostgresScriptReviewDecisionRepository
  implements ScriptReviewDecisionRepository {
  public constructor(private readonly pool: Pool) {}

  public async record(
    decision: ScriptReviewDecisionV1,
  ): Promise<ScriptReviewDecisionV1> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const runtime = await client.query<RuntimeRow>(
        `
          SELECT script.status AS script_status
          FROM script_versions AS script
          INNER JOIN stories AS story ON story.id = script.story_id
          INNER JOIN production_runs AS production ON production.story_id = story.id
          INNER JOIN workflow_runs AS workflow
            ON workflow.id = production.workflow_run_id
            AND workflow.production_run_id = production.id
          INNER JOIN step_runs AS generated
            ON generated.workflow_run_id = workflow.id
            AND generated.step_key = 'editorial.generate_script'
            AND generated.status = 'SUCCEEDED'
            AND generated.output_ref ->> 'scriptVersionId' = script.id::text
          INNER JOIN step_runs AS review
            ON review.workflow_run_id = workflow.id
            AND review.step_key = 'review.script'
            AND review.status IN ('FAILED', 'BLOCKED')
            AND review.error_code = 'SCRIPT_REVIEW_PENDING'
          INNER JOIN workspace_memberships AS membership
            ON membership.workspace_id = story.workspace_id
            AND membership.user_id = $3
            AND membership.role IN ('OWNER', 'EDITOR', 'REVIEWER')
          INNER JOIN users AS reviewer
            ON reviewer.id = membership.user_id
            AND reviewer.status = 'ACTIVE'
          WHERE story.workspace_id = $1
            AND script.id = $2
            AND workflow.correlation_id = $4
          FOR UPDATE OF script, review
        `,
        [
          decision.workspaceId,
          decision.scriptVersionId,
          decision.reviewerId,
          decision.correlationId,
        ],
      );
      if (runtime.rowCount !== 1 || runtime.rows[0] === undefined) {
        throw new Error(
          "Script review requires one exact pending workflow and an authorized reviewer.",
        );
      }

      const inserted = await client.query(
        `
          INSERT INTO script_review_decisions (
            id, workspace_id, script_version_id, reviewer_id,
            decision, reason, correlation_id, decision_snapshot
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
          ON CONFLICT (script_version_id) DO NOTHING
          RETURNING id
        `,
        [
          decision.decisionId,
          decision.workspaceId,
          decision.scriptVersionId,
          decision.reviewerId,
          decision.decision,
          decision.reason,
          decision.correlationId,
          decision,
        ],
      );

      const persisted = await client.query<DecisionRow>(
        `
          SELECT decision_snapshot
          FROM script_review_decisions
          WHERE script_version_id = $1
          FOR SHARE
        `,
        [decision.scriptVersionId],
      );
      const snapshot = persisted.rows[0]?.decision_snapshot;
      if (snapshot === undefined || !same(snapshot, decision)) {
        throw new Error("Script review decision idempotency conflict.");
      }

      if (inserted.rowCount === 1) {
        const status = decision.decision === "APPROVE" ? "APPROVED" : "REJECTED";
        const transitioned = await client.query(
          `
            UPDATE script_versions
            SET status = $2,
                approved_by = CASE WHEN $2 = 'APPROVED' THEN $3::uuid ELSE NULL END,
                approved_at = CASE WHEN $2 = 'APPROVED' THEN now() ELSE NULL END
            WHERE id = $1
              AND status = 'REVIEW'
            RETURNING id
          `,
          [decision.scriptVersionId, status, decision.reviewerId],
        );
        if (transitioned.rowCount !== 1) {
          throw new Error("ScriptVersion is not in the REVIEW state.");
        }

        await client.query(
          `
            INSERT INTO audit_logs (
              id, workspace_id, actor_type, actor_id, action,
              resource_type, resource_id, correlation_id, after_summary
            )
            VALUES (
              gen_random_uuid(), $1, 'USER', $2,
              'SCRIPT_REVIEW_DECISION_RECORDED', 'SCRIPT_VERSION',
              $3, $4, $5::jsonb
            )
          `,
          [
            decision.workspaceId,
            decision.reviewerId,
            decision.scriptVersionId,
            decision.correlationId,
            {
              decisionId: decision.decisionId,
              decision: decision.decision,
              reason: decision.reason,
            },
          ],
        );
      } else {
        const expectedStatus = decision.decision === "APPROVE"
          ? "APPROVED"
          : "REJECTED";
        if (runtime.rows[0].script_status !== expectedStatus) {
          throw new Error("Persisted Script review state is contradictory.");
        }
      }

      await client.query("COMMIT");
      return snapshot;
    } catch (error) {
      await rollbackQuietly(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
