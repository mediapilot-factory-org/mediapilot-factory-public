import type {
  StoryContextChannelProfileRecord,
  StoryContextFactRecord,
  StoryContextFactStatus,
  StoryContextLinkedSourceRecord,
  StoryContextRecord,
  StoryContextRepository,
  StoryContextSourceRecord,
  StoryContextSourceSafetyStatus,
  StoryContextSourceStatus,
  LoadStoryContextInput,
  StoredPromptVersion,
} from "@mediapilot/application";
import {
  createPromptDefinition,
  createPromptVersion,
  type PromptDefinitionStatus,
  type PromptJsonObject,
  type PromptVersionStatus,
  type Story,
  type StoryRiskLevel,
  type StoryStatus,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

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

interface ChannelProfileRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  language: string;
  version: number;
}

interface FactRow extends QueryResultRow {
  id: string;
  story_id: string;
  statement: string;
  status: StoryContextFactStatus;
  source_refs: unknown;
}

interface LinkedSourceRow extends QueryResultRow {
  source_item_id: string;
  verified_at: Date | null;
  verified_by: string | null;
}

interface SourceRow extends QueryResultRow {
  source_item_id: string;
  workspace_id: string;
  source_status: StoryContextSourceStatus;
  safety_status: StoryContextSourceSafetyStatus;
}

interface PromptRow extends QueryResultRow {
  definition_id: string;
  workspace_id: string;
  key: string;
  purpose: string;
  definition_status: PromptDefinitionStatus;
  definition_created_at: Date;
  version_id: string;
  prompt_definition_id: string;
  version_number: number;
  version_status: PromptVersionStatus;
  content: string;
  input_schema: PromptJsonObject;
  output_schema: PromptJsonObject;
  model_policy: PromptJsonObject;
  content_hash: string;
  published_by: string | null;
  published_at: Date | null;
  version_created_at: Date;
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function mapPrompt(row: PromptRow): StoredPromptVersion {
  return Object.freeze({
    definition: createPromptDefinition({
      id: row.definition_id,
      workspaceId: row.workspace_id,
      key: row.key,
      purpose: row.purpose,
      status: row.definition_status,
      createdAt: row.definition_created_at,
    }),
    version: createPromptVersion({
      id: row.version_id,
      promptDefinitionId: row.prompt_definition_id,
      versionNumber: row.version_number,
      status: row.version_status,
      content: row.content,
      inputSchema: row.input_schema,
      outputSchema: row.output_schema,
      modelPolicy: row.model_policy,
      contentHash: row.content_hash,
      publishedBy: row.published_by,
      publishedAt: row.published_at,
      createdAt: row.version_created_at,
    }),
  });
}

function referencedUuidValues(
  facts: readonly StoryContextFactRecord[],
): readonly string[] {
  const values = new Set<string>();

  for (const fact of facts) {
    if (!Array.isArray(fact.sourceRefs)) {
      continue;
    }

    const sourceRefs: readonly unknown[] = fact.sourceRefs;

    for (const sourceRef of sourceRefs) {
      if (
        typeof sourceRef === "string" &&
        uuidPattern.test(sourceRef)
      ) {
        values.add(sourceRef);
      }
    }
  }

  return Object.freeze([...values]);
}

async function loadPrompt(
  client: PoolClient,
  workspaceId: string,
  promptVersionId: string,
): Promise<StoredPromptVersion | null> {
  const result = await client.query<PromptRow>(
    `
      SELECT
        definition.id AS definition_id,
        definition.workspace_id,
        definition.key,
        definition.purpose,
        definition.status AS definition_status,
        definition.created_at AS definition_created_at,
        version.id AS version_id,
        version.prompt_definition_id,
        version.version_number,
        version.status AS version_status,
        version.content,
        version.input_schema,
        version.output_schema,
        version.model_policy,
        version.content_hash,
        version.published_by,
        version.published_at,
        version.created_at AS version_created_at
      FROM prompt_versions AS version
      INNER JOIN prompt_definitions AS definition
        ON definition.id = version.prompt_definition_id
      WHERE definition.workspace_id = $1
        AND version.id = $2
    `,
    [workspaceId, promptVersionId],
  );

  return result.rows[0]
    ? mapPrompt(result.rows[0])
    : null;
}

export class PostgresStoryContextRepository
  implements StoryContextRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async load(
    input: LoadStoryContextInput,
  ): Promise<StoryContextRecord | null> {
    const client = await this.pool.connect();

    try {
      await client.query(
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );

      const storyResult = await client.query<StoryRow>(
        `
          SELECT *
          FROM stories
          WHERE workspace_id = $1
            AND id = $2
        `,
        [input.workspaceId, input.storyId],
      );
      const storyRow = storyResult.rows[0];

      if (!storyRow) {
        await client.query("COMMIT");
        return null;
      }

      const channelProfileResult =
        await client.query<ChannelProfileRow>(
          `
            SELECT id, workspace_id, language, version
            FROM channel_profiles
            WHERE id = $1
          `,
          [storyRow.channel_profile_id],
        );
      const factResult = await client.query<FactRow>(
        `
          SELECT id, story_id, statement, status, source_refs
          FROM story_facts
          WHERE story_id = $1
        `,
        [storyRow.id],
      );
      const linkResult =
        await client.query<LinkedSourceRow>(
          `
            SELECT source_item_id, verified_at, verified_by
            FROM story_sources
            WHERE story_id = $1
          `,
          [storyRow.id],
        );
      const prompt = await loadPrompt(
        client,
        input.workspaceId,
        input.promptVersionId,
      );
      const facts: readonly StoryContextFactRecord[] =
        Object.freeze(
          factResult.rows.map((row) =>
            Object.freeze({
              id: row.id,
              storyId: row.story_id,
              statement: row.statement,
              status: row.status,
              sourceRefs: row.source_refs,
            }),
          ),
        );
      const sourceIds = referencedUuidValues(facts);
      const sourceResult = sourceIds.length === 0
        ? null
        : await client.query<SourceRow>(
            `
              SELECT
                item.id AS source_item_id,
                source.workspace_id,
                source.status AS source_status,
                item.safety_status
              FROM source_items AS item
              INNER JOIN sources AS source
                ON source.id = item.source_id
              WHERE item.id = ANY($1::uuid[])
            `,
            [sourceIds],
          );
      const channelProfileRow =
        channelProfileResult.rows[0];
      const channelProfile:
        | StoryContextChannelProfileRecord
        | null = channelProfileRow
          ? Object.freeze({
              id: channelProfileRow.id,
              workspaceId:
                channelProfileRow.workspace_id,
              language: channelProfileRow.language,
              version: channelProfileRow.version,
            })
          : null;
      const linkedSources = Object.freeze(
        linkResult.rows.map(
          (row): StoryContextLinkedSourceRecord =>
            Object.freeze({
              sourceItemId: row.source_item_id,
              verifiedAt: row.verified_at,
              verifiedBy: row.verified_by,
            }),
        ),
      );
      const referencedSources = Object.freeze(
        (sourceResult?.rows ?? []).map(
          (row): StoryContextSourceRecord =>
            Object.freeze({
              sourceItemId: row.source_item_id,
              workspaceId: row.workspace_id,
              sourceStatus: row.source_status,
              safetyStatus: row.safety_status,
            }),
        ),
      );

      await client.query("COMMIT");

      return Object.freeze({
        story: mapStory(storyRow),
        channelProfile,
        facts,
        linkedSources,
        referencedSources,
        prompt,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
