import assert from "node:assert/strict";
import test from "node:test";

import {
  CreateEditorialSource,
  CreateEditorialSourceItem,
  CreateVerifiedStoryFact,
  MarkStoryReadyForReview,
  StartStoryResearch,
  type EditorialProvisioningRepository,
} from "../../src/index.js";
import { DomainError, type Story } from "@mediapilot/domain";

const authority = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  actorId: "10000000-0000-4000-8000-000000000002",
  correlationId: "10000000-0000-4000-8000-000000000003",
};

class RecordingRepository implements EditorialProvisioningRepository {
  public last: unknown;
  public async createSource(input: Parameters<EditorialProvisioningRepository["createSource"]>[0]) {
    this.last = input;
    return { ...input, status: "ACTIVE" as const, createdAt: new Date() };
  }
  public async createSourceItem(input: Parameters<EditorialProvisioningRepository["createSourceItem"]>[0]) {
    this.last = input;
    return { ...input, fetchedAt: new Date(), safetyStatus: "PENDING" as const };
  }
  public decideSourceItemSafety(): never { throw new Error("not used"); }
  public async startStoryResearch(input: Parameters<EditorialProvisioningRepository["startStoryResearch"]>[0]) {
    this.last = input;
    return { status: "RESEARCHING", version: 2 } as Story;
  }
  public verifyStorySource(): never { throw new Error("not used"); }
  public async createVerifiedStoryFact(input: Parameters<EditorialProvisioningRepository["createVerifiedStoryFact"]>[0]) {
    this.last = input;
    return { ...input, status: "VERIFIED" as const, createdAt: new Date(),
      verifiedAt: new Date(), verifiedBy: input.actorId, storyVersion: 3, factsVersion: 2 };
  }
  public async markStoryReadyForReview(input: Parameters<EditorialProvisioningRepository["markStoryReadyForReview"]>[0]) {
    this.last = input;
    return { status: "READY_FOR_REVIEW", version: 4 } as Story;
  }
}

test("Source and SourceItem use cases normalize URLs and derive content identity", async () => {
  const repository = new RecordingRepository();
  await new CreateEditorialSource(repository).execute({ ...authority,
    id: "20000000-0000-4000-8000-000000000001", name: "  Official source  ",
    sourceType: "WEBSITE", baseUrl: "https://example.com", language: " fr ", trustScore: 90 });
  assert.equal((repository.last as { name: string }).name, "Official source");
  assert.equal((repository.last as { baseUrl: string }).baseUrl, "https://example.com/");

  await new CreateEditorialSourceItem(repository).execute({ ...authority,
    id: "20000000-0000-4000-8000-000000000002",
    sourceId: "20000000-0000-4000-8000-000000000001", externalId: null,
    canonicalUrl: "https://example.com/story", title: " Story ", publishedAt: null,
    contentText: " durable evidence " });
  const item = repository.last as { contentText: string; contentHash: string };
  assert.equal(item.contentText, "durable evidence");
  assert.match(item.contentHash, /^[0-9a-f]{64}$/);
});

test("verified facts require unique source refs and coherent versions", async () => {
  const repository = new RecordingRepository();
  const useCase = new CreateVerifiedStoryFact(repository);
  assert.throws(
    () => useCase.execute({ ...authority, id: "20000000-0000-4000-8000-000000000003",
      storyId: "20000000-0000-4000-8000-000000000004", statement: "Fact",
      factType: "CLAIM", confidence: 1, sourceRefs: [], expectedStoryVersion: 2 }),
    (error: unknown) => error instanceof DomainError && error.code === "EDITORIAL_PROVISIONING_INVALID",
  );
  const fact = await useCase.execute({ ...authority,
    id: "20000000-0000-4000-8000-000000000003",
    storyId: "20000000-0000-4000-8000-000000000004", statement: "Fact",
    factType: "CLAIM", confidence: 1,
    sourceRefs: ["20000000-0000-4000-8000-000000000005"], expectedStoryVersion: 2 });
  assert.equal(fact.status, "VERIFIED");
  assert.equal(fact.factsVersion, 2);
});

test("READY_FOR_REVIEW remains an explicit non-approval command", async () => {
  const repository = new RecordingRepository();
  const story = await new MarkStoryReadyForReview(repository).execute({
    ...authority, storyId: "20000000-0000-4000-8000-000000000004", expectedStoryVersion: 3,
  });
  assert.equal(story.status, "READY_FOR_REVIEW");
  assert.notEqual(story.status, "APPROVED");
});

test("StartResearch is an explicit versioned command", async () => {
  const repository = new RecordingRepository();
  const story = await new StartStoryResearch(repository).execute({
    ...authority, storyId: "20000000-0000-4000-8000-000000000004", expectedStoryVersion: 1,
  });
  assert.equal(story.status, "RESEARCHING");
  assert.equal(story.version, 2);
});
