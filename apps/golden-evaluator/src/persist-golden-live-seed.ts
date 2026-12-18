import {
  ApproveStory,
  type ApproveStoryInput,
} from "@mediapilot/application";
import {
  PostgresStoryRepository,
} from "@mediapilot/db";
import type {
  createDatabasePool,
} from "@mediapilot/db";
import type {
  Story,
} from "@mediapilot/domain";

import type {
  GoldenLiveSeedPlanV1,
} from "./golden-live-seed-plan.js";

type GoldenDatabasePool =
  ReturnType<typeof createDatabasePool>;

export interface GoldenLiveSeedPersistenceDependenciesV1 {
  readonly approveStory?: (
    input: ApproveStoryInput,
  ) => Promise<Story>;
}

export interface PersistedGoldenLiveCaseV1 {
  readonly caseId: string;
  readonly storyId: string;
  readonly status: "APPROVED";
  readonly version: number;
}

export interface PersistedGoldenLiveSeedV1 {
  readonly schemaVersion: 1;
  readonly cases: readonly PersistedGoldenLiveCaseV1[];
}

export async function persistGoldenLiveSeedPlan(
  pool: GoldenDatabasePool,
  plan: GoldenLiveSeedPlanV1,
  dependencies:
    GoldenLiveSeedPersistenceDependenciesV1 = {},
): Promise<PersistedGoldenLiveSeedV1> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    for (const seedCase of plan.generatedCases) {
      for (const source of seedCase.sources) {
        await client.query(
          `
            INSERT INTO sources (
              id,
              workspace_id,
              name,
              source_type,
              base_url,
              language,
              trust_score,
              fetch_policy,
              status,
              created_at
            )
            VALUES (
              $1, $2, $3, $4, $5,
              $6, $7, $8, $9, $10
            )
          `,
          [
            source.id,
            source.workspaceId,
            source.name,
            source.sourceType,
            source.baseUrl,
            source.language,
            source.trustScore,
            source.fetchPolicy,
            source.status,
            source.createdAt,
          ],
        );
      }

      for (const item of seedCase.sourceItems) {
        await client.query(
          `
            INSERT INTO source_items (
              id,
              source_id,
              external_id,
              canonical_url,
              title,
              published_at,
              fetched_at,
              content_text,
              content_hash,
              metadata,
              safety_status
            )
            VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8, $9, $10, $11
            )
          `,
          [
            item.id,
            item.sourceId,
            item.externalId,
            item.canonicalUrl,
            item.title,
            item.publishedAt,
            item.fetchedAt,
            item.contentText,
            item.contentHash,
            item.metadata,
            item.safetyStatus,
          ],
        );
      }

      const story = seedCase.story;

      await client.query(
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
            risk_level,
            facts_version,
            created_at,
            updated_at,
            version
          )
          VALUES (
            $1, $2, $3, NULL, $4, $5, $6,
            $7, $8, NULL, NULL, $9, $10, $11,
            $12, $13, $14, $15, $16
          )
        `,
        [
          story.id,
          story.workspaceId,
          story.channelProfileId,
          story.title,
          story.angle,
          story.promise,
          story.whyNow,
          story.viewerValue,
          story.audience,
          story.summary,
          story.status,
          story.riskLevel,
          story.factsVersion,
          story.createdAt,
          story.updatedAt,
          story.version,
        ],
      );

      for (
        const storySource of seedCase.storySources
      ) {
        await client.query(
          `
            INSERT INTO story_sources (
              story_id,
              source_item_id,
              role,
              claim_notes,
              verified_at,
              verified_by
            )
            VALUES ($1, $2, $3, $4, $5, $6)
          `,
          [
            storySource.storyId,
            storySource.sourceItemId,
            storySource.role,
            storySource.claimNotes,
            storySource.verifiedAt,
            storySource.verifiedBy,
          ],
        );
      }

      for (const fact of seedCase.facts) {
        await client.query(
          `
            INSERT INTO story_facts (
              id,
              story_id,
              statement,
              fact_type,
              confidence,
              status,
              source_refs,
              created_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          `,
          [
            fact.id,
            fact.storyId,
            fact.statement,
            fact.factType,
            fact.confidence,
            fact.status,
            JSON.stringify(fact.sourceRefs),
            fact.createdAt,
          ],
        );
      }
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const defaultCommand = new ApproveStory(
    new PostgresStoryRepository(pool),
  );

  const approveStory =
    dependencies.approveStory ??
    ((input: ApproveStoryInput) =>
      defaultCommand.execute(input));

  const persisted: PersistedGoldenLiveCaseV1[] = [];

  for (const seedCase of plan.generatedCases) {
    const story = await approveStory(
      seedCase.approval,
    );

    if (story.status !== "APPROVED") {
      throw new Error(
        `Golden Story was not approved: ${seedCase.caseId}.`,
      );
    }

    persisted.push(
      Object.freeze({
        caseId: seedCase.caseId,
        storyId: story.id,
        status: "APPROVED" as const,
        version: story.version,
      }),
    );
  }

  return Object.freeze({
    schemaVersion: 1 as const,
    cases: Object.freeze(persisted),
  });
}
