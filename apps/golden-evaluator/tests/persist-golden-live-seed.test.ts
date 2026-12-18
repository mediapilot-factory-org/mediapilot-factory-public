import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ApproveStoryInput,
} from "@mediapilot/application";
import {
  createDatabasePool,
  PILOT_FIXTURES,
} from "@mediapilot/db";
import type {
  Story,
} from "@mediapilot/domain";

import {
  buildGoldenLiveSeedPlan,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
  persistGoldenLiveSeedPlan,
} from "../src/index.js";

test("persists and approves the 8 generated cases", async () => {
  const manifests =
    await loadGoldenManifestBundle();
  const fixtures =
    await loadGoldenStoryFixtures(manifests);

  const plan = buildGoldenLiveSeedPlan(
    manifests,
    fixtures,
    {
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId:
        PILOT_FIXTURES.channelProfile.id,
      approvedBy: PILOT_FIXTURES.owner.id,
    },
  );

  const statements: string[] = [];

  const client = {
    async query(sql: string): Promise<{
      rows: readonly unknown[];
    }> {
      statements.push(
        sql.trim().replace(/\s+/gu, " "),
      );

      return { rows: [] };
    },

    release(): void {
      statements.push("RELEASE");
    },
  };

  const pool = {
    async connect() {
      return client;
    },
  } as unknown as ReturnType<
    typeof createDatabasePool
  >;

  const approvedInputs: ApproveStoryInput[] = [];

  const result = await persistGoldenLiveSeedPlan(
    pool,
    plan,
    {
      approveStory: async (input) => {
        approvedInputs.push(input);

        return {
          id: input.storyId,
          workspaceId: input.workspaceId,
          channelProfileId:
            PILOT_FIXTURES.channelProfile.id,
          topicCandidateId: null,
          title: "Golden Story",
          angle: "Golden angle",
          promise: "Golden promise",
          whyNow: "Golden why now",
          viewerValue: "Golden viewer value",
          editorialOpportunityRef: null,
          differentiationStatement: null,
          audience: "Golden audience",
          summary: "Golden summary",
          status: "APPROVED",
          riskLevel: "LOW",
          factsVersion: 1,
          frozenStrategyVersionId:
            "30000000-0000-4000-8000-000000000001",
          frozenTemplateVersionId:
            "30000000-0000-4000-8000-000000000002",
          approvedBy: input.approvedBy,
          approvedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          version: 2,
        } satisfies Story;
      },
    },
  );

  assert.equal(result.cases.length, 8);
  assert.equal(approvedInputs.length, 8);

  assert.equal(
    statements.filter(
      (sql) =>
        sql.startsWith("INSERT INTO sources"),
    ).length,
    16,
  );

  assert.equal(
    statements.filter(
      (sql) =>
        sql.startsWith(
          "INSERT INTO source_items",
        ),
    ).length,
    16,
  );

  assert.equal(
    statements.filter(
      (sql) =>
        sql.startsWith("INSERT INTO stories"),
    ).length,
    8,
  );

  assert.equal(
    statements.filter(
      (sql) =>
        sql.startsWith(
          "INSERT INTO story_sources",
        ),
    ).length,
    16,
  );

  assert.equal(
    statements.filter(
      (sql) =>
        sql.startsWith(
          "INSERT INTO story_facts",
        ),
    ).length,
    16,
  );

  assert.equal(statements[0], "BEGIN");
  assert.equal(
    statements.at(-2),
    "COMMIT",
  );
  assert.equal(
    statements.at(-1),
    "RELEASE",
  );
});

test("rolls back when an insertion fails", async () => {
  const manifests =
    await loadGoldenManifestBundle();
  const fixtures =
    await loadGoldenStoryFixtures(manifests);

  const plan = buildGoldenLiveSeedPlan(
    manifests,
    fixtures,
    {
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId:
        PILOT_FIXTURES.channelProfile.id,
      approvedBy: PILOT_FIXTURES.owner.id,
    },
  );

  const statements: string[] = [];
  let queryCount = 0;

  const client = {
    async query(sql: string): Promise<{
      rows: readonly unknown[];
    }> {
      statements.push(
        sql.trim().replace(/\s+/gu, " "),
      );

      queryCount += 1;

      if (queryCount === 3) {
        throw new Error("Insertion failure");
      }

      return { rows: [] };
    },

    release(): void {
      statements.push("RELEASE");
    },
  };

  const pool = {
    async connect() {
      return client;
    },
  } as unknown as ReturnType<
    typeof createDatabasePool
  >;

  await assert.rejects(
    persistGoldenLiveSeedPlan(
      pool,
      plan,
      {
        approveStory: async () => {
          throw new Error(
            "Approval must not run.",
          );
        },
      },
    ),
    /Insertion failure/u,
  );

  assert.ok(statements.includes("ROLLBACK"));
  assert.equal(
    statements.at(-1),
    "RELEASE",
  );
});
