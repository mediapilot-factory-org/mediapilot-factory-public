import { Client } from "pg";

import {
  PILOT_FIXTURES,
  PILOT_WORKSPACE_ID,
} from "./pilot-fixtures.js";

export interface SeedPilotProfileOptions {
  connectionString?: string;
  failBeforeCommit?: boolean;
}

async function deletePilotData(client: Client): Promise<void> {
  await client.query(
    `
      DELETE FROM workflow_definitions
      WHERE id = $1
    `,
    [PILOT_FIXTURES.workflowDefinition.id],
  );

  await client.query(
    `
      DELETE FROM story_facts
      WHERE story_id = $1
    `,
    [PILOT_FIXTURES.story.id],
  );

  await client.query(
    `
      DELETE FROM story_sources
      WHERE story_id = $1
    `,
    [PILOT_FIXTURES.story.id],
  );

  await client.query(
    `
      DELETE FROM stories
      WHERE workspace_id = $1
    `,
    [PILOT_WORKSPACE_ID],
  );

  await client.query(
    `
      DELETE FROM topic_candidate_items
      WHERE topic_candidate_id IN (
        SELECT id
        FROM topic_candidates
        WHERE workspace_id = $1
      )
    `,
    [PILOT_WORKSPACE_ID],
  );

  await client.query(
    `
      DELETE FROM topic_candidates
      WHERE workspace_id = $1
    `,
    [PILOT_WORKSPACE_ID],
  );

  await client.query(
    `
      DELETE FROM source_subscriptions
      WHERE channel_profile_id = $1
    `,
    [PILOT_FIXTURES.channelProfile.id],
  );

  await client.query(
    `
      DELETE FROM source_items
      WHERE source_id IN (
        SELECT id
        FROM sources
        WHERE workspace_id = $1
      )
    `,
    [PILOT_WORKSPACE_ID],
  );

  await client.query(
    `
      DELETE FROM sources
      WHERE workspace_id = $1
    `,
    [PILOT_WORKSPACE_ID],
  );

  await client.query(
    `
      DELETE FROM channel_profiles
      WHERE workspace_id = $1
    `,
    [PILOT_WORKSPACE_ID],
  );



}

async function insertPilotData(client: Client): Promise<void> {
  const fixtures = PILOT_FIXTURES;

  await client.query(
    `
      INSERT INTO workspaces (
        id,
        name,
        slug,
        status,
        default_timezone,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id)
      DO UPDATE SET
        name = EXCLUDED.name,
        slug = EXCLUDED.slug,
        status = EXCLUDED.status,
        default_timezone = EXCLUDED.default_timezone,
        created_at = EXCLUDED.created_at,
        updated_at = EXCLUDED.updated_at
    `,
    [
      fixtures.workspace.id,
      fixtures.workspace.name,
      fixtures.workspace.slug,
      fixtures.workspace.status,
      fixtures.workspace.defaultTimezone,
      fixtures.workspace.createdAt,
      fixtures.workspace.updatedAt,
    ],
  );

  await client.query(
    `
      INSERT INTO users (
        id,
        email,
        display_name,
        status,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (id)
      DO UPDATE SET
        email = EXCLUDED.email,
        display_name = EXCLUDED.display_name,
        status = EXCLUDED.status,
        last_login_at = NULL,
        created_at = EXCLUDED.created_at
    `,
    [
      fixtures.owner.id,
      fixtures.owner.email,
      fixtures.owner.displayName,
      fixtures.owner.status,
      fixtures.owner.createdAt,
    ],
  );

  await client.query(
    `
      INSERT INTO workspace_memberships (
        workspace_id,
        user_id,
        role,
        created_at
      )
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (workspace_id, user_id)
      DO UPDATE SET
        role = EXCLUDED.role,
        created_at = EXCLUDED.created_at
    `,
    [
      fixtures.workspace.id,
      fixtures.owner.id,
      fixtures.membership.role,
      fixtures.membership.createdAt,
    ],
  );

  await client.query(
    `
      INSERT INTO channel_profiles (
        id,
        workspace_id,
        name,
        slug,
        niche,
        language,
        country,
        timezone,
        status,
        automation_level,
        created_at,
        updated_at,
        version
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13
      )
    `,
    [
      fixtures.channelProfile.id,
      fixtures.workspace.id,
      fixtures.channelProfile.name,
      fixtures.channelProfile.slug,
      fixtures.channelProfile.niche,
      fixtures.channelProfile.language,
      fixtures.channelProfile.country,
      fixtures.channelProfile.timezone,
      fixtures.channelProfile.status,
      fixtures.channelProfile.automationLevel,
      fixtures.channelProfile.createdAt,
      fixtures.channelProfile.updatedAt,
      fixtures.channelProfile.version,
    ],
  );

  for (const source of fixtures.sources) {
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
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `,
      [
        source.id,
        fixtures.workspace.id,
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

    await client.query(
      `
        INSERT INTO source_subscriptions (
          channel_profile_id,
          source_id,
          priority,
          topic_filters,
          enabled,
          created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [
        fixtures.channelProfile.id,
        source.id,
        source.id === fixtures.sources[0].id ? 100 : 80,
        {
          fixture: true,
        },
        true,
        fixtures.workspace.createdAt,
      ],
    );
  }

  for (const sourceItem of fixtures.sourceItems) {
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
        sourceItem.id,
        sourceItem.sourceId,
        sourceItem.externalId,
        sourceItem.canonicalUrl,
        sourceItem.title,
        sourceItem.publishedAt,
        sourceItem.fetchedAt,
        sourceItem.contentText,
        sourceItem.contentHash,
        sourceItem.metadata,
        sourceItem.safetyStatus,
      ],
    );
  }

  await client.query(
    `
      INSERT INTO topic_candidates (
        id,
        workspace_id,
        channel_profile_id,
        title,
        summary,
        score,
        novelty_score,
        relevance_score,
        risk_score,
        status,
        created_at,
        version
      )
      VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12
      )
    `,
    [
      fixtures.topicCandidate.id,
      fixtures.workspace.id,
      fixtures.channelProfile.id,
      fixtures.topicCandidate.title,
      fixtures.topicCandidate.summary,
      fixtures.topicCandidate.score,
      fixtures.topicCandidate.noveltyScore,
      fixtures.topicCandidate.relevanceScore,
      fixtures.topicCandidate.riskScore,
      fixtures.topicCandidate.status,
      fixtures.topicCandidate.createdAt,
      fixtures.topicCandidate.version,
    ],
  );

  const topicCandidateItems = [
    {
      sourceItemId: fixtures.sourceItems[0].id,
      role: "PRIMARY",
      relevance: "1",
    },
    {
      sourceItemId: fixtures.sourceItems[1].id,
      role: "CORROBORATING",
      relevance: "0.95",
    },
    {
      sourceItemId: fixtures.sourceItems[2].id,
      role: "CONTEXT",
      relevance: "0.80",
    },
  ] as const;

  for (const item of topicCandidateItems) {
    await client.query(
      `
        INSERT INTO topic_candidate_items (
          topic_candidate_id,
          source_item_id,
          role,
          relevance
        )
        VALUES ($1, $2, $3, $4)
      `,
      [
        fixtures.topicCandidate.id,
        item.sourceItemId,
        item.role,
        item.relevance,
      ],
    );
  }

  const storyContextResult = await client.query<{
    exists: boolean;
  }>(`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'stories'
        AND column_name = 'promise'
    ) AS exists
  `);
  const hasStoryContext =
    storyContextResult.rows[0]?.exists ?? false;

  if (hasStoryContext) {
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
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14,
          $15, $16, $17, $18, $19
        )
      `,
      [
        fixtures.story.id,
        fixtures.workspace.id,
        fixtures.channelProfile.id,
        fixtures.topicCandidate.id,
        fixtures.story.title,
        fixtures.story.angle,
        fixtures.story.promise,
        fixtures.story.whyNow,
        fixtures.story.viewerValue,
        fixtures.story.editorialOpportunityRef,
        fixtures.story.differentiationStatement,
        fixtures.story.audience,
        fixtures.story.summary,
        fixtures.story.status,
        fixtures.story.riskLevel,
        fixtures.story.factsVersion,
        fixtures.story.createdAt,
        fixtures.story.updatedAt,
        fixtures.story.version,
      ],
    );
  } else {
    await client.query(
      `
        INSERT INTO stories (
          id,
          workspace_id,
          channel_profile_id,
          topic_candidate_id,
          title,
          angle,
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
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14
        )
      `,
      [
        fixtures.story.id,
        fixtures.workspace.id,
        fixtures.channelProfile.id,
        fixtures.topicCandidate.id,
        fixtures.story.title,
        fixtures.story.angle,
        fixtures.story.audience,
        fixtures.story.summary,
        fixtures.story.status,
        fixtures.story.riskLevel,
        fixtures.story.factsVersion,
        fixtures.story.createdAt,
        fixtures.story.updatedAt,
        fixtures.story.version,
      ],
    );
  }

  const storySources = [
    {
      sourceItemId: fixtures.sourceItems[0].id,
      role: "PRIMARY",
    },
    {
      sourceItemId: fixtures.sourceItems[1].id,
      role: "CORROBORATING",
    },
  ] as const;

  for (const storySource of storySources) {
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
        fixtures.story.id,
        storySource.sourceItemId,
        storySource.role,
        "Verified deterministic pilot source.",
        fixtures.story.createdAt,
        fixtures.owner.id,
      ],
    );
  }

  for (const fact of fixtures.storyFacts) {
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
        fixtures.story.id,
        fact.statement,
        fact.factType,
        fact.confidence,
        fact.status,
        JSON.stringify(fact.sourceRefs),
        fact.createdAt,
      ],
    );
  }

  await client.query(
    `
      INSERT INTO workflow_definitions (
        id,
        key,
        version_number,
        status,
        graph,
        content_hash,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `,
    [
      fixtures.workflowDefinition.id,
      fixtures.workflowDefinition.key,
      fixtures.workflowDefinition.versionNumber,
      fixtures.workflowDefinition.status,
      fixtures.workflowDefinition.graph,
      fixtures.workflowDefinition.contentHash,
      fixtures.workflowDefinition.createdAt,
    ],
  );
}

export async function seedPilotProfile(
  options: SeedPilotProfileOptions = {},
): Promise<void> {
  const connectionString =
    options.connectionString ?? process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("DATABASE_URL is required");
  }

  if (process.env.MEDIAPILOT_DB_SEED !== "1") {
    throw new Error(
      "MEDIAPILOT_DB_SEED=1 is required to run the pilot seed",
    );
  }

  const client = new Client({
    connectionString,
  });

  let lockAcquired = false;

  try {
    await client.connect();

    await client.query(`
      SELECT pg_advisory_lock(
        hashtextextended('mediapilot_factory_pilot_seed', 0)
      )
    `);

    lockAcquired = true;

    await client.query("BEGIN");

    try {
      await deletePilotData(client);
      await insertPilotData(client);

      if (options.failBeforeCommit) {
        throw new Error("Intentional pilot seed failure");
      }

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    if (lockAcquired) {
      await client.query(`
        SELECT pg_advisory_unlock(
          hashtextextended('mediapilot_factory_pilot_seed', 0)
        )
      `);
    }

    await client.end();
  }
}
