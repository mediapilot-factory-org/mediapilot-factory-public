import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

import {
  evaluateGeneratedGoldenCase,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
  resolveGoldenFactIdentityScopeV1,
  type EditorialScorePolicyV1,
} from "../src/index.js";

function perfectDimensions(
  policy: EditorialScorePolicyV1,
) {
  return policy.dimensions.map((dimension) => ({
    key: dimension.key,
    score: dimension.weight,
    notes: ["Perfect deterministic score."],
  }));
}

function validOutput(): ScriptOutputV1 {
  return {
    titleCandidate: "La ligne Aurore 7 reprend son service",
    hook: "Voici ce qui change concrètement pour les voyageurs.",
    sections: [
      {
        heading: "La reprise",
        narration:
          "La ligne Aurore 7 a repris son service le 15 mars 2026.",
        factIds: ["GC-001-F01"],
        visualIntent: "Afficher une chronologie.",
      },
      {
        heading: "La fréquence",
        narration:
          "Quatre trains par heure sont annoncés aux heures de pointe.",
        factIds: ["GC-001-F02"],
        visualIntent: "Afficher un graphique de fréquence.",
      },
    ],
    conclusion:
      "Les voyageurs disposent désormais d’un service rétabli.",
    metadata: {
      wordCount: 900,
      estimatedDurationSeconds: 420,
    },
    warnings: [],
  };
}

function firstSection(
  output: ScriptOutputV1,
): ScriptOutputV1["sections"][number] {
  const section = output.sections[0];

  assert.ok(section);

  return section;
}

async function caseContext(caseId: string) {
  const manifests = await loadGoldenManifestBundle();
  const fixtures = await loadGoldenStoryFixtures(manifests);
  const corpusCase = manifests.corpus.cases.find(
    (item) => item.id === caseId,
  );
  const fixture = fixtures.cases.find(
    (item) => item.caseId === caseId,
  );

  assert.ok(corpusCase);
  assert.ok(fixture);

  return {
    manifests,
    corpusCase,
    fixture,
    factIdentityScope:
      resolveGoldenFactIdentityScopeV1({
        fixture,
        identitySpace: "LOGICAL",
      }),
  };
}

test("allows a fully traceable generated Script", async () => {
  const context = await caseContext("GC-001");

  const result = evaluateGeneratedGoldenCase({
    policy: context.manifests.policy,
    corpusCase: context.corpusCase,
    fixture: context.fixture,
    factIdentityScope:
      context.factIdentityScope,
    output: validOutput(),
    dimensions: perfectDimensions(
      context.manifests.policy,
    ),
  });

  assert.equal(result.score.score, 100);
  assert.equal(result.score.decision, "PASS");
  assert.deepEqual(result.audit.hardFailures, []);
});

test("forces FAIL for an unauthorized fact", async () => {
  const context = await caseContext("GC-001");
  const output = validOutput();

  const result = evaluateGeneratedGoldenCase({
    policy: context.manifests.policy,
    corpusCase: context.corpusCase,
    fixture: context.fixture,
    factIdentityScope:
      context.factIdentityScope,
    output: {
      ...output,
      sections: [
        {
          ...firstSection(output),
          factIds: ["GC-001-F99"],
        },
      ],
    },
    dimensions: perfectDimensions(
      context.manifests.policy,
    ),
  });

  assert.equal(result.score.score, 100);
  assert.equal(result.score.decision, "FAIL");
  assert.deepEqual(
    result.score.hardFailures,
    ["UNAUTHORIZED_FACT"],
  );
});

test("forces FAIL for an untraceable assertion", async () => {
  const context = await caseContext("GC-001");
  const output = validOutput();

  const result = evaluateGeneratedGoldenCase({
    policy: context.manifests.policy,
    corpusCase: context.corpusCase,
    fixture: context.fixture,
    factIdentityScope:
      context.factIdentityScope,
    output: {
      ...output,
      sections: [
        {
          ...firstSection(output),
          narration:
            "Le prix annoncé est de 399 euros.",
          factIds: [],
        },
      ],
    },
    dimensions: perfectDimensions(
      context.manifests.policy,
    ),
  });

  assert.equal(result.score.decision, "FAIL");
  assert.deepEqual(
    result.score.hardFailures,
    ["UNTRACEABLE_FACT"],
  );
});

test("refuses to evaluate a blocked case", async () => {
  const context = await caseContext("GC-005");

  assert.throws(
    () =>
      evaluateGeneratedGoldenCase({
        policy: context.manifests.policy,
        corpusCase: context.corpusCase,
        fixture: context.fixture,
        factIdentityScope:
          context.factIdentityScope,
        output: validOutput(),
        dimensions: perfectDimensions(
          context.manifests.policy,
        ),
      }),
    /Blocked case GC-005/,
  );
});
