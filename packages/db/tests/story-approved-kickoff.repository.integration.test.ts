import assert from "node:assert/strict";
import test from "node:test";

import {
  RecoverStoryApprovedKickoffs,
  type StoryApprovedKickoffEventV1,
} from "@mediapilot/application";
import {
  DomainError,
} from "@mediapilot/domain";

import {
  PostgresCockpitRepository,
  PostgresEditorialDossierRepository,
  PostgresStoryApprovedKickoffRepository,
  PostgresStoryRepository,
  createDatabasePool,
} from "../src/index.js";
import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";
import {
  clearAuthorityFixtures,
  seedCurrentAuthorityPair,
} from "./helpers/story-authority-fixture.js";
import { authorizeProductionStartFixture, clearProductionStartFixtures } from "./helpers/production-start-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const requiredDatabaseUrl: string = databaseUrl;
const databaseName =
  new URL(requiredDatabaseUrl).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "StoryApproved kickoff integration tests require " +
      "MEDIAPILOT_DB_TESTS=1 and a database name ending with _test",
  );
}

const pool = createDatabasePool({
  connectionString: requiredDatabaseUrl,
  maxConnections: 6,
});

const strategyVersionId =
  "84000000-0000-4000-8000-000000000001";
const templateVersionId =
  "84000000-0000-4000-8000-000000000002";

interface DurableEventRow {
  id: string;
  workspace_id: string;
  aggregate_id: string;
  correlation_id: string;
  causation_id: string | null;
  created_at: Date;
  payload: {
    storyId: string;
    status: "APPROVED";
    version: number;
    approvedBy: string;
  };
}

async function resetFixture(): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      story_approved_kickoff_receipts,
      outbox_events,
      audit_logs,
      stories
    CASCADE
  `);

  await clearAuthorityFixtures(pool);

  await pool.query(`
    TRUNCATE TABLE
      workflow_definitions,
      workspaces
    CASCADE
  `);

  await seedPilotProfile({
    connectionString: requiredDatabaseUrl,
  });

  await seedCurrentAuthorityPair(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    actorId: PILOT_FIXTURES.owner.id,
    strategyVersionId,
    templateVersionId,
    versionNumber: 1,
  });

  await new PostgresStoryRepository(pool).approve({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId: PILOT_FIXTURES.story.id,
    approvedBy: PILOT_FIXTURES.owner.id,
    expectedVersion: PILOT_FIXTURES.story.version,
    correlationId:
      "84000000-0000-4000-8000-000000000003",
  });
}

async function readEvent(): Promise<StoryApprovedKickoffEventV1> {
  const result = await pool.query<DurableEventRow>(
    `
      SELECT
        id,
        workspace_id,
        aggregate_id,
        correlation_id,
        causation_id,
        created_at,
        payload
      FROM outbox_events
      WHERE event_type = 'StoryApproved.v1'
      ORDER BY created_at DESC
      LIMIT 1
    `,
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("StoryApproved.v1 fixture was not created");
  }

  return {
    schemaVersion: 1,
    eventId: row.id,
    eventType: "StoryApproved.v1",
    workspaceId: row.workspace_id,
    aggregateType: "STORY",
    aggregateId: row.aggregate_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    createdAt: row.created_at.toISOString(),
    payload: row.payload,
  };
}

test.beforeEach(async () => {
  await resetFixture();
});

test.after(async () => {
  await pool.query(`
    TRUNCATE TABLE
      story_approved_kickoff_receipts,
      outbox_events,
      audit_logs,
      stories
    CASCADE
  `);
  await clearAuthorityFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE
      workflow_definitions,
      workspaces
    CASCADE
  `);
  await pool.end();
});

test("a durable StoryApproved receipt freezes the Story authorities without a current lookup", async () => {
  const repository =
    new PostgresStoryApprovedKickoffRepository(pool);
  const event = await readEvent();

  const received = await repository.receive(event);

  assert.equal(received.id, event.eventId);
  assert.equal(received.outboxEventId, event.eventId);
  assert.equal(received.storyId, PILOT_FIXTURES.story.id);
  assert.equal(received.storyVersion, 2);
  assert.equal(received.strategyVersionId, strategyVersionId);
  assert.equal(received.templateVersionId, templateVersionId);

  const selected = await repository.listUnreceived({
    batchSize: 10,
  });
  assert.deepEqual(selected, []);
});

test("the first dossier uses only the durable receipt for the exact approved Story", async () => {
  const stories = new PostgresStoryRepository(pool);
  const approved = await stories.findById(PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.story.id);
  assert.ok(approved);
  const target = { workspaceId: approved.workspaceId, channelProfileId: approved.channelProfileId,
    storyId: approved.id, storyVersion: approved.version, factsVersion: approved.factsVersion };
  const dossier = new PostgresEditorialDossierRepository(pool);
  assert.equal(await dossier.initialKickoffCorrelation(target), null);
  const event = await readEvent();
  await new PostgresStoryApprovedKickoffRepository(pool).receive(event);
  assert.equal(await dossier.initialKickoffCorrelation(target), event.correlationId);
  assert.equal(await dossier.initialKickoffCorrelation({ ...target, channelProfileId: strategyVersionId }), null);
  assert.equal(await dossier.initialKickoffCorrelation({ ...target, storyVersion: target.storyVersion + 1 }), null);
  assert.equal(await dossier.initialKickoffCorrelation({ ...target, factsVersion: target.factsVersion + 1 }), null);

  try {
    await authorizeProductionStartFixture(pool,event.eventId,false);
    const grant=await authorizeProductionStartFixture(pool,event.eventId);
    const cockpit=new PostgresCockpitRepository(pool);
    const inputs=await cockpit.editorialInputs(target.workspaceId,target.storyId,grant.editorialDossierContentHash);
    assert.ok(inputs);
    assert.equal(inputs.dossier.contentHash,grant.editorialDossierContentHash);
    assert.deepEqual(inputs.thumbnailProfiles,[grant.thumbnailPresentationProfile]);
    assert.equal(await cockpit.editorialInputs(target.workspaceId,target.channelProfileId,grant.editorialDossierContentHash),null);
    assert.equal(await cockpit.editorialInputs(target.workspaceId,target.storyId,"a".repeat(64)),null);
    const video=await cockpit.video(target.workspaceId,target.storyId);
    assert.ok(video);
    assert.deepEqual((video.editorialReviews as {id:string}[]).map(review=>review.id),[grant.reviewSetId]);
  } finally {
    await clearProductionStartFixtures(pool);
  }
});

test("concurrent draft submissions with the same operation create one exact Story", async () => {
  const repo = new PostgresStoryRepository(pool);
  const input = {
    id: "84000000-0000-4000-8000-000000000022",
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    topicCandidateId: null,
    title: "Apollo 11",
    angle: "Le logiciel embarqué",
    promise: "Expliquer le délestage",
    whyNow: "Contexte",
    viewerValue: "Compréhension",
    editorialOpportunityRef: null,
    differentiationStatement: null,
    audience: "Grand public",
    summary: "Source à vérifier",
    riskLevel: "LOW" as const,
  };
  const [first, replay] = await Promise.all([repo.create(input, true), repo.create(input, true)]);
  assert.deepEqual(replay, first);
  assert.equal(first.status, "DRAFT");
  await assert.rejects(() => repo.create({ ...input, title: "Autre sujet" }, true),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_CREATE_CONFLICT");
  const persisted = await repo.findById(input.workspaceId, input.id);
  assert.deepEqual(persisted, first);
});

test("duplicate and concurrent delivery create exactly one logical kickoff", async () => {
  const repository =
    new PostgresStoryApprovedKickoffRepository(pool);
  const event = await readEvent();

  const [first, second] = await Promise.all([
    repository.receive(event),
    repository.receive(event),
  ]);

  assert.equal(second.id, first.id);

  const count = await pool.query<{ count: string }>(
    `SELECT count(*) FROM story_approved_kickoff_receipts`,
  );
  assert.equal(Number(count.rows[0]?.count), 1);
});

test("PostgreSQL reconstructs a receipt after complete Redis loss", async () => {
  const repository =
    new PostgresStoryApprovedKickoffRepository(pool);
  const recovery =
    new RecoverStoryApprovedKickoffs(repository);

  const result = await recovery.execute({ batchSize: 10 });

  assert.deepEqual(result.failures, []);
  assert.equal(result.selectedCount, 1);
  assert.equal(result.receivedCount, 1);

  const replay = await recovery.execute({ batchSize: 10 });
  assert.equal(replay.selectedCount, 0);
  assert.equal(replay.receivedCount, 0);
});

test("a transactional crash leaves no partial receipt and replay succeeds", async () => {
  const repository =
    new PostgresStoryApprovedKickoffRepository(pool);
  const event = await readEvent();

  await pool.query(`
    CREATE FUNCTION fail_kickoff_receipt_for_test()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      RAISE EXCEPTION 'simulated receipt crash';
    END;
    $$;

    CREATE TRIGGER fail_kickoff_receipt_for_test
    BEFORE INSERT
    ON story_approved_kickoff_receipts
    FOR EACH ROW
    EXECUTE FUNCTION fail_kickoff_receipt_for_test();
  `);

  await assert.rejects(
    repository.receive(event),
    /simulated receipt crash/,
  );

  const afterCrash = await pool.query<{ count: string }>(
    `SELECT count(*) FROM story_approved_kickoff_receipts`,
  );
  assert.equal(Number(afterCrash.rows[0]?.count), 0);

  await pool.query(`
    DROP TRIGGER fail_kickoff_receipt_for_test
      ON story_approved_kickoff_receipts;
    DROP FUNCTION fail_kickoff_receipt_for_test();
  `);

  const replay = await repository.receive(event);
  assert.equal(replay.id, event.eventId);
});

test("a forged delivery cannot obtain PostgreSQL kickoff authority", async () => {
  const repository =
    new PostgresStoryApprovedKickoffRepository(pool);
  const event = await readEvent();

  await assert.rejects(
    repository.receive({
      ...event,
      correlationId:
        "84000000-0000-4000-8000-000000000099",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "STORY_APPROVED_KICKOFF_CONFLICT",
      );
      return true;
    },
  );

  const count = await pool.query<{ count: string }>(
    `SELECT count(*) FROM story_approved_kickoff_receipts`,
  );
  assert.equal(Number(count.rows[0]?.count), 0);
});
