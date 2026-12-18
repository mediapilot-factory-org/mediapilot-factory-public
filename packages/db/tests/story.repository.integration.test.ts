import assert from "node:assert/strict";
import test from "node:test";

import {
  PostgresCurrentAuthorityRepository,
  PostgresStrategyVersionRepository,
  PostgresTemplateVersionAuthorityRepository,
  PostgresStoryRepository,
  createDatabasePool,
} from "../src/index.js";
import {
  retireStrategyVersionV1,
  retireTemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import {
  clearAuthorityFixtures,
  seedCurrentAuthorityPair,
} from "./helpers/story-authority-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const databaseName = new URL(databaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Destructive database tests require MEDIAPILOT_DB_TESTS=1 " +
      "and a database name ending with _test",
  );
}

const workspaceId =
  "10000000-0000-4000-8000-000000000001";
const userId =
  "10000000-0000-4000-8000-000000000002";
const channelProfileId =
  "10000000-0000-4000-8000-000000000003";
const sourceId =
  "10000000-0000-4000-8000-000000000004";
const sourceItemId =
  "10000000-0000-4000-8000-000000000005";
const strategyVersionId =
  "10000000-0000-4000-8000-000000000006";
const templateVersionId =
  "10000000-0000-4000-8000-000000000007";

const pool = createDatabasePool({
  connectionString: databaseUrl,
  maxConnections: 2,
});

async function clearFixture(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      outbox_events,
      audit_logs,
      story_facts,
      story_sources,
      stories,
      source_items,
      sources
    CASCADE
  `);
  await clearAuthorityFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE
      channel_profiles,
      workspace_memberships,
      users,
      workspaces
    CASCADE
  `);
}

async function resetFixture(): Promise<void> {
  await clearFixture();

  await pool.query(
    `
      INSERT INTO workspaces (
        id,
        name,
        slug,
        status,
        default_timezone
      )
      VALUES (
        $1,
        'S3-006 Workspace',
        's3-006-workspace',
        'ACTIVE',
        'Europe/Paris'
      )
    `,
    [workspaceId],
  );

  await pool.query(
    `
      INSERT INTO users (
        id,
        email,
        display_name,
        status
      )
      VALUES (
        $1,
        's3-006@example.com',
        'S3-006 Reviewer',
        'ACTIVE'
      )
    `,
    [userId],
  );

  await pool.query(
    `
      INSERT INTO workspace_memberships (
        workspace_id,
        user_id,
        role
      )
      VALUES ($1, $2, 'OWNER')
    `,
    [workspaceId, userId],
  );

  await pool.query(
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
        status
      )
      VALUES (
        $1,
        $2,
        'S3-006 Channel',
        's3-006-channel',
        'Technology',
        'fr',
        'FR',
        'Europe/Paris',
        'ACTIVE'
      )
    `,
    [channelProfileId, workspaceId],
  );

  await pool.query(
    `
      INSERT INTO sources (
        id,
        workspace_id,
        name,
        source_type,
        base_url,
        trust_score,
        fetch_policy,
        status
      )
      VALUES (
        $1,
        $2,
        'S3-006 Source',
        'MANUAL',
        'https://example.com/s3-006',
        100,
        '{}'::jsonb,
        'ACTIVE'
      )
    `,
    [sourceId, workspaceId],
  );

  await pool.query(
    `
      INSERT INTO source_items (
        id,
        source_id,
        canonical_url,
        title,
        content_hash,
        safety_status
      )
      VALUES (
        $1,
        $2,
        'https://example.com/s3-006/item',
        'Verified source item',
        repeat('a', 64),
        'SAFE'
      )
    `,
    [sourceItemId, sourceId],
  );

  await seedCurrentAuthorityPair(pool, {
    workspaceId,
    channelProfileId,
    actorId: userId,
    strategyVersionId,
    templateVersionId,
    versionNumber: 1,
  });
}
async function insertReadyStory(
  storyId: string,
): Promise<void> {
  await pool.query(
    `
      INSERT INTO stories (
        id,
        workspace_id,
        channel_profile_id,
        title,
        angle,
        promise,
        why_now,
        viewer_value,
        audience,
        summary,
        status,
        risk_level
      )
      VALUES (
        $1,
        $2,
        $3,
        'Integration Story',
        'Explain the verified subject clearly',
        'Deliver a verified explanation',
        'The subject was just confirmed',
        'Understand the verified impact',
        'French technology viewers',
        'A documented Story ready for review',
        'READY_FOR_REVIEW',
        'LOW'
      )
    `,
    [storyId, workspaceId, channelProfileId],
  );

  await pool.query(
    `
      INSERT INTO story_sources (
        story_id,
        source_item_id,
        role,
        verified_at,
        verified_by
      )
      VALUES (
        $1,
        $2,
        'PRIMARY',
        now(),
        $3
      )
    `,
    [storyId, sourceItemId, userId],
  );

  await pool.query(
    `
      INSERT INTO story_facts (
        id,
        story_id,
        statement,
        fact_type,
        confidence,
        status,
        source_refs
      )
      VALUES (
        gen_random_uuid(),
        $1,
        'This fact is verified.',
        'CLAIM',
        1,
        'VERIFIED',
        jsonb_build_array($2::text)
      )
    `,
    [storyId, sourceItemId],
  );
}

async function assertApprovalHasNoEffects(
  storyId: string,
): Promise<void> {
  const story = await pool.query<{
    status: string;
    frozen_strategy_version_id: string | null;
    frozen_template_version_id: string | null;
  }>(
    `
      SELECT
        status,
        frozen_strategy_version_id,
        frozen_template_version_id
      FROM stories
      WHERE workspace_id = $1 AND id = $2
    `,
    [workspaceId, storyId],
  );
  assert.deepEqual(story.rows[0], {
    status: "READY_FOR_REVIEW",
    frozen_strategy_version_id: null,
    frozen_template_version_id: null,
  });
  const sideEffects = await pool.query<{ count: string }>(
    `
      SELECT count(*)::text AS count
      FROM (
        SELECT id::text FROM audit_logs
        WHERE workspace_id = $1 AND resource_id = $2
        UNION ALL
        SELECT id::text FROM outbox_events
        WHERE workspace_id = $1 AND aggregate_id::text = $2
      ) effects
    `,
    [workspaceId, storyId],
  );
  assert.equal(sideEffects.rows[0]?.count, "0");
}
test.beforeEach(async () => {
  await resetFixture();
});

test.after(async () => {
  await clearFixture();
  await pool.end();
});

test("creation persists the complete editorial context", async () => {
  const repository = new PostgresStoryRepository(pool);
  const created = await repository.create({
    id: "20000000-0000-4000-8000-000000000099",
    workspaceId,
    channelProfileId,
    topicCandidateId: null,
    title: "New complete Story",
    angle: "Explain a verified change",
    promise: "Deliver the relevant context",
    whyNow: "The change was just announced",
    viewerValue: "Understand the practical impact",
    editorialOpportunityRef: "opportunity-99",
    differentiationStatement: "Use independent facts and a distinct explanatory angle.",
    audience: "French technology viewers",
    summary: "A complete editorial context fixture",
    riskLevel: "LOW",
  });

  assert.equal(created.promise, "Deliver the relevant context");
  assert.equal(created.whyNow, "The change was just announced");
  assert.equal(
    created.viewerValue,
    "Understand the practical impact",
  );
  assert.equal(
    created.editorialOpportunityRef,
    "opportunity-99",
  );
  assert.equal(
    created.differentiationStatement,
    "Use independent facts and a distinct explanatory angle.",
  );
});

test("approval writes the Story, audit and Outbox event atomically", async () => {
  const storyId =
    "20000000-0000-4000-8000-000000000001";

  await insertReadyStory(storyId);

  const repository =
    new PostgresStoryRepository(pool);

  const story = await repository.approve({
    storyId,
    workspaceId,
    approvedBy: userId,
    expectedVersion: 1,
    correlationId:
      "30000000-0000-4000-8000-000000000001",
  });

  assert.equal(story.status, "APPROVED");
  assert.equal(story.version, 2);
  assert.equal(story.approvedBy, userId);
  assert.equal(
    story.frozenStrategyVersionId,
    strategyVersionId,
  );
  assert.equal(
    story.frozenTemplateVersionId,
    templateVersionId,
  );

  const auditResult = await pool.query<{
    action: string;
    resource_id: string;
    after_summary: Record<string, unknown>;
  }>(
    `
      SELECT action, resource_id, after_summary
      FROM audit_logs
      WHERE workspace_id = $1
        AND resource_id = $2
    `,
    [workspaceId, storyId],
  );

  assert.equal(auditResult.rowCount, 1);
  assert.equal(
    auditResult.rows[0]?.action,
    "STORY_VALIDATED",
  );
  assert.equal(
    auditResult.rows[0]?.resource_id,
    storyId,
  );
  assert.deepEqual(auditResult.rows[0]?.after_summary, {
    status: "APPROVED",
    version: 2,
    frozenStrategyVersionId: strategyVersionId,
    frozenTemplateVersionId: templateVersionId,
  });

  const outboxResult = await pool.query<{
    event_type: string;
    aggregate_type: string;
    aggregate_id: string;
    correlation_id: string;
    payload: {
      storyId: string;
      status: string;
      version: number;
      approvedBy: string;
    };
    status: string;
    attempt_count: number;
  }>(
    `
      SELECT
        event_type,
        aggregate_type,
        aggregate_id,
        correlation_id,
        payload,
        status,
        attempt_count
      FROM outbox_events
      WHERE workspace_id = $1
        AND aggregate_id = $2
    `,
    [workspaceId, storyId],
  );

  assert.equal(outboxResult.rowCount, 1);

  const outboxEvent = outboxResult.rows[0];

  assert.equal(
    outboxEvent?.event_type,
    "StoryApproved.v1",
  );
  assert.equal(
    outboxEvent?.aggregate_type,
    "STORY",
  );
  assert.equal(
    outboxEvent?.aggregate_id,
    storyId,
  );
  assert.equal(
    outboxEvent?.correlation_id,
    "30000000-0000-4000-8000-000000000001",
  );
  assert.equal(outboxEvent?.status, "PENDING");
  assert.equal(outboxEvent?.attempt_count, 0);
  assert.deepEqual(outboxEvent?.payload, {
    storyId,
    status: "APPROVED",
    version: 2,
    approvedBy: userId,
  });
});

for (const missing of ["strategy", "template"] as const) {
  test(`approval fails closed when current ${missing} authority is missing`, async () => {
    const storyId = missing === "strategy"
      ? "20000000-0000-4000-8000-000000000010"
      : "20000000-0000-4000-8000-000000000011";
    await insertReadyStory(storyId);
    await pool.query(
      `
        UPDATE channel_profiles
        SET ${missing === "strategy"
          ? "current_strategy_version_id"
          : "current_template_version_id"} = NULL
        WHERE workspace_id = $1 AND id = $2
      `,
      [workspaceId, channelProfileId],
    );

    await assert.rejects(
      new PostgresStoryRepository(pool).approve({
        storyId,
        workspaceId,
        approvedBy: userId,
        expectedVersion: 1,
        correlationId: missing === "strategy"
          ? "30000000-0000-4000-8000-000000000010"
          : "30000000-0000-4000-8000-000000000011",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.name === "AuthorityRepositoryError",
    );
    await assertApprovalHasNoEffects(storyId);
  });
}

test("a stale Story version fails before authority freeze and side effects", async () => {
  const storyId =
    "20000000-0000-4000-8000-000000000012";
  await insertReadyStory(storyId);

  await assert.rejects(
    new PostgresStoryRepository(pool).approve({
      storyId,
      workspaceId,
      approvedBy: userId,
      expectedVersion: 2,
      correlationId:
        "30000000-0000-4000-8000-000000000012",
    }),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "STORY_VERSION_CONFLICT",
  );
  await assertApprovalHasNoEffects(storyId);
});

test("current changes and later retirement preserve the exact historical freeze", async () => {
  const storyId =
    "20000000-0000-4000-8000-000000000013";
  await insertReadyStory(storyId);
  const stories = new PostgresStoryRepository(pool);
  const approved = await stories.approve({
    storyId,
    workspaceId,
    approvedBy: userId,
    expectedVersion: 1,
    correlationId:
      "30000000-0000-4000-8000-000000000013",
  });
  const strategies = new PostgresStrategyVersionRepository(pool);
  const templates =
    new PostgresTemplateVersionAuthorityRepository(pool);
  const originalStrategy = await strategies.getExact({
    workspaceId,
    channelProfileId,
    strategyVersionId,
  });
  const originalTemplate = await templates.getExact({
    workspaceId,
    channelProfileId,
    templateVersionId,
  });
  assert.ok(originalStrategy);
  assert.ok(originalTemplate);

  await seedCurrentAuthorityPair(pool, {
    workspaceId,
    channelProfileId,
    actorId: userId,
    strategyVersionId:
      "10000000-0000-4000-8000-000000000008",
    templateVersionId:
      "10000000-0000-4000-8000-000000000009",
    versionNumber: 2,
  });
  await strategies.retire(
    retireStrategyVersionV1(originalStrategy),
  );
  await templates.retire(
    retireTemplateVersionAuthorityV1(originalTemplate),
  );

  const reloaded = await stories.findById(workspaceId, storyId);
  assert.equal(
    reloaded?.frozenStrategyVersionId,
    approved.frozenStrategyVersionId,
  );
  assert.equal(
    reloaded?.frozenTemplateVersionId,
    approved.frozenTemplateVersionId,
  );
  assert.equal(
    (await strategies.getExact({
      workspaceId,
      channelProfileId,
      strategyVersionId,
    }))?.status,
    "RETIRED",
  );
  assert.equal(
    (await templates.getExact({
      workspaceId,
      channelProfileId,
      templateVersionId,
    }))?.status,
    "RETIRED",
  );
});

test("approval racing setCurrent freezes one coherent authority pair", async () => {
  const storyId =
    "20000000-0000-4000-8000-000000000014";
  await insertReadyStory(storyId);
  const strategies = new PostgresStrategyVersionRepository(pool);
  const templates =
    new PostgresTemplateVersionAuthorityRepository(pool);
  const oldStrategy = await strategies.getExact({
    workspaceId,
    channelProfileId,
    strategyVersionId,
  });
  const oldTemplate = await templates.getExact({
    workspaceId,
    channelProfileId,
    templateVersionId,
  });
  assert.ok(oldStrategy);
  assert.ok(oldTemplate);
  const next = await seedCurrentAuthorityPair(pool, {
    workspaceId,
    channelProfileId,
    actorId: userId,
    strategyVersionId:
      "10000000-0000-4000-8000-000000000018",
    templateVersionId:
      "10000000-0000-4000-8000-000000000019",
    versionNumber: 2,
  });
  const restored = await new PostgresCurrentAuthorityRepository(
    pool,
  ).setCurrent({
    workspaceId,
    channelProfileId,
    expectedChannelVersion: next.channelVersion,
    strategy: {
      strategyVersionId: oldStrategy.strategyVersionId,
      versionNumber: oldStrategy.versionNumber,
      contentHash: oldStrategy.contentHash,
    },
    template: {
      templateVersionId: oldTemplate.templateVersionId,
      versionNumber: oldTemplate.versionNumber,
      contentHash: oldTemplate.contentHash,
    },
  });

  const locker = await pool.connect();
  try {
    await locker.query("BEGIN");
    await locker.query(
      `
        SELECT id
        FROM channel_profiles
        WHERE workspace_id = $1 AND id = $2
        FOR UPDATE
      `,
      [workspaceId, channelProfileId],
    );
    const approval = new PostgresStoryRepository(pool).approve({
      storyId,
      workspaceId,
      approvedBy: userId,
      expectedVersion: 1,
      correlationId:
        "30000000-0000-4000-8000-000000000014",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new PostgresCurrentAuthorityRepository(locker).setCurrent({
      workspaceId,
      channelProfileId,
      expectedChannelVersion: restored.channelVersion,
      strategy: {
        strategyVersionId: next.strategy.strategyVersionId,
        versionNumber: next.strategy.versionNumber,
        contentHash: next.strategy.contentHash,
      },
      template: {
        templateVersionId: next.template.templateVersionId,
        versionNumber: next.template.versionNumber,
        contentHash: next.template.contentHash,
      },
    });
    await locker.query("COMMIT");
    const approved = await approval;
    assert.deepEqual(
      [
        approved.frozenStrategyVersionId,
        approved.frozenTemplateVersionId,
      ],
      [
        next.strategy.strategyVersionId,
        next.template.templateVersionId,
      ],
    );
  } catch (error) {
    await locker.query("ROLLBACK");
    throw error;
  } finally {
    locker.release();
  }
});

test("an audit failure rolls back the Story approval", async () => {
  const storyId =
    "20000000-0000-4000-8000-000000000002";

  await insertReadyStory(storyId);

  const repository =
    new PostgresStoryRepository(pool);

  await assert.rejects(
    repository.approve({
      storyId,
      workspaceId,
      approvedBy: userId,
      expectedVersion: 1,
      correlationId: "not-a-valid-uuid",
    }),
  );

  const storyResult = await pool.query<{
    status: string;
    approved_by: string | null;
    frozen_strategy_version_id: string | null;
    frozen_template_version_id: string | null;
    version: number;
  }>(
    `
      SELECT
        status,
        approved_by,
        frozen_strategy_version_id,
        frozen_template_version_id,
        version
      FROM stories
      WHERE id = $1
        AND workspace_id = $2
    `,
    [storyId, workspaceId],
  );

  assert.equal(
    storyResult.rows[0]?.status,
    "READY_FOR_REVIEW",
  );
  assert.equal(
    storyResult.rows[0]?.approved_by,
    null,
  );
  assert.equal(
    storyResult.rows[0]?.frozen_strategy_version_id,
    null,
  );
  assert.equal(
    storyResult.rows[0]?.frozen_template_version_id,
    null,
  );
  assert.equal(
    storyResult.rows[0]?.version,
    1,
  );

  const auditResult = await pool.query(
    `
      SELECT id
      FROM audit_logs
      WHERE workspace_id = $1
        AND resource_id = $2
    `,
    [workspaceId, storyId],
  );

  assert.equal(auditResult.rowCount, 0);

  const outboxResult = await pool.query(
    `
      SELECT id
      FROM outbox_events
      WHERE workspace_id = $1
        AND aggregate_id = $2
    `,
    [workspaceId, storyId],
  );

  assert.equal(outboxResult.rowCount, 0);
});

test(
  "an Outbox failure rolls back the Story and audit",
  async () => {
    const storyId =
      "20000000-0000-4000-8000-000000000003";

    await insertReadyStory(storyId);

    await pool.query(`
      CREATE FUNCTION fail_story_approved_outbox_insert()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.event_type = 'StoryApproved.v1' THEN
          RAISE EXCEPTION
            'Injected Outbox failure';
        END IF;

        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER fail_story_approved_outbox_insert
      BEFORE INSERT
      ON outbox_events
      FOR EACH ROW
      EXECUTE FUNCTION
        fail_story_approved_outbox_insert();
    `);

    try {
      const repository =
        new PostgresStoryRepository(pool);

      await assert.rejects(
        repository.approve({
          storyId,
          workspaceId,
          approvedBy: userId,
          expectedVersion: 1,
          correlationId:
            "30000000-0000-4000-8000-000000000003",
        }),
        /Injected Outbox failure/,
      );
    } finally {
      await pool.query(`
        DROP TRIGGER IF EXISTS
          fail_story_approved_outbox_insert
          ON outbox_events;

        DROP FUNCTION IF EXISTS
          fail_story_approved_outbox_insert();
      `);
    }

    const storyResult = await pool.query<{
      status: string;
      approved_by: string | null;
      frozen_strategy_version_id: string | null;
      frozen_template_version_id: string | null;
      version: number;
    }>(
      `
        SELECT
          status,
          approved_by,
          frozen_strategy_version_id,
          frozen_template_version_id,
          version
        FROM stories
        WHERE workspace_id = $1
          AND id = $2
      `,
      [workspaceId, storyId],
    );

    assert.equal(
      storyResult.rows[0]?.status,
      "READY_FOR_REVIEW",
    );
    assert.equal(
      storyResult.rows[0]?.approved_by,
      null,
    );
    assert.equal(
      storyResult.rows[0]?.frozen_strategy_version_id,
      null,
    );
    assert.equal(
      storyResult.rows[0]?.frozen_template_version_id,
      null,
    );
    assert.equal(
      storyResult.rows[0]?.version,
      1,
    );

    const auditResult = await pool.query(
      `
        SELECT id
        FROM audit_logs
        WHERE workspace_id = $1
          AND resource_id = $2
      `,
      [workspaceId, storyId],
    );

    const outboxResult = await pool.query(
      `
        SELECT id
        FROM outbox_events
        WHERE workspace_id = $1
          AND aggregate_id = $2
      `,
      [workspaceId, storyId],
    );

    assert.equal(auditResult.rowCount, 0);
    assert.equal(outboxResult.rowCount, 0);
  },
);

test(
  "a committed Outbox event survives connection shutdown",
  async () => {
    const storyId =
      "20000000-0000-4000-8000-000000000004";

    await insertReadyStory(storyId);

    const approvalPool = createDatabasePool({
      connectionString: databaseUrl,
      maxConnections: 1,
    });

    try {
      const repository =
        new PostgresStoryRepository(approvalPool);

      await repository.approve({
        storyId,
        workspaceId,
        approvedBy: userId,
        expectedVersion: 1,
        correlationId:
          "30000000-0000-4000-8000-000000000004",
      });
    } finally {
      await approvalPool.end();
    }

    const verificationPool = createDatabasePool({
      connectionString: databaseUrl,
      maxConnections: 1,
    });

    try {
      const result = await verificationPool.query<{
        event_type: string;
        status: string;
      }>(
        `
          SELECT event_type, status
          FROM outbox_events
          WHERE workspace_id = $1
            AND aggregate_id = $2
        `,
        [workspaceId, storyId],
      );

      assert.equal(result.rowCount, 1);
      assert.equal(
        result.rows[0]?.event_type,
        "StoryApproved.v1",
      );
      assert.equal(
        result.rows[0]?.status,
        "PENDING",
      );
    } finally {
      await verificationPool.end();
    }
  },
);
