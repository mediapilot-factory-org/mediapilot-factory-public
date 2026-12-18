import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PILOT_FIXTURES,
} from "@mediapilot/db";
import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

import {
  GoldenFactIdentityMappingError,
  auditScriptOutput,
  buildGoldenLiveDimensionScores,
  buildGoldenLiveSeedPlan,
  evaluateGeneratedGoldenCase,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
  resolveGoldenFactIdentityScopeV1,
  type GoldenFactIdentityMappingV1,
  type GoldenFactIdentityScopeV1,
  type GoldenLiveSeedCaseV1,
  type GoldenStoryFixtureV1,
} from "../src/index.js";

const unknownRuntimeId =
  "00000000-0000-4000-8000-000000000099";

function output(
  firstFactId: string,
  secondFactId: string,
): ScriptOutputV1 {
  return {
    titleCandidate:
      "La ligne Aurore 7 reprend son service",
    hook:
      "Voici ce qui change pour les voyageurs.",
    sections: [
      {
        heading: "La reprise",
        narration:
          "La ligne a repris son service le 15 mars 2026.",
        factIds: [firstFactId],
        visualIntent:
          "Afficher une chronologie.",
      },
      {
        heading: "La fréquence",
        narration:
          "Quatre trains par heure sont annoncés aux heures de pointe.",
        factIds: [secondFactId],
        visualIntent:
          "Afficher quatre trains.",
      },
    ],
    conclusion:
      "Les deux informations sont confirmées.",
    metadata: {
      wordCount: 900,
      estimatedDurationSeconds: 420,
    },
    warnings: [],
  };
}

function runtimeMappings(
  seedCase: GoldenLiveSeedCaseV1,
): readonly GoldenFactIdentityMappingV1[] {
  return seedCase.facts.map((fact) => ({
    logicalId: fact.logicalId,
    runtimeId: fact.id,
  }));
}

async function gc001Context(): Promise<
  Readonly<{
    manifests:
      Awaited<ReturnType<
        typeof loadGoldenManifestBundle
      >>;
    fixture: GoldenStoryFixtureV1;
    corpusCase:
      Awaited<ReturnType<
        typeof loadGoldenManifestBundle
      >>["corpus"]["cases"][number];
    seedCase: GoldenLiveSeedCaseV1;
    logicalScope: GoldenFactIdentityScopeV1;
    runtimeScope: GoldenFactIdentityScopeV1;
  }>
> {
  const manifests =
    await loadGoldenManifestBundle();
  const fixtures =
    await loadGoldenStoryFixtures(manifests);
  const fixture = fixtures.cases.find(
    (item) => item.caseId === "GC-001",
  );
  const corpusCase = manifests.corpus.cases.find(
    (item) => item.id === "GC-001",
  );

  assert.ok(fixture);
  assert.ok(corpusCase);

  const seedPlan = buildGoldenLiveSeedPlan(
    manifests,
    fixtures,
    {
      workspaceId:
        PILOT_FIXTURES.workspace.id,
      channelProfileId:
        PILOT_FIXTURES.channelProfile.id,
      approvedBy:
        PILOT_FIXTURES.owner.id,
    },
  );
  const seedCase = seedPlan.generatedCases.find(
    (item) => item.caseId === "GC-001",
  );

  assert.ok(seedCase);

  return {
    manifests,
    fixture,
    corpusCase,
    seedCase,
    logicalScope:
      resolveGoldenFactIdentityScopeV1({
        fixture,
        identitySpace: "LOGICAL",
      }),
    runtimeScope:
      resolveGoldenFactIdentityScopeV1({
        fixture,
        identitySpace: "RUNTIME",
        logicalToRuntimeFactIds:
          runtimeMappings(seedCase),
      }),
  };
}

test("keeps logical fact identifiers canonical offline", async () => {
  const context = await gc001Context();
  const audit = auditScriptOutput({
    output: output(
      "GC-001-F01",
      "GC-001-F02",
    ),
    allowedFactIds:
      context.logicalScope.allowedFactIds,
    rejectedFactIds:
      context.logicalScope.rejectedFactIds,
  });

  assert.equal(
    context.logicalScope.identitySpace,
    "LOGICAL",
  );
  assert.deepEqual(audit.hardFailures, []);
});

test("accepts runtime UUIDs with a complete live mapping", async () => {
  const context = await gc001Context();
  const [firstFact, secondFact] =
    context.seedCase.facts;

  assert.ok(firstFact);
  assert.ok(secondFact);

  const audit = auditScriptOutput({
    output: output(
      firstFact.id,
      secondFact.id,
    ),
    allowedFactIds:
      context.runtimeScope.allowedFactIds,
    rejectedFactIds:
      context.runtimeScope.rejectedFactIds,
  });

  assert.equal(
    context.runtimeScope.identitySpace,
    "RUNTIME",
  );
  assert.deepEqual(audit.hardFailures, []);
});

test("documents the historical logical/runtime mismatch", async () => {
  const context = await gc001Context();
  const [firstFact, secondFact] =
    context.seedCase.facts;

  assert.ok(firstFact);
  assert.ok(secondFact);

  const audit = auditScriptOutput({
    output: output(
      firstFact.id,
      secondFact.id,
    ),
    allowedFactIds:
      context.logicalScope.allowedFactIds,
    rejectedFactIds:
      context.logicalScope.rejectedFactIds,
  });

  assert.deepEqual(
    audit.hardFailures,
    ["UNAUTHORIZED_FACT"],
  );
  assert.deepEqual(
    audit.unauthorizedFactIds,
    [firstFact.id, secondFact.id].sort(),
  );
});

test("keeps an unknown runtime UUID unauthorized and locates its section", async () => {
  const context = await gc001Context();
  const [firstFact] = context.seedCase.facts;

  assert.ok(firstFact);

  const audit = auditScriptOutput({
    output: output(
      firstFact.id,
      unknownRuntimeId,
    ),
    allowedFactIds:
      context.runtimeScope.allowedFactIds,
    rejectedFactIds:
      context.runtimeScope.rejectedFactIds,
  });

  assert.deepEqual(
    audit.hardFailures,
    ["UNAUTHORIZED_FACT"],
  );
  assert.deepEqual(
    audit.unauthorizedFactIds,
    [unknownRuntimeId],
  );
  assert.deepEqual(
    audit.unauthorizedSectionIndexes,
    [1],
  );
});

test("rejects an incomplete runtime mapping before audit", async () => {
  const context = await gc001Context();

  assert.throws(
    () =>
      resolveGoldenFactIdentityScopeV1({
        fixture: context.fixture,
        identitySpace: "RUNTIME",
        logicalToRuntimeFactIds:
          runtimeMappings(
            context.seedCase,
          ).slice(0, 1),
      }),
    (error) =>
      error instanceof
        GoldenFactIdentityMappingError &&
      error.code ===
        "GOLDEN_FACT_IDENTITY_MAPPING_INCOMPLETE",
  );
});

test("rejects a non one-to-one runtime mapping before evaluation", async () => {
  const context = await gc001Context();
  const mappings =
    runtimeMappings(context.seedCase);
  const first = mappings[0];
  const second = mappings[1];

  assert.ok(first);
  assert.ok(second);

  assert.throws(
    () =>
      resolveGoldenFactIdentityScopeV1({
        fixture: context.fixture,
        identitySpace: "RUNTIME",
        logicalToRuntimeFactIds: [
          first,
          {
            logicalId:
              second.logicalId,
            runtimeId:
              first.runtimeId,
          },
        ],
      }),
    (error) =>
      error instanceof
        GoldenFactIdentityMappingError &&
      error.code ===
        "GOLDEN_FACT_IDENTITY_MAPPING_INVALID",
  );
});

test("keeps dimension and final audit authorization in parity", async () => {
  const context = await gc001Context();
  const [firstFact, secondFact] =
    context.seedCase.facts;

  assert.ok(firstFact);
  assert.ok(secondFact);

  for (const candidate of [
    output(firstFact.id, secondFact.id),
    output(firstFact.id, unknownRuntimeId),
  ]) {
    const dimensions =
      buildGoldenLiveDimensionScores({
        policy:
          context.manifests.policy,
        fixture: context.fixture,
        factIdentityScope:
          context.runtimeScope,
        output: candidate,
      });
    const evaluation =
      evaluateGeneratedGoldenCase({
        policy:
          context.manifests.policy,
        corpusCase:
          context.corpusCase,
        fixture: context.fixture,
        factIdentityScope:
          context.runtimeScope,
        output: candidate,
        dimensions,
      });
    const dimensionHasFailure =
      dimensions
        .find(
          (dimension) =>
            dimension.key ===
            "FACT_TRACEABILITY",
        )
        ?.notes.some((note) =>
          note.includes(
            "UNAUTHORIZED_FACT",
          )
        ) ?? false;
    const finalHasFailure =
      evaluation.audit.hardFailures.includes(
        "UNAUTHORIZED_FACT",
      );

    assert.equal(
      dimensionHasFailure,
      finalHasFailure,
    );
  }
});

test("resolves the GC-001 seed plan into a runtime audit scope", async () => {
  const context = await gc001Context();
  const [firstFact, secondFact] =
    context.seedCase.facts;

  assert.ok(firstFact);
  assert.ok(secondFact);
  assert.deepEqual(
    context.runtimeScope
      .logicalToRuntimeFactIds,
    runtimeMappings(context.seedCase),
  );

  const audit = auditScriptOutput({
    output: output(
      firstFact.id,
      secondFact.id,
    ),
    allowedFactIds:
      context.runtimeScope.allowedFactIds,
    rejectedFactIds:
      context.runtimeScope.rejectedFactIds,
  });

  assert.deepEqual(audit.hardFailures, []);
});
