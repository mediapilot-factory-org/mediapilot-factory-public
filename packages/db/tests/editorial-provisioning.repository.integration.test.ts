import assert from "node:assert/strict";
import test from "node:test";

import {
  ApproveStory,
  CreateEditorialSource,
  CreateEditorialSourceItem,
  CreateStory,
  CreateVerifiedStoryFact,
  DecideSourceItemSafety,
  MarkStoryReadyForReview,
  StartStoryResearch,
  VerifyStorySource,
} from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";

import {
  PostgresEditorialProvisioningRepository,
  PostgresStoryRepository,
  createDatabasePool,
} from "../src/index.js";
import {
  clearAuthorityFixtures,
  seedCurrentAuthorityPair,
} from "./helpers/story-authority-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
if (process.env.MEDIAPILOT_DB_TESTS !== "1" || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Destructive database tests require MEDIAPILOT_DB_TESTS=1 and a database name ending with _test");
}

const workspaceId = "71000000-0000-4000-8000-000000000001";
const otherWorkspaceId = "71000000-0000-4000-8000-000000000002";
const actorId = "71000000-0000-4000-8000-000000000003";
const channelProfileId = "71000000-0000-4000-8000-000000000004";
const sourceId = "71000000-0000-4000-8000-000000000005";
const sourceItemId = "71000000-0000-4000-8000-000000000006";
const storyId = "71000000-0000-4000-8000-000000000007";
const factId = "71000000-0000-4000-8000-000000000008";
const correlationId = "71000000-0000-4000-8000-000000000009";
const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 2 });
const editorialRepository = new PostgresEditorialProvisioningRepository(pool);
const storyRepository = new PostgresStoryRepository(pool);
const authority = { workspaceId, actorId, correlationId };

async function clearFixture(): Promise<void> {
  await pool.query(`TRUNCATE TABLE outbox_events, audit_logs, story_facts, story_sources,
    stories, source_items, sources CASCADE`);
  await clearAuthorityFixtures(pool);
  await pool.query("TRUNCATE TABLE channel_profiles, workspace_memberships, users, workspaces CASCADE");
}
async function resetFixture(): Promise<void> {
  await clearFixture();
  await pool.query(`INSERT INTO workspaces (id, name, slug, status, default_timezone) VALUES
    ($1, 'Editorial Workspace', 'editorial-workspace', 'ACTIVE', 'Europe/Paris'),
    ($2, 'Other Workspace', 'other-workspace', 'ACTIVE', 'Europe/Paris')`,
  [workspaceId, otherWorkspaceId]);
  await pool.query(`INSERT INTO users (id, email, display_name, status)
    VALUES ($1, 'editorial@example.com', 'Editorial Owner', 'ACTIVE')`, [actorId]);
  await pool.query(`INSERT INTO workspace_memberships (workspace_id, user_id, role)
    VALUES ($1, $2, 'OWNER')`, [workspaceId, actorId]);
  await pool.query(`INSERT INTO channel_profiles
    (id, workspace_id, name, slug, niche, language, country, timezone, status)
    VALUES ($1, $2, 'Editorial Channel', 'editorial-channel', 'Technology', 'fr', 'FR', 'Europe/Paris', 'ACTIVE')`,
  [channelProfileId, workspaceId]);
  await seedCurrentAuthorityPair(pool, { workspaceId, channelProfileId, actorId,
    strategyVersionId: "71000000-0000-4000-8000-000000000010",
    templateVersionId: "71000000-0000-4000-8000-000000000011", versionNumber: 1 });
}
async function createStory(): Promise<void> {
  await new CreateStory(storyRepository).execute({ id: storyId, workspaceId, channelProfileId,
    topicCandidateId: null, title: "Production evidence story", angle: "A verified angle",
    promise: "A documented answer", whyNow: "Confirmed today", viewerValue: "Understand the evidence",
    editorialOpportunityRef: null, differentiationStatement: null, audience: "Editors",
    summary: "A durable editorial evidence path", riskLevel: "LOW" });
}
async function createSafeItem(id = sourceItemId): Promise<void> {
  await new CreateEditorialSource(editorialRepository).execute({ ...authority, id: sourceId,
    name: "Official source", sourceType: "WEBSITE", baseUrl: "https://example.com/",
    language: "fr", trustScore: 95 });
  await new CreateEditorialSourceItem(editorialRepository).execute({ ...authority, id,
    sourceId, externalId: "article-1", canonicalUrl: "https://example.com/article-1",
    title: "Verified article", publishedAt: new Date("2026-08-29T08:00:00.000Z"),
    contentText: "Durable source content for the acceptance Story." });
  await new DecideSourceItemSafety(editorialRepository).execute({ ...authority,
    sourceItemId: id, decision: "SAFE" });
}

test.beforeEach(resetFixture);
test.after(async () => { await clearFixture(); await pool.end(); });

test("PostgreSQL persists the atomic evidence path and leaves approval to the existing boundary", async () => {
  await createStory();
  const researching = await new StartStoryResearch(editorialRepository).execute({ ...authority,
    storyId, expectedStoryVersion: 1 });
  assert.equal(researching.status, "RESEARCHING");
  assert.equal(researching.version, 2);
  await createSafeItem();
  const linked = await new VerifyStorySource(editorialRepository).execute({ ...authority,
    storyId, sourceItemId, role: "PRIMARY", claimNotes: "Primary official evidence",
    expectedStoryVersion: 2 });
  assert.equal(linked.verifiedBy, actorId);
  assert.equal(linked.storyVersion, 3);

  const fact = await new CreateVerifiedStoryFact(editorialRepository).execute({ ...authority,
    id: factId, storyId, statement: "The official source confirms the event.", factType: "CLAIM",
    confidence: 1, sourceRefs: [sourceItemId], expectedStoryVersion: 3 });
  assert.equal(fact.status, "VERIFIED");
  assert.equal(fact.factsVersion, 2);
  assert.equal(fact.storyVersion, 4);

  const ready = await new MarkStoryReadyForReview(editorialRepository).execute({ ...authority,
    storyId, expectedStoryVersion: 4 });
  assert.equal(ready.status, "READY_FOR_REVIEW");
  assert.equal(ready.approvedBy, null);
  assert.equal(ready.frozenStrategyVersionId, null);
  assert.equal(ready.version, 5);
  const linkedReplay = await new VerifyStorySource(editorialRepository).execute({ ...authority,
    storyId, sourceItemId, role: "PRIMARY", claimNotes: "Primary official evidence",
    expectedStoryVersion: 2 });
  assert.equal(linkedReplay.verifiedAt.toISOString(), linked.verifiedAt.toISOString());
  assert.equal(linkedReplay.storyVersion, 3);
  const factReplay = await new CreateVerifiedStoryFact(editorialRepository).execute({ ...authority,
    id: factId, storyId, statement: "The official source confirms the event.", factType: "CLAIM",
    confidence: 1, sourceRefs: [sourceItemId], expectedStoryVersion: 3 });
  assert.equal(factReplay.verifiedBy, actorId);
  assert.equal(factReplay.storyVersion, 4);
  assert.equal(factReplay.factsVersion, 2);
  const readyReplay = await new MarkStoryReadyForReview(editorialRepository).execute({ ...authority,
    storyId, expectedStoryVersion: 4 });
  assert.equal(readyReplay.version, 5);
  await assert.rejects(
    new VerifyStorySource(editorialRepository).execute({ ...authority,
      storyId, sourceItemId, role: "PRIMARY", claimNotes: "Primary official evidence",
      expectedStoryVersion: 3 }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_VERSION_CONFLICT",
  );
  await assert.rejects(
    new CreateVerifiedStoryFact(editorialRepository).execute({ ...authority,
      id: factId, storyId, statement: "The official source confirms the event.", factType: "CLAIM",
      confidence: 1, sourceRefs: [sourceItemId], expectedStoryVersion: 4 }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_VERSION_CONFLICT",
  );
  await assert.rejects(
    new MarkStoryReadyForReview(editorialRepository).execute({ ...authority,
      storyId, expectedStoryVersion: 5 }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_VERSION_CONFLICT",
  );

  const evidence = await storyRepository.getApprovalEvidence(workspaceId, storyId);
  assert.deepEqual(evidence, { hasVerifiedPrimarySource: true, verifiedFactCount: 1, unresolvedFactCount: 0 });
  const approved = await new ApproveStory(storyRepository).execute({ storyId, workspaceId,
    approvedBy: actorId, expectedVersion: 5, correlationId });
  assert.equal(approved.status, "APPROVED");

  const audits = await pool.query<{ action: string }>(`SELECT action FROM audit_logs
    WHERE workspace_id = $1 AND correlation_id = $2 ORDER BY created_at`, [workspaceId, correlationId]);
  assert.deepEqual(audits.rows.map((row) => row.action), [
    "STORY_RESEARCH_STARTED", "EDITORIAL_SOURCE_CREATED", "EDITORIAL_SOURCE_ITEM_CREATED", "SOURCE_ITEM_SAFETY_DECIDED",
    "STORY_SOURCE_VERIFIED", "STORY_FACT_VERIFIED", "STORY_READY_FOR_REVIEW", "STORY_VALIDATED",
  ]);
});

test("PostgreSQL blocks StartResearch for durable BLOCKED and ARCHIVED Channel Profiles", async () => {
  await createStory();
  for (const status of ["BLOCKED", "ARCHIVED"] as const) {
    await pool.query("UPDATE channel_profiles SET status = $2 WHERE id = $1", [channelProfileId, status]);
    await assert.rejects(
      new StartStoryResearch(editorialRepository).execute({ ...authority,
        storyId, expectedStoryVersion: 1 }),
      (error: unknown) => error instanceof DomainError && error.code === "STORY_INVALID_STATE",
    );
    const unchanged = await storyRepository.findById(workspaceId, storyId);
    assert.equal(unchanged?.status, "DRAFT");
    assert.equal(unchanged?.version, 1);
  }
  const audits = await pool.query<{ count: string }>(`SELECT count(*) FROM audit_logs
    WHERE workspace_id = $1 AND resource_id = $2 AND action = 'STORY_RESEARCH_STARTED'`,
  [workspaceId, storyId]);
  assert.equal(Number(audits.rows[0]!.count), 0);
});

test("PostgreSQL rejects unsafe, dangling, cross-workspace, stale and divergent evidence", async () => {
  await new CreateEditorialSource(editorialRepository).execute({ ...authority, id: sourceId,
    name: "Official source", sourceType: "WEBSITE", baseUrl: "https://example.com/",
    language: null, trustScore: 95 });
  await new CreateEditorialSourceItem(editorialRepository).execute({ ...authority, id: sourceItemId,
    sourceId, externalId: null, canonicalUrl: "https://example.com/article",
    title: "Pending item", publishedAt: null, contentText: "Pending durable content." });
  await createStory();
  await assert.rejects(
    new VerifyStorySource(editorialRepository).execute({ ...authority, storyId, sourceItemId,
      role: "PRIMARY", claimNotes: null, expectedStoryVersion: 1 }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_INVALID_STATE",
  );
  await new StartStoryResearch(editorialRepository).execute({ ...authority,
    storyId, expectedStoryVersion: 1 });

  await assert.rejects(
    new VerifyStorySource(editorialRepository).execute({ ...authority, storyId, sourceItemId,
      role: "PRIMARY", claimNotes: null, expectedStoryVersion: 2 }),
    (error: unknown) => error instanceof DomainError && error.code === "EDITORIAL_PROVISIONING_INVALID",
  );
  await new DecideSourceItemSafety(editorialRepository).execute({ ...authority, sourceItemId, decision: "SAFE" });
  await new VerifyStorySource(editorialRepository).execute({ ...authority, storyId, sourceItemId,
    role: "PRIMARY", claimNotes: null, expectedStoryVersion: 2 });

  await assert.rejects(
    new CreateVerifiedStoryFact(editorialRepository).execute({ ...authority, id: factId, storyId,
      statement: "Dangling fact", factType: "CLAIM", confidence: 1,
      sourceRefs: ["71000000-0000-4000-8000-000000000099"], expectedStoryVersion: 3 }),
    (error: unknown) => error instanceof DomainError && error.code === "EDITORIAL_PROVISIONING_INVALID",
  );
  await assert.rejects(
    new CreateVerifiedStoryFact(editorialRepository).execute({ ...authority, id: factId, storyId,
      statement: "Valid fact", factType: "CLAIM", confidence: 1,
      sourceRefs: [sourceItemId], expectedStoryVersion: 2 }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_VERSION_CONFLICT",
  );
  await assert.rejects(
    new MarkStoryReadyForReview(editorialRepository).execute({ ...authority, storyId, expectedStoryVersion: 3 }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_MISSING_VERIFIED_FACT",
  );
  await assert.rejects(
    new CreateEditorialSource(editorialRepository).execute({ ...authority, id: sourceId,
      name: "Divergent", sourceType: "MANUAL", baseUrl: null, language: null, trustScore: 1 }),
    (error: unknown) => error instanceof DomainError && error.code === "EDITORIAL_PROVISIONING_CONFLICT",
  );
  await assert.rejects(
    new CreateEditorialSourceItem(editorialRepository).execute({ ...authority,
      workspaceId: otherWorkspaceId, id: "71000000-0000-4000-8000-000000000012",
      sourceId, externalId: null, canonicalUrl: "https://example.com/cross-workspace",
      title: "Cross workspace", publishedAt: null, contentText: "Cross workspace content." }),
    (error: unknown) => error instanceof DomainError && error.code === "EDITORIAL_PROVISIONING_NOT_FOUND",
  );
});
