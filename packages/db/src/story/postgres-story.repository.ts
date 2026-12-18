import type {
  ApproveStoryInput,
  CreateStoryInput,
  StoryRepository,
} from "@mediapilot/application";
import {
  DomainError,
  assertStoryCanBeApproved,
  type Story,
  type StoryApprovalEvidence,
  type StoryRiskLevel,
  type StoryStatus,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

import {
  lockChannelProfile,
  lockPublishedStrategyVersion,
  lockPublishedTemplateVersion,
  notFound,
} from "../authority/postgres-authority.shared.js";

interface StoryRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  channel_profile_id: string;
  topic_candidate_id: string | null;
  title: string;
  angle: string;
  promise: string | null;
  why_now: string | null;
  viewer_value: string | null;
  editorial_opportunity_ref: string | null;
  differentiation_statement: string | null;
  audience: string;
  summary: string;
  status: StoryStatus;
  risk_level: StoryRiskLevel;
  facts_version: number;
  frozen_strategy_version_id: string | null;
  frozen_template_version_id: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: number;
}

function mapStory(row: StoryRow): Story {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    channelProfileId: row.channel_profile_id,
    topicCandidateId: row.topic_candidate_id,
    title: row.title,
    angle: row.angle,
    promise: row.promise,
    whyNow: row.why_now,
    viewerValue: row.viewer_value,
    editorialOpportunityRef:
      row.editorial_opportunity_ref,
    differentiationStatement:
      row.differentiation_statement,
    audience: row.audience,
    summary: row.summary,
    status: row.status,
    riskLevel: row.risk_level,
    factsVersion: row.facts_version,
    frozenStrategyVersionId:
      row.frozen_strategy_version_id,
    frozenTemplateVersionId:
      row.frozen_template_version_id,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

export class PostgresStoryRepository
  implements StoryRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async create(
    input: CreateStoryInput,
    idempotent = false,
  ): Promise<Story> {
    const result = await this.pool.query<StoryRow>(
      `
        INSERT INTO stories (
          id,
          workspace_id,
          channel_profile_id,
          topic_candidate_id,
          title,
          angle,
          promise,
          why_now,
          viewer_value,
          editorial_opportunity_ref,
          differentiation_statement,
          audience,
          summary,
          status,
          risk_level
        )
        VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13, 'DRAFT', $14
        )
        ${idempotent ? "ON CONFLICT (id) DO NOTHING" : ""}
        RETURNING *
      `,
      [
        input.id,
        input.workspaceId,
        input.channelProfileId,
        input.topicCandidateId,
        input.title,
        input.angle,
        input.promise,
        input.whyNow,
        input.viewerValue,
        input.editorialOpportunityRef,
        input.differentiationStatement,
        input.audience,
        input.summary,
        input.riskLevel,
      ],
    );

    const row = result.rows[0];

    if (row) return mapStory(row);
    if (idempotent) {
      // Read in a separate statement so a concurrent winning insert is visible.
      const existing = await this.findById(input.workspaceId, input.id);
      const fields = [
        "channelProfileId", "topicCandidateId", "title", "angle", "promise", "whyNow", "viewerValue",
        "editorialOpportunityRef", "differentiationStatement", "audience", "summary", "riskLevel",
      ] as const;
      if (existing && fields.every((field) => existing[field] === input[field])) return existing;
      throw new DomainError("STORY_CREATE_CONFLICT", "The creation identifier already has a different request.");
    }
    throw new Error("Story creation returned no row");
  }

  public async findById(
    workspaceId: string,
    storyId: string,
  ): Promise<Story | null> {
    const result = await this.pool.query<StoryRow>(
      `
        SELECT *
        FROM stories
        WHERE workspace_id = $1
          AND id = $2
      `,
      [workspaceId, storyId],
    );

    const row = result.rows[0];

    return row ? mapStory(row) : null;
  }

  public async getApprovalEvidence(
    workspaceId: string,
    storyId: string,
  ): Promise<StoryApprovalEvidence> {
    const result = await this.pool.query<{
      has_verified_primary_source: boolean;
      verified_fact_count: string;
      unresolved_fact_count: string;
    }>(
      `
        SELECT
          EXISTS (
            SELECT 1
            FROM story_sources
            WHERE story_id = $2
              AND role = 'PRIMARY'
              AND verified_at IS NOT NULL
              AND verified_by IS NOT NULL
          ) AS has_verified_primary_source,
          (
            SELECT count(*)
            FROM story_facts
            WHERE story_id = $2
              AND status = 'VERIFIED'
          ) AS verified_fact_count,
          (
            SELECT count(*)
            FROM story_facts
            WHERE story_id = $2
              AND status IN ('UNVERIFIED', 'DISPUTED')
          ) AS unresolved_fact_count
        FROM stories
        WHERE workspace_id = $1
          AND id = $2
      `,
      [workspaceId, storyId],
    );

    const row = result.rows[0];

    if (!row) {
      return {
        hasVerifiedPrimarySource: false,
        verifiedFactCount: 0,
        unresolvedFactCount: 0,
      };
    }

    return {
      hasVerifiedPrimarySource:
        row.has_verified_primary_source,
      verifiedFactCount:
        Number(row.verified_fact_count),
      unresolvedFactCount:
        Number(row.unresolved_fact_count),
    };
  }

  public async approve(
    input: ApproveStoryInput,
  ): Promise<Story> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const candidate = await this.lockApprovalCandidate(
        client,
        input,
      );

      const evidence = await this.getApprovalEvidenceWithClient(
        client,
        input.workspaceId,
        input.storyId,
      );
      assertStoryCanBeApproved(candidate, evidence);

      const profile = await lockChannelProfile(client, {
        workspaceId: candidate.workspaceId,
        channelProfileId: candidate.channelProfileId,
      });
      if (profile.current_strategy_version_id === null) {
        return notFound(
          "The Story Channel Profile has no current StrategyVersion.",
          {
            workspaceId: candidate.workspaceId,
            channelProfileId: candidate.channelProfileId,
          },
        );
      }
      if (profile.current_template_version_id === null) {
        return notFound(
          "The Story Channel Profile has no current TemplateVersion authority.",
          {
            workspaceId: candidate.workspaceId,
            channelProfileId: candidate.channelProfileId,
          },
        );
      }

      const strategy = await lockPublishedStrategyVersion(client, {
        workspaceId: candidate.workspaceId,
        channelProfileId: candidate.channelProfileId,
        strategyVersionId: profile.current_strategy_version_id,
      });
      const template = await lockPublishedTemplateVersion(client, {
        workspaceId: candidate.workspaceId,
        channelProfileId: candidate.channelProfileId,
        templateVersionId: profile.current_template_version_id,
      });

      const story = await this.approveStoryRow(
        client,
        input,
        strategy.strategyVersionId,
        template.templateVersionId,
      );

      await this.insertApprovalAudit(
        client,
        input,
        story,
      );

      await this.insertApprovalOutboxEvent(
        client,
        input,
        story,
      );
      await client.query("COMMIT");

      return story;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async approveStoryRow(
    client: PoolClient,
    input: ApproveStoryInput,
    strategyVersionId: string,
    templateVersionId: string,
  ): Promise<Story> {
    const result = await client.query<StoryRow>(
      `
        UPDATE stories
        SET
          status = 'APPROVED',
          approved_by = $3,
          approved_at = now(),
          frozen_strategy_version_id = $5,
          frozen_template_version_id = $6,
          updated_at = now(),
          version = version + 1
        WHERE workspace_id = $1
          AND id = $2
          AND version = $4
          AND status = 'READY_FOR_REVIEW'
        RETURNING *
      `,
      [
        input.workspaceId,
        input.storyId,
        input.approvedBy,
        input.expectedVersion,
        strategyVersionId,
        templateVersionId,
      ],
    );

    const row = result.rows[0];

    if (!row) {
      throw new DomainError(
        "STORY_VERSION_CONFLICT",
        "The Story version does not match the expected version.",
        {
          expectedVersion: input.expectedVersion,
        },
      );
    }

    return mapStory(row);
  }

  private async lockApprovalCandidate(
    client: PoolClient,
    input: ApproveStoryInput,
  ): Promise<Story> {
    const result = await client.query<StoryRow>(
      `
        SELECT *
        FROM stories
        WHERE workspace_id = $1
          AND id = $2
        FOR UPDATE
      `,
      [input.workspaceId, input.storyId],
    );
    const row = result.rows[0];
    if (row === undefined || row.version !== input.expectedVersion) {
      throw new DomainError(
        "STORY_VERSION_CONFLICT",
        "The Story version does not match the expected version.",
        {
          expectedVersion: input.expectedVersion,
          ...(row === undefined ? {} : { currentVersion: row.version }),
        },
      );
    }
    return mapStory(row);
  }

  private async getApprovalEvidenceWithClient(
    client: PoolClient,
    workspaceId: string,
    storyId: string,
  ): Promise<StoryApprovalEvidence> {
    const result = await client.query<{
      has_verified_primary_source: boolean;
      verified_fact_count: string;
      unresolved_fact_count: string;
    }>(
      `
        SELECT
          EXISTS (
            SELECT 1
            FROM story_sources
            WHERE story_id = $2
              AND role = 'PRIMARY'
              AND verified_at IS NOT NULL
              AND verified_by IS NOT NULL
          ) AS has_verified_primary_source,
          (
            SELECT count(*)
            FROM story_facts
            WHERE story_id = $2
              AND status = 'VERIFIED'
          ) AS verified_fact_count,
          (
            SELECT count(*)
            FROM story_facts
            WHERE story_id = $2
              AND status IN ('UNVERIFIED', 'DISPUTED')
          ) AS unresolved_fact_count
        FROM stories
        WHERE workspace_id = $1
          AND id = $2
      `,
      [workspaceId, storyId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return {
        hasVerifiedPrimarySource: false,
        verifiedFactCount: 0,
        unresolvedFactCount: 0,
      };
    }
    return {
      hasVerifiedPrimarySource: row.has_verified_primary_source,
      verifiedFactCount: Number(row.verified_fact_count),
      unresolvedFactCount: Number(row.unresolved_fact_count),
    };
  }

  private async insertApprovalAudit(
    client: PoolClient,
    input: ApproveStoryInput,
    story: Story,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO audit_logs (
          id,
          workspace_id,
          actor_type,
          actor_id,
          action,
          resource_type,
          resource_id,
          correlation_id,
          after_summary
        )
        VALUES (
          gen_random_uuid(),
          $1,
          'USER',
          $2,
          'STORY_VALIDATED',
          'STORY',
          $3,
          $4,
          jsonb_build_object(
            'status', $5::text,
            'version', $6::integer,
            'frozenStrategyVersionId', $7::uuid::text,
            'frozenTemplateVersionId', $8::uuid::text
          )
        )
      `,
      [
        input.workspaceId,
        input.approvedBy,
        input.storyId,
        input.correlationId,
        story.status,
        story.version,
        story.frozenStrategyVersionId,
        story.frozenTemplateVersionId,
      ],
    );
  }

  private async insertApprovalOutboxEvent(
    client: PoolClient,
    input: ApproveStoryInput,
    story: Story,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO outbox_events (
          id,
          workspace_id,
          event_type,
          aggregate_type,
          aggregate_id,
          correlation_id,
          payload
        )
        VALUES (
          gen_random_uuid(),
          $1::uuid,
          'StoryApproved.v1',
          'STORY',
          $2::uuid,
          $3::uuid,
          jsonb_build_object(
            'storyId', $2::uuid::text,
            'status', $4::text,
            'version', $5::integer,
            'approvedBy', $6::text
          )
        )
      `,
      [
        input.workspaceId,
        input.storyId,
        input.correlationId,
        story.status,
        story.version,
        input.approvedBy,
      ],
    );
  }
}
