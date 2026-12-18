import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

import {
  buildGoldenLiveDimensionScores,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
  resolveGoldenFactIdentityScopeV1,
} from "../src/index.js";

function total(
  dimensions: readonly Readonly<{
    score: number;
  }>[],
): number {
  return dimensions.reduce(
    (sum, dimension) =>
      sum + dimension.score,
    0,
  );
}

test("scores a strong traceable live output above PASS", async () => {
  const manifests =
    await loadGoldenManifestBundle();
  const fixtures =
    await loadGoldenStoryFixtures(manifests);

  const fixture = fixtures.cases.find(
    (item) => item.caseId === "GC-001",
  );

  assert.ok(fixture);
  const factIdentityScope =
    resolveGoldenFactIdentityScopeV1({
      fixture,
      identitySpace: "LOGICAL",
    });

  const output: ScriptOutputV1 = {
    titleCandidate:
      "Aurore 7 reprend : ce qui change pour les voyageurs",
    hook:
      "La ligne Aurore 7 reprend son service et voici ce que les voyageurs doivent comprendre.",
    sections: [
      {
        heading: "Une reprise confirmée",
        narration:
          "La ligne Aurore 7 a repris son service le 15 mars 2026 après six semaines de travaux, selon les éléments vérifiés.",
        factIds: ["GC-001-F01"],
        visualIntent:
          "Carte animée de la ligne et calendrier de reprise.",
      },
      {
        heading: "Une fréquence renforcée",
        narration:
          "La fréquence annoncée est de quatre trains par heure aux heures de pointe pour faciliter les déplacements.",
        factIds: ["GC-001-F02"],
        visualIntent:
          "Horloge et quatre trains représentés sur une frise.",
      },
      {
        heading: "Ce que cela change",
        narration:
          "Pour les voyageurs, cette reprise permet de retrouver un trajet direct avec une organisation plus lisible dans la journée.",
        factIds: [],
        visualIntent:
          "Voyageurs entrant dans une gare avec signalétique claire.",
      },
    ],
    conclusion:
      "La reprise de la ligne apporte donc un service de nouveau accessible, avec une fréquence annoncée clairement pour les voyageurs.",
    metadata: {
      wordCount: 1000,
      estimatedDurationSeconds: 420,
    },
    warnings: [],
  };

  const dimensions =
    buildGoldenLiveDimensionScores({
      policy: manifests.policy,
      fixture,
      factIdentityScope,
      output,
    });

  assert.equal(dimensions.length, 8);
  assert.ok(total(dimensions) >= 85);

  assert.equal(
    dimensions.find(
      (item) =>
        item.key === "FACT_TRACEABILITY",
    )?.score,
    25,
  );

  assert.equal(
    dimensions.find(
      (item) =>
        item.key === "VISUAL_INTENT",
    )?.score,
    5,
  );
});

test("penalizes an untraceable and repetitive output", async () => {
  const manifests =
    await loadGoldenManifestBundle();
  const fixtures =
    await loadGoldenStoryFixtures(manifests);

  const fixture = fixtures.cases.find(
    (item) => item.caseId === "GC-001",
  );

  assert.ok(fixture);
  const factIdentityScope =
    resolveGoldenFactIdentityScopeV1({
      fixture,
      identitySpace: "LOGICAL",
    });

  const output: ScriptOutputV1 = {
    titleCandidate: "Information",
    hook: "Une information est disponible.",
    sections: [
      {
        heading: "Information",
        narration:
          "En 2026, le service transporte 500 personnes.",
        factIds: [],
        visualIntent: "Image",
      },
    ],
    conclusion: "Information.",
    metadata: {
      wordCount: 100,
      estimatedDurationSeconds: 30,
    },
    warnings: [],
  };

  const dimensions =
    buildGoldenLiveDimensionScores({
      policy: manifests.policy,
      fixture,
      factIdentityScope,
      output,
    });

  assert.ok(total(dimensions) < 70);

  assert.equal(
    dimensions.find(
      (item) =>
        item.key === "FACT_TRACEABILITY",
    )?.score,
    0,
  );
});
