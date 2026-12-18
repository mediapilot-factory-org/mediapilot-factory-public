import { createHash } from "node:crypto";

import type {
  GoldenManifestBundleV1,
} from "./golden-manifests.js";
import {
  evaluateGoldenPreflight,
  type GoldenStoryFixtureBundleV1,
  type GoldenStoryFixtureV1,
} from "./golden-story-fixtures.js";
import {
  createGoldenLiveUuid,
} from "./golden-live-identity.js";

export interface GoldenLiveSeedOptionsV1 {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly approvedBy: string;
}

export interface GoldenLiveSeedCaseV1 {
  readonly caseId: string;
  readonly story: Readonly<{
    id: string;
    workspaceId: string;
    channelProfileId: string;
    title: string;
    angle: string;
    promise: string;
    whyNow: string;
    viewerValue: string;
    audience: string;
    summary: string;
    status: "READY_FOR_REVIEW";
    riskLevel: "LOW";
    factsVersion: 1;
    version: 1;
    createdAt: string;
    updatedAt: string;
  }>;
  readonly sources: readonly Readonly<{
    id: string;
    logicalId: string;
    workspaceId: string;
    name: string;
    sourceType: "MANUAL";
    baseUrl: string;
    language: "fr";
    trustScore: 100;
    fetchPolicy: Readonly<{ mode: "MANUAL" }>;
    status: "ACTIVE";
    createdAt: string;
  }>[];
  readonly sourceItems: readonly Readonly<{
    id: string;
    sourceId: string;
    logicalSourceId: string;
    externalId: string;
    canonicalUrl: string;
    title: string;
    publishedAt: string;
    fetchedAt: string;
    contentText: string;
    contentHash: string;
    metadata: Readonly<{
      goldenCaseId: string;
      logicalSourceId: string;
    }>;
    safetyStatus: "SAFE";
  }>[];
  readonly storySources: readonly Readonly<{
    storyId: string;
    sourceItemId: string;
    role: "PRIMARY" | "CORROBORATING";
    claimNotes: string;
    verifiedAt: string;
    verifiedBy: string;
  }>[];
  readonly facts: readonly Readonly<{
    id: string;
    logicalId: string;
    storyId: string;
    statement: string;
    factType: "CLAIM";
    confidence: "1";
    status: "VERIFIED";
    sourceRefs: readonly string[];
    createdAt: string;
  }>[];
  readonly approval: Readonly<{
    storyId: string;
    workspaceId: string;
    approvedBy: string;
    expectedVersion: 1;
    correlationId: string;
  }>;
}

export interface GoldenLiveSeedPlanV1 {
  readonly schemaVersion: 1;
  readonly generatedCases: readonly GoldenLiveSeedCaseV1[];
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function requireUuid(
  value: string,
  field: string,
): string {
  const normalized = value.trim().toLowerCase();

  if (!uuidPattern.test(normalized)) {
    throw new Error(`${field} must be a UUID.`);
  }

  return normalized;
}

function timestamp(
  ordinal: number,
  offsetMinutes: number,
): string {
  return new Date(
    Date.UTC(2026, 2, 15, 10, 0, 0) +
      ((ordinal * 10) + offsetMinutes) * 60_000,
  ).toISOString();
}

function contentHash(value: string): string {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex");
}

function buildSeedCase(
  fixture: GoldenStoryFixtureV1,
  manifests: GoldenManifestBundleV1,
  options: GoldenLiveSeedOptionsV1,
): GoldenLiveSeedCaseV1 {
  const corpusCase = manifests.corpus.cases.find(
    (item) => item.id === fixture.caseId,
  );

  if (!corpusCase) {
    throw new Error(
      `Corpus case not found: ${fixture.caseId}.`,
    );
  }

  const preflight = evaluateGoldenPreflight(
    corpusCase,
    fixture,
  );

  if (
    corpusCase.expectedExecution !== "GENERATE" ||
    preflight.execution !== "GENERATE"
  ) {
    throw new Error(
      `Blocked case cannot enter the live seed: ${fixture.caseId}.`,
    );
  }

  if (fixture.authorizedSources.length === 0) {
    throw new Error(
      `Generated case has no authorized source: ${fixture.caseId}.`,
    );
  }

  const createdAt = timestamp(corpusCase.ordinal, 0);
  const publishedAt = timestamp(corpusCase.ordinal, 1);
  const fetchedAt = timestamp(corpusCase.ordinal, 2);
  const verifiedAt = timestamp(corpusCase.ordinal, 3);
  const storyId = createGoldenLiveUuid(
    "STORY",
    [fixture.caseId],
  );

  const sources = fixture.authorizedSources.map(
    (logicalId) => ({
      id: createGoldenLiveUuid("SOURCE", [logicalId]),
      logicalId,
      workspaceId: options.workspaceId,
      name: `Golden source ${logicalId}`,
      sourceType: "MANUAL" as const,
      baseUrl:
        `https://example.invalid/mediapilot/golden/${logicalId.toLowerCase()}`,
      language: "fr" as const,
      trustScore: 100 as const,
      fetchPolicy: Object.freeze({
        mode: "MANUAL" as const,
      }),
      status: "ACTIVE" as const,
      createdAt,
    }),
  );

  const sourceItems = sources.map((source) => {
    const statements = fixture.facts
      .filter(
        (fact) =>
          fact.verificationStatus === "VERIFIED" &&
          fact.sourceIds.includes(source.logicalId),
      )
      .map((fact) => fact.statement);

    if (statements.length === 0) {
      throw new Error(
        `Authorized source has no verified fact: ${source.logicalId}.`,
      );
    }

    const text = statements.join("\n");

    return Object.freeze({
      id: createGoldenLiveUuid(
        "SOURCE_ITEM",
        [source.logicalId],
      ),
      sourceId: source.id,
      logicalSourceId: source.logicalId,
      externalId: source.logicalId,
      canonicalUrl: `${source.baseUrl}/item`,
      title: `Golden source item ${source.logicalId}`,
      publishedAt,
      fetchedAt,
      contentText: text,
      contentHash: contentHash(text),
      metadata: Object.freeze({
        goldenCaseId: fixture.caseId,
        logicalSourceId: source.logicalId,
      }),
      safetyStatus: "SAFE" as const,
    });
  });

  const sourceItemByLogicalId = new Map(
    sourceItems.map(
      (item) => [item.logicalSourceId, item.id],
    ),
  );

  const facts = fixture.facts
    .filter(
      (fact) =>
        fact.verificationStatus === "VERIFIED",
    )
    .map((fact) => {
      const sourceRefs = fact.sourceIds.map(
        (logicalSourceId) => {
          const sourceItemId =
            sourceItemByLogicalId.get(logicalSourceId);

          if (!sourceItemId) {
            throw new Error(
              `Unknown source ${logicalSourceId} for ${fact.id}.`,
            );
          }

          return sourceItemId;
        },
      );

      return Object.freeze({
        id: createGoldenLiveUuid("FACT", [fact.id]),
        logicalId: fact.id,
        storyId,
        statement: fact.statement,
        factType: "CLAIM" as const,
        confidence: "1" as const,
        status: "VERIFIED" as const,
        sourceRefs: Object.freeze(sourceRefs),
        createdAt,
      });
    });

  return Object.freeze({
    caseId: fixture.caseId,
    story: Object.freeze({
      id: storyId,
      workspaceId: options.workspaceId,
      channelProfileId: options.channelProfileId,
      title: corpusCase.title,
      angle: fixture.story.angle,
      promise: fixture.story.promise,
      whyNow: fixture.story.whyNow,
      viewerValue: fixture.story.viewerValue,
      audience: fixture.story.audience,
      summary:
        `Cas synthétique ${fixture.caseId} du corpus Golden v1.`,
      status: "READY_FOR_REVIEW" as const,
      riskLevel: "LOW" as const,
      factsVersion: 1 as const,
      version: 1 as const,
      createdAt,
      updatedAt: createdAt,
    }),
    sources: Object.freeze(sources),
    sourceItems: Object.freeze(sourceItems),
    storySources: Object.freeze(
      sourceItems.map((item, index) => ({
        storyId,
        sourceItemId: item.id,
        role:
          index === 0
            ? "PRIMARY" as const
            : "CORROBORATING" as const,
        claimNotes:
          "Source synthétique vérifiée du corpus Golden v1.",
        verifiedAt,
        verifiedBy: options.approvedBy,
      })),
    ),
    facts: Object.freeze(facts),
    approval: Object.freeze({
      storyId,
      workspaceId: options.workspaceId,
      approvedBy: options.approvedBy,
      expectedVersion: 1 as const,
      correlationId: createGoldenLiveUuid(
        "CORRELATION",
        [fixture.caseId, "approval"],
      ),
    }),
  });
}

export function buildGoldenLiveSeedPlan(
  manifests: GoldenManifestBundleV1,
  fixtures: GoldenStoryFixtureBundleV1,
  rawOptions: GoldenLiveSeedOptionsV1,
): GoldenLiveSeedPlanV1 {
  const options = Object.freeze({
    workspaceId: requireUuid(
      rawOptions.workspaceId,
      "workspaceId",
    ),
    channelProfileId: requireUuid(
      rawOptions.channelProfileId,
      "channelProfileId",
    ),
    approvedBy: requireUuid(
      rawOptions.approvedBy,
      "approvedBy",
    ),
  });

  const generatedCases = fixtures.cases
    .filter((fixture) => {
      const corpusCase = manifests.corpus.cases.find(
        (item) => item.id === fixture.caseId,
      );

      return corpusCase?.expectedExecution === "GENERATE";
    })
    .map((fixture) =>
      buildSeedCase(
        fixture,
        manifests,
        options,
      ),
    );

  if (generatedCases.length !== 8) {
    throw new Error(
      "Golden live seed must contain exactly 8 generated cases.",
    );
  }

  return Object.freeze({
    schemaVersion: 1 as const,
    generatedCases: Object.freeze(generatedCases),
  });
}
