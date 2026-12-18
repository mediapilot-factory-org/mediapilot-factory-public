import assert from "node:assert/strict";
import test from "node:test";

import type {
  ApproveStoryInput,
  CreateStoryInput,
  StoryRepository,
} from "@mediapilot/application";
import type {
  Story,
  StoryApprovalEvidence,
} from "@mediapilot/domain";

import { buildApp } from "../src/app.js";
import { FakeApiActorRepository, testAuthorization } from "./fake-api-actor.js";

const workspaceId =
  "11111111-1111-4111-8111-111111111111";
const channelProfileId =
  "22222222-2222-4222-8222-222222222222";
const userId =
  "33333333-3333-4333-8333-333333333333";
const correlationId =
  "44444444-4444-4444-8444-444444444444";

class FakeStoryRepository implements StoryRepository {
  private readonly stories = new Map<string, Story>();

  public evidence: StoryApprovalEvidence = {
    hasVerifiedPrimarySource: true,
    verifiedFactCount: 1,
    unresolvedFactCount: 0,
  };

  public async create(
    input: CreateStoryInput,
  ): Promise<Story> {
    const now = new Date("2026-07-15T12:00:00.000Z");

    const story: Story = {
      ...input,
      status: "DRAFT",
      factsVersion: 1,
      frozenStrategyVersionId: null,
      frozenTemplateVersionId: null,
      approvedBy: null,
      approvedAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    this.stories.set(story.id, story);

    return story;
  }

  public async findById(
    requestedWorkspaceId: string,
    storyId: string,
  ): Promise<Story | null> {
    const story = this.stories.get(storyId);

    if (
      !story ||
      story.workspaceId !== requestedWorkspaceId
    ) {
      return null;
    }

    return story;
  }

  public async getApprovalEvidence(
    _workspaceId: string,
    _storyId: string,
  ): Promise<StoryApprovalEvidence> {
    return this.evidence;
  }

  public async approve(
    input: ApproveStoryInput,
  ): Promise<Story> {
    const story = this.stories.get(input.storyId);

    if (!story) {
      throw new Error("Story not found");
    }

    const approvedStory: Story = {
      ...story,
      status: "APPROVED",
      frozenStrategyVersionId:
        "55555555-5555-4555-8555-555555555555",
      frozenTemplateVersionId:
        "66666666-6666-4666-8666-666666666666",
      approvedBy: input.approvedBy,
      approvedAt: new Date(
        "2026-07-15T12:30:00.000Z",
      ),
      updatedAt: new Date(
        "2026-07-15T12:30:00.000Z",
      ),
      version: story.version + 1,
    };

    this.stories.set(input.storyId, approvedStory);

    return approvedStory;
  }

  public put(story: Story): void {
    this.stories.set(story.id, story);
  }
}

function createReadyStory(id: string): Story {
  const now = new Date("2026-07-15T12:00:00.000Z");

  return {
    id,
    workspaceId,
    channelProfileId,
    topicCandidateId: null,
    title: "A documented Story",
    angle: "Explain why the subject matters now.",
    promise: "Deliver a documented explanation.",
    whyNow: "The subject was just confirmed.",
    viewerValue: "Understand the verified impact.",
    editorialOpportunityRef: null,
    differentiationStatement: null,
    audience: "French technology viewers",
    summary: "A Story ready for editorial review.",
    status: "READY_FOR_REVIEW",
    riskLevel: "LOW",
    factsVersion: 1,
    frozenStrategyVersionId: null,
    frozenTemplateVersionId: null,
    approvedBy: null,
    approvedAt: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };
}

test("POST /api/v1/stories creates a Story", async (context) => {
  const repository = new FakeStoryRepository();
  const app = buildApp({
    logger: false,
    storyRepository: repository,
    apiActorRepository: new FakeApiActorRepository(),
  });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "POST",
    url: "/api/v1/stories",
    headers: { authorization: testAuthorization },
    payload: {
      workspaceId,
      channelProfileId,
      title: "  New Story  ",
      angle: "  A specific editorial angle.  ",
      promise: "  A concrete promise.  ",
      whyNow: "  A timely reason.  ",
      viewerValue: "  A clear viewer benefit.  ",
      audience: "  French technology viewers  ",
      summary: "  A documented summary.  ",
      riskLevel: "LOW",
    },
  });

  assert.equal(response.statusCode, 201);

  const body = response.json();

  assert.equal(body.status, "DRAFT");
  assert.equal(body.title, "New Story");
  assert.equal(body.angle, "A specific editorial angle.");
  assert.equal(body.promise, "A concrete promise.");
  assert.equal(body.whyNow, "A timely reason.");
  assert.equal(body.viewerValue, "A clear viewer benefit.");
  assert.equal(body.editorialOpportunityRef, null);
  assert.equal(body.differentiationStatement, null);
  assert.equal(body.version, 1);
});

test("POST requires the complete editorial context", async (context) => {
  const app = buildApp({
    logger: false,
    storyRepository: new FakeStoryRepository(),
    apiActorRepository: new FakeApiActorRepository(),
  });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "POST",
    url: "/api/v1/stories",
    headers: { authorization: testAuthorization },
    payload: {
      workspaceId,
      channelProfileId,
      title: "Incomplete Story",
      angle: "A specific editorial angle.",
      whyNow: "A timely reason.",
      viewerValue: "A clear viewer benefit.",
      audience: "French technology viewers",
      summary: "A documented summary.",
      riskLevel: "LOW",
    },
  });

  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error.code, "STORY_INVALID_INPUT");
  assert.equal(response.json().error.details.field, "promise");
});

test("GET /api/v1/stories/:id returns a Story", async (context) => {
  const repository = new FakeStoryRepository();
  const story = createReadyStory(
    "55555555-5555-4555-8555-555555555555",
  );

  repository.put(story);

  const app = buildApp({
    logger: false,
    storyRepository: repository,
    apiActorRepository: new FakeApiActorRepository(),
  });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url:
      `/api/v1/stories/${story.id}` +
      `?workspaceId=${workspaceId}`,
    headers: { authorization: testAuthorization },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().id, story.id);
});

test("GET returns a uniform not-found error", async (context) => {
  const app = buildApp({
    logger: false,
    storyRepository: new FakeStoryRepository(),
    apiActorRepository: new FakeApiActorRepository(),
  });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url:
      "/api/v1/stories/" +
      "66666666-6666-4666-8666-666666666666" +
      `?workspaceId=${workspaceId}`,
    headers: { authorization: testAuthorization },
  });

  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), {
    error: {
      code: "STORY_NOT_FOUND",
      message: "The Story was not found.",
      details: {
        storyId:
          "66666666-6666-4666-8666-666666666666",
      },
    },
  });
});

test("POST approve validates a Story", async (context) => {
  const repository = new FakeStoryRepository();
  const story = createReadyStory(
    "77777777-7777-4777-8777-777777777777",
  );

  repository.put(story);

  const app = buildApp({
    logger: false,
    storyRepository: repository,
    apiActorRepository: new FakeApiActorRepository(),
  });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "POST",
    url: `/api/v1/stories/${story.id}/approve`,
    payload: {
      workspaceId,
      expectedVersion: 1,
    },
    headers: {
      authorization: testAuthorization,
      "x-correlation-id": correlationId,
    },
  });

  assert.equal(response.statusCode, 200);

  const body = response.json();

  assert.equal(body.status, "APPROVED");
  assert.equal(body.approvedBy, userId);
  assert.equal(body.version, 2);
});

test("POST approve returns a uniform version conflict", async (context) => {
  const repository = new FakeStoryRepository();
  const story = createReadyStory(
    "88888888-8888-4888-8888-888888888888",
  );

  repository.put(story);

  const app = buildApp({
    logger: false,
    storyRepository: repository,
    apiActorRepository: new FakeApiActorRepository(),
  });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "POST",
    url: `/api/v1/stories/${story.id}/approve`,
    payload: {
      workspaceId,
      expectedVersion: 9,
    },
    headers: {
      authorization: testAuthorization,
      "x-correlation-id": correlationId,
    },
  });

  assert.equal(response.statusCode, 409);
  assert.equal(
    response.json().error.code,
    "STORY_VERSION_CONFLICT",
  );
});

test("Story commands fail closed without authentication or an authorized role", async (context) => {
  const repository = new FakeStoryRepository();
  const app = buildApp({
    logger: false,
    storyRepository: repository,
    apiActorRepository: new FakeApiActorRepository("VIEWER"),
  });
  context.after(async () => app.close());

  const unauthenticated = await app.inject({
    method: "POST",
    url: "/api/v1/stories",
    payload: { workspaceId, channelProfileId },
  });
  assert.equal(unauthenticated.statusCode, 401);
  assert.equal(unauthenticated.json().error.code, "API_AUTHENTICATION_REQUIRED");

  const unauthorized = await app.inject({
    method: "POST",
    url: "/api/v1/stories",
    headers: { authorization: testAuthorization },
    payload: { workspaceId, channelProfileId },
  });
  assert.equal(unauthorized.statusCode, 403);
  assert.equal(unauthorized.json().error.code, "API_AUTHORIZATION_DENIED");
});

test("Story approval rejects caller-supplied actor and correlation fields", async (context) => {
  const repository = new FakeStoryRepository();
  const story = createReadyStory("99999999-9999-4999-8999-999999999998");
  repository.put(story);
  const app = buildApp({
    logger: false,
    storyRepository: repository,
    apiActorRepository: new FakeApiActorRepository(),
  });
  context.after(async () => app.close());

  const response = await app.inject({
    method: "POST",
    url: `/api/v1/stories/${story.id}/approve`,
    headers: {
      authorization: testAuthorization,
      "x-correlation-id": correlationId,
    },
    payload: {
      workspaceId,
      expectedVersion: 1,
      approvedBy: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      correlationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    },
  });
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error.code, "STORY_INVALID_INPUT");
});
