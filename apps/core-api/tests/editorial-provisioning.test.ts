import assert from "node:assert/strict";
import test from "node:test";

import {
  ApproveStory,
  type ApproveStoryInput,
  type CreateEditorialSourceInput,
  type CreateEditorialSourceItemInput,
  type CreateStoryInput,
  type CreateVerifiedStoryFactInput,
  type DecideSourceItemSafetyInput,
  type EditorialProvisioningRepository,
  type EditorialSource,
  type EditorialSourceItem,
  type MarkStoryReadyForReviewInput,
  type StartStoryResearchInput,
  type StoryRepository,
  type VerifiedStoryFact,
  type VerifiedStorySource,
  type VerifyStorySourceInput,
} from "@mediapilot/application";
import {
  DomainError,
  assertStoryCanBeMarkedReadyForReview,
  assertStoryCanStartResearch,
  type Story,
  type StoryApprovalEvidence,
} from "@mediapilot/domain";

import { buildApp } from "../src/app.js";
import {
  FakeApiActorRepository,
  testActorId,
  testAuthorization,
} from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const channelProfileId = "22222222-2222-4222-8222-222222222222";
const sourceId = "44444444-4444-4444-8444-444444444444";
const sourceItemId = "55555555-5555-4555-8555-555555555555";
const factId = "66666666-6666-4666-8666-666666666666";
const correlationId = "77777777-7777-4777-8777-777777777777";
const headers = { authorization: testAuthorization, "x-correlation-id": correlationId };

class InMemoryEditorialRepository implements StoryRepository, EditorialProvisioningRepository {
  private readonly stories = new Map<string, Story>();
  private source: EditorialSource | null = null;
  private item: EditorialSourceItem | null = null;
  private primaryStoryId: string | null = null;
  private factStoryId: string | null = null;
  private verifiedSource: VerifiedStorySource | null = null;
  private verifiedFact: VerifiedStoryFact | null = null;
  private readyExpectedStoryVersion: number | null = null;

  public async create(input: CreateStoryInput): Promise<Story> {
    const now = new Date("2026-08-29T10:00:00.000Z");
    const story: Story = { ...input, status: "DRAFT", factsVersion: 1,
      frozenStrategyVersionId: null, frozenTemplateVersionId: null,
      approvedBy: null, approvedAt: null, createdAt: now, updatedAt: now, version: 1 };
    this.stories.set(story.id, story);
    return story;
  }
  public async findById(requestedWorkspaceId: string, storyId: string): Promise<Story | null> {
    const story = this.stories.get(storyId);
    return story?.workspaceId === requestedWorkspaceId ? story : null;
  }
  public async getApprovalEvidence(_workspaceId: string, storyId: string): Promise<StoryApprovalEvidence> {
    return { hasVerifiedPrimarySource: this.primaryStoryId === storyId,
      verifiedFactCount: this.factStoryId === storyId ? 1 : 0, unresolvedFactCount: 0 };
  }
  public async approve(input: ApproveStoryInput): Promise<Story> {
    const story = this.stories.get(input.storyId)!;
    const approved: Story = { ...story, status: "APPROVED", approvedBy: input.approvedBy,
      approvedAt: new Date(), frozenStrategyVersionId: "88888888-8888-4888-8888-888888888888",
      frozenTemplateVersionId: "99999999-9999-4999-8999-999999999999", version: story.version + 1 };
    this.stories.set(story.id, approved);
    return approved;
  }
  public async createSource(input: CreateEditorialSourceInput): Promise<EditorialSource> {
    this.source = { ...input, status: "ACTIVE", createdAt: new Date("2026-08-29T10:01:00.000Z") };
    return this.source;
  }
  public async createSourceItem(input: CreateEditorialSourceItemInput): Promise<EditorialSourceItem> {
    if (this.source?.id !== input.sourceId) throw new DomainError("EDITORIAL_PROVISIONING_NOT_FOUND", "source missing");
    this.item = { ...input, fetchedAt: new Date("2026-08-29T10:02:00.000Z"), safetyStatus: "PENDING" };
    return this.item;
  }
  public async decideSourceItemSafety(input: DecideSourceItemSafetyInput): Promise<EditorialSourceItem> {
    if (!this.item || this.item.id !== input.sourceItemId) throw new DomainError("EDITORIAL_PROVISIONING_NOT_FOUND", "item missing");
    this.item = { ...this.item, safetyStatus: input.decision };
    return this.item;
  }
  public async startStoryResearch(input: StartStoryResearchInput): Promise<Story> {
    const story = this.stories.get(input.storyId)!;
    if (story.version !== input.expectedStoryVersion) throw new DomainError("STORY_VERSION_CONFLICT", "version conflict");
    assertStoryCanStartResearch(story);
    const researching: Story = { ...story, status: "RESEARCHING", version: story.version + 1 };
    this.stories.set(story.id, researching);
    return researching;
  }
  public async verifyStorySource(input: VerifyStorySourceInput): Promise<VerifiedStorySource> {
    if (this.verifiedSource) {
      if (this.verifiedSource.storyVersion !== input.expectedStoryVersion + 1) {
        throw new DomainError("STORY_VERSION_CONFLICT", "version conflict");
      }
      return this.verifiedSource;
    }
    const story = this.stories.get(input.storyId)!;
    if (this.item?.safetyStatus !== "SAFE") throw new DomainError("EDITORIAL_PROVISIONING_INVALID", "item unsafe");
    if (story.version !== input.expectedStoryVersion) throw new DomainError("STORY_VERSION_CONFLICT", "version conflict");
    const updated = { ...story, version: story.version + 1 };
    this.stories.set(story.id, updated);
    this.primaryStoryId = input.role === "PRIMARY" ? story.id : null;
    this.verifiedSource = { storyId: story.id, sourceItemId: input.sourceItemId, role: input.role,
      claimNotes: input.claimNotes, verifiedAt: new Date("2026-08-29T10:03:00.000Z"),
      verifiedBy: input.actorId, storyVersion: updated.version };
    return this.verifiedSource;
  }
  public async createVerifiedStoryFact(input: CreateVerifiedStoryFactInput): Promise<VerifiedStoryFact> {
    if (this.verifiedFact) {
      if (this.verifiedFact.storyVersion !== input.expectedStoryVersion + 1) {
        throw new DomainError("STORY_VERSION_CONFLICT", "version conflict");
      }
      return this.verifiedFact;
    }
    const story = this.stories.get(input.storyId)!;
    if (story.version !== input.expectedStoryVersion || !input.sourceRefs.includes(sourceItemId)) {
      throw new DomainError("EDITORIAL_PROVISIONING_INVALID", "invalid fact authority");
    }
    const updated = { ...story, version: story.version + 1, factsVersion: story.factsVersion + 1 };
    this.stories.set(story.id, updated);
    this.factStoryId = story.id;
    this.verifiedFact = { id: input.id, storyId: story.id, statement: input.statement,
      factType: input.factType, confidence: input.confidence, status: "VERIFIED",
      sourceRefs: input.sourceRefs, createdAt: new Date("2026-08-29T10:04:00.000Z"),
      verifiedAt: new Date("2026-08-29T10:04:00.000Z"), verifiedBy: input.actorId,
      storyVersion: updated.version, factsVersion: updated.factsVersion };
    return this.verifiedFact;
  }
  public async markStoryReadyForReview(input: MarkStoryReadyForReviewInput): Promise<Story> {
    const story = this.stories.get(input.storyId)!;
    if (story.status === "READY_FOR_REVIEW") {
      if (this.readyExpectedStoryVersion !== input.expectedStoryVersion) {
        throw new DomainError("STORY_VERSION_CONFLICT", "version conflict");
      }
      return story;
    }
    if (story.version !== input.expectedStoryVersion) throw new DomainError("STORY_VERSION_CONFLICT", "version conflict");
    const evidence = await this.getApprovalEvidence(input.workspaceId, input.storyId);
    assertStoryCanBeMarkedReadyForReview(story, evidence);
    const ready: Story = { ...story, status: "READY_FOR_REVIEW", version: story.version + 1 };
    this.stories.set(story.id, ready);
    this.readyExpectedStoryVersion = input.expectedStoryVersion;
    return ready;
  }
}

test("authenticated API provisions genuine editorial evidence up to READY_FOR_REVIEW", async (context) => {
  const repository = new InMemoryEditorialRepository();
  const app = buildApp({ logger: false, storyRepository: repository,
    editorialProvisioningRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OWNER") });
  context.after(() => app.close());

  let response = await app.inject({ method: "POST", url: "/api/v1/stories",
    headers: { authorization: testAuthorization }, payload: { workspaceId, channelProfileId,
      title: "Acceptance story", angle: "Verified angle", promise: "Verified promise",
      whyNow: "Confirmed today", viewerValue: "Understand the evidence", audience: "Editors",
      summary: "Evidence-backed story", riskLevel: "LOW" } });
  assert.equal(response.statusCode, 201);
  const storyId = response.json().id as string;

  response = await app.inject({ method: "POST", url: `/api/v1/stories/${storyId}/start-research`, headers,
    payload: { workspaceId, expectedStoryVersion: 1 } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "RESEARCHING");
  assert.equal(response.json().version, 2);

  response = await app.inject({ method: "POST", url: "/api/v1/sources", headers,
    payload: { id: sourceId, workspaceId, name: "Official source", sourceType: "WEBSITE",
      baseUrl: "https://example.com", language: "fr", trustScore: 90 } });
  assert.equal(response.statusCode, 201);

  response = await app.inject({ method: "POST", url: `/api/v1/sources/${sourceId}/items`, headers,
    payload: { id: sourceItemId, workspaceId, canonicalUrl: "https://example.com/evidence",
      title: "Evidence", contentText: "A durable, human-reviewed source item." } });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().safetyStatus, "PENDING");

  response = await app.inject({ method: "POST", url: `/api/v1/source-items/${sourceItemId}/safety`, headers,
    payload: { workspaceId, decision: "SAFE" } });
  assert.equal(response.statusCode, 200);

  response = await app.inject({ method: "POST", url: `/api/v1/stories/${storyId}/sources/verify`, headers,
    payload: { workspaceId, sourceItemId, role: "PRIMARY", expectedStoryVersion: 2 } });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().verifiedBy, testActorId);
  assert.equal(response.json().storyVersion, 3);

  response = await app.inject({ method: "POST", url: `/api/v1/stories/${storyId}/facts/verify`, headers,
    payload: { id: factId, workspaceId, statement: "The source confirms the claim.", factType: "CLAIM",
      confidence: 1, sourceRefs: [sourceItemId], expectedStoryVersion: 3 } });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().factsVersion, 2);
  assert.equal(response.json().verifiedBy, testActorId);

  response = await app.inject({ method: "POST", url: `/api/v1/stories/${storyId}/ready-for-review`, headers,
    payload: { workspaceId, expectedStoryVersion: 4 } });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "READY_FOR_REVIEW");
  assert.equal(response.json().approvedBy, null);
  assert.equal(response.json().frozenStrategyVersionId, null);

  const sourceReplay = await app.inject({ method: "POST",
    url: `/api/v1/stories/${storyId}/sources/verify`, headers,
    payload: { workspaceId, sourceItemId, role: "PRIMARY", expectedStoryVersion: 2 } });
  assert.equal(sourceReplay.statusCode, 201);
  assert.equal(sourceReplay.json().storyVersion, 3);
  const factReplay = await app.inject({ method: "POST",
    url: `/api/v1/stories/${storyId}/facts/verify`, headers,
    payload: { id: factId, workspaceId, statement: "The source confirms the claim.", factType: "CLAIM",
      confidence: 1, sourceRefs: [sourceItemId], expectedStoryVersion: 3 } });
  assert.equal(factReplay.statusCode, 201);
  assert.equal(factReplay.json().storyVersion, 4);
  assert.equal(factReplay.json().factsVersion, 2);

  const divergentSourceReplay = await app.inject({ method: "POST",
    url: `/api/v1/stories/${storyId}/sources/verify`, headers,
    payload: { workspaceId, sourceItemId, role: "PRIMARY", expectedStoryVersion: 3 } });
  assert.equal(divergentSourceReplay.statusCode, 409);
  assert.equal(divergentSourceReplay.json().error.code, "STORY_VERSION_CONFLICT");
  const divergentFactReplay = await app.inject({ method: "POST",
    url: `/api/v1/stories/${storyId}/facts/verify`, headers,
    payload: { id: factId, workspaceId, statement: "The source confirms the claim.", factType: "CLAIM",
      confidence: 1, sourceRefs: [sourceItemId], expectedStoryVersion: 4 } });
  assert.equal(divergentFactReplay.statusCode, 409);
  assert.equal(divergentFactReplay.json().error.code, "STORY_VERSION_CONFLICT");
  const readyReplay = await app.inject({ method: "POST",
    url: `/api/v1/stories/${storyId}/ready-for-review`, headers,
    payload: { workspaceId, expectedStoryVersion: 4 } });
  assert.equal(readyReplay.statusCode, 200);
  assert.equal(readyReplay.json().version, 5);
  const divergentReadyReplay = await app.inject({ method: "POST",
    url: `/api/v1/stories/${storyId}/ready-for-review`, headers,
    payload: { workspaceId, expectedStoryVersion: 5 } });
  assert.equal(divergentReadyReplay.statusCode, 409);
  assert.equal(divergentReadyReplay.json().error.code, "STORY_VERSION_CONFLICT");

  const approved = await new ApproveStory(repository).execute({ storyId, workspaceId,
    approvedBy: testActorId, expectedVersion: 5, correlationId });
  assert.equal(approved.status, "APPROVED");
});

test("editorial routes reject unauthorized actors and verifier spoofing", async (context) => {
  const repository = new InMemoryEditorialRepository();
  const viewerApp = buildApp({ logger: false, editorialProvisioningRepository: repository,
    apiActorRepository: new FakeApiActorRepository("VIEWER") });
  context.after(() => viewerApp.close());
  const denied = await viewerApp.inject({ method: "POST", url: "/api/v1/sources", headers,
    payload: { id: sourceId, workspaceId, name: "Source", sourceType: "MANUAL", trustScore: 100 } });
  assert.equal(denied.statusCode, 403);

  const ownerApp = buildApp({ logger: false, editorialProvisioningRepository: repository,
    apiActorRepository: new FakeApiActorRepository("OWNER") });
  context.after(() => ownerApp.close());
  const spoofed = await ownerApp.inject({ method: "POST",
    url: `/api/v1/stories/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/sources/verify`, headers,
    payload: { workspaceId, sourceItemId, role: "PRIMARY", expectedStoryVersion: 1,
      verifiedBy: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" } });
  assert.equal(spoofed.statusCode, 422);
  assert.equal(spoofed.json().error.code, "EDITORIAL_PROVISIONING_INVALID");

  for (const sourceRefs of [undefined, "not-an-array", {}, 42, null]) {
    const payload: Record<string, unknown> = { id: factId, workspaceId,
      statement: "Malformed source references", factType: "CLAIM", confidence: 1,
      expectedStoryVersion: 1 };
    if (sourceRefs !== undefined) payload.sourceRefs = sourceRefs;
    const malformed = await ownerApp.inject({ method: "POST",
      url: "/api/v1/stories/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/facts/verify", headers,
      payload });
    assert.equal(malformed.statusCode, 422);
    assert.equal(malformed.json().error.code, "EDITORIAL_PROVISIONING_INVALID");
  }
});
