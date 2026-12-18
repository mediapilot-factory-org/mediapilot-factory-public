import assert from "node:assert/strict";
import test from "node:test";

import {
  BuildStoryPromptContext,
  ConservativeUtf8TokenEstimator,
  type StoryContextRecord,
  type StoryContextRepository,
} from "../../src/index.js";
import type { Story } from "@mediapilot/domain";

const workspaceId = "94000000-0000-4000-8000-000000000001";
const storyId = "94000000-0000-4000-8000-000000000002";
const channelProfileId = "94000000-0000-4000-8000-000000000003";
const sourceItemId = "94000000-0000-4000-8000-000000000004";
const promptVersionId = "94000000-0000-4000-8000-000000000005";

const now = new Date("2026-08-30T22:00:00.000Z");

const story = {
  id: storyId,
  workspaceId,
  channelProfileId,
  topicCandidateId: null,
  title: "Versioned prompt Story",
  angle: "Expliquer un fait vérifié.",
  promise: "Donner une explication claire.",
  whyNow: "Le sujet est utile maintenant.",
  viewerValue: "Comprendre sans spéculation.",
  editorialOpportunityRef: null,
  differentiationStatement: null,
  audience: "Audience francophone",
  summary: "Story de test.",
  status: "APPROVED",
  riskLevel: "LOW",
  factsVersion: 1,
  frozenStrategyVersionId: "94000000-0000-4000-8000-000000000006",
  frozenTemplateVersionId: "94000000-0000-4000-8000-000000000007",
  approvedBy: "94000000-0000-4000-8000-000000000008",
  approvedAt: now,
  createdAt: now,
  updatedAt: now,
  version: 2,
} satisfies Story;

const record: StoryContextRecord = {
  story,
  channelProfile: {
    id: channelProfileId,
    workspaceId,
    language: "fr-FR",
    version: 1,
  },
  facts: [{
    id: "fact-1",
    storyId,
    statement: "Le fait est vérifié.",
    status: "VERIFIED",
    sourceRefs: [sourceItemId],
  }],
  linkedSources: [{
    sourceItemId,
    verifiedAt: now,
    verifiedBy: story.approvedBy,
  }],
  referencedSources: [{
    sourceItemId,
    workspaceId,
    sourceStatus: "ACTIVE",
    safetyStatus: "SAFE",
  }],
  prompt: {
    definition: {
      id: "script-definition",
      workspaceId,
      key: "script.youtube-long.fr",
      purpose: "Script prompt",
      status: "ACTIVE",
      createdAt: now,
    },
    version: {
      id: promptVersionId,
      promptDefinitionId: "script-definition",
      versionNumber: 2,
      status: "PUBLISHED",
      content: "Instruction système immuable v2.",
      inputSchema: {
        $id: "mediapilot://prompts/script/input/v1",
      },
      outputSchema: {
        $id: "mediapilot://prompts/script/output/v1",
      },
      modelPolicy: {
        contextTargetMaxTokens: 8_000,
      },
      contentHash: "a".repeat(64),
      publishedBy: story.approvedBy,
      publishedAt: now,
      createdAt: now,
    },
  },
};

const repository: StoryContextRepository = {
  async load() {
    return record;
  },
};

test("an exact published PromptVersion v2 may use the stable v1 Script context contract", async () => {
  const context = await new BuildStoryPromptContext(
    repository,
    new ConservativeUtf8TokenEstimator(),
  ).execute({
    workspaceId,
    storyId,
    promptVersionId,
    kind: "SCRIPT",
    targetDurationMinutes: 8,
  });

  assert.equal(context.version, 1);
  assert.equal(context.promptVersionId, promptVersionId);
  assert.equal(context.promptKey, "script.youtube-long.fr");
  assert.equal(context.outputSchema["$id"], "mediapilot://prompts/script/output/v1");
  assert.equal(context.storyVersion, 2);
  assert.equal(context.factsVersion, 1);
});
