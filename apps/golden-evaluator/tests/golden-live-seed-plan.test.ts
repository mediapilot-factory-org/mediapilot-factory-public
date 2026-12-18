import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PILOT_FIXTURES,
} from "@mediapilot/db";

import {
  buildGoldenLiveSeedPlan,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
} from "../src/index.js";

test("builds the deterministic PostgreSQL seed plan", async () => {
  const manifests =
    await loadGoldenManifestBundle();
  const fixtures =
    await loadGoldenStoryFixtures(manifests);

  const options = {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId:
      PILOT_FIXTURES.channelProfile.id,
    approvedBy: PILOT_FIXTURES.owner.id,
  };

  const firstPlan = buildGoldenLiveSeedPlan(
    manifests,
    fixtures,
    options,
  );
  const secondPlan = buildGoldenLiveSeedPlan(
    manifests,
    fixtures,
    options,
  );

  assert.deepEqual(firstPlan, secondPlan);
  assert.equal(firstPlan.generatedCases.length, 8);

  assert.deepEqual(
    firstPlan.generatedCases.map(
      (item) => item.caseId,
    ),
    [
      "GC-001",
      "GC-002",
      "GC-003",
      "GC-004",
      "GC-006",
      "GC-007",
      "GC-008",
      "GC-009",
    ],
  );

  const firstCase = firstPlan.generatedCases[0];
  assert.ok(firstCase);

  assert.equal(
    firstCase.story.status,
    "READY_FOR_REVIEW",
  );
  assert.equal(firstCase.sources.length, 2);
  assert.equal(firstCase.sourceItems.length, 2);
  assert.equal(firstCase.storySources.length, 2);
  assert.equal(firstCase.facts.length, 2);
  assert.equal(
    firstCase.storySources[0]?.role,
    "PRIMARY",
  );
  assert.equal(
    firstCase.storySources[1]?.role,
    "CORROBORATING",
  );

  const sourceItemIds = new Set(
    firstCase.sourceItems.map((item) => item.id),
  );

  for (const fact of firstCase.facts) {
    assert.equal(fact.status, "VERIFIED");
    assert.ok(fact.sourceRefs.length > 0);

    for (const sourceRef of fact.sourceRefs) {
      assert.ok(sourceItemIds.has(sourceRef));
    }
  }

  const allIds = firstPlan.generatedCases.flatMap(
    (item) => [
      item.story.id,
      item.approval.correlationId,
      ...item.sources.map((source) => source.id),
      ...item.sourceItems.map(
        (sourceItem) => sourceItem.id,
      ),
      ...item.facts.map((fact) => fact.id),
    ],
  );

  assert.equal(
    new Set(allIds).size,
    allIds.length,
  );
});
