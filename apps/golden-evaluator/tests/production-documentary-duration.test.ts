import assert from "node:assert/strict";
import test from "node:test";
import {
  computeStoryPromptInputIdentityV1,
  type EditorialGoldenEvaluationEvidence,
  type MaterializeEditorialGoldenEvaluationInput,
  type PreparedScriptPromptContextV1,
} from "@mediapilot/application";
import { MaterializeProductionEditorialGoldenEvaluation } from "../src/materialize-production-editorial-golden-evaluation.js";

test("a documentary at its frozen ten-minute target gets full duration credit", async () => {
  const workspaceId = "workspace-1", storyId = "story-1", channelProfileId = "profile-1";
  const facts = [
    { id: "fact-1", statement: "Premier fait vérifié.", sourceIds: ["source-1"] },
    { id: "fact-2", statement: "Deuxième fait vérifié.", sourceIds: ["source-1"] },
  ];
  const narrative = {
    angle: "Angle", promise: "Promesse", whyNow: "Contexte", viewerValue: "Comprendre", audience: "Audience",
  };
  const authority = {
    version: 1,
    kind: "SCRIPT",
    facts,
    snapshot: {
      version: 1, workspaceId, facts, authorizedSources: ["source-1"],
      story: { ...narrative, id: storyId, channelProfileId, version: 2, factsVersion: 3,
        editorialOpportunityRef: null, differentiationStatement: null },
      channelProfile: { id: channelProfileId, language: "fr-FR", version: 1 },
    },
    payload: { ...narrative, targetDurationMinutes: 8, editorialRules: { tone: "Pédagogique" },
      approvedFacts: facts.map(({ id, statement }) => ({ id, statement })) },
    language: "fr-FR",
    promptVersionId: "prompt-1",
    promptKey: "script.youtube-long.fr",
    targetDurationMinutes: 8,
    storyVersion: 2,
    factsVersion: 3,
    systemInstruction: "Enquête sourcée.",
    developerInstruction: null,
    maxTokens: 8000,
    estimatedTokens: 90,
    outputSchema: { $id: "mediapilot://prompts/script/output/v1" },
    modelPolicy: {},
    documentaryDuration: {
      templateVersionId: "81cc2485-d47a-4124-99fb-46d3b88a5036",
      templateContentHash: "a".repeat(64),
      targetMs: 600_000,
    },
  } satisfies Omit<PreparedScriptPromptContextV1, "userInstruction" | "inputHash">;
  const context = { ...authority, ...computeStoryPromptInputIdentityV1(authority) };
  const evaluator = new MaterializeProductionEditorialGoldenEvaluation(
    { async execute() { return context; } },
    { async record({ measurement }) {
      const expected = measurement.dimensions.find(({ key }) => key === "EXPECTED_OUTCOME");
      assert.equal(expected?.score, 10);
      return {} as EditorialGoldenEvaluationEvidence;
    } },
  );
  await evaluator.materialize({
    workspaceId, storyId,
    authorities: {
      story: { workspaceId, id: storyId, status: "APPROVED", riskLevel: "LOW" },
      template: { templateVersionId: authority.documentaryDuration.templateVersionId },
    },
    scriptVersion: {
      id: "81cc2485-d47a-4124-99fb-46d3b88a5037",
      storyId, status: "APPROVED", approvedBy: "owner", approvedAt: new Date("2026-01-01T00:00:00.000Z"),
      storyVersion: context.storyVersion, factsVersion: context.factsVersion, promptVersionId: context.promptVersionId,
      structuredOutput: {
        titleCandidate: "Documentaire",
        hook: "Ouverture",
        sections: [{ heading: "Partie factuelle", narration: "Narration sourcée.",
          factIds: ["fact-1"], visualIntent: "Schéma explicatif." }],
        conclusion: "Conclusion",
        warnings: [],
        metadata: { wordCount: 900, estimatedDurationSeconds: 600 },
      },
    },
  } as unknown as MaterializeEditorialGoldenEvaluationInput);
});
