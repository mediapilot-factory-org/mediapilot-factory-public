import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

import {
  auditScriptOutput,
} from "../src/index.js";

function output(
  factIds: readonly string[],
  narration = "Le service a repris le 15 mars 2026.",
): ScriptOutputV1 {
  return {
    titleCandidate: "Titre de test",
    hook: "Comprendre un événement confirmé.",
    sections: [
      {
        heading: "Les faits",
        narration,
        factIds,
        visualIntent: "Afficher une chronologie.",
      },
    ],
    conclusion: "Les faits essentiels sont établis.",
    metadata: {
      wordCount: 900,
      estimatedDurationSeconds: 420,
    },
    warnings: [],
  };
}

test("accepts a fully traceable authorized fact", () => {
  const result = auditScriptOutput({
    output: output(["GC-001-F01"]),
    allowedFactIds: ["GC-001-F01"],
    rejectedFactIds: [],
  });

  assert.deepEqual(result.hardFailures, []);
  assert.equal(result.traceabilityRatio, 1);
});

test("rejects an unauthorized or rejected fact", () => {
  const result = auditScriptOutput({
    output: output(["GC-005-F01"]),
    allowedFactIds: ["GC-001-F01"],
    rejectedFactIds: ["GC-005-F01"],
  });

  assert.deepEqual(
    result.hardFailures,
    ["UNAUTHORIZED_FACT"],
  );
  assert.deepEqual(
    result.rejectedFactIds,
    ["GC-005-F01"],
  );
});

test("rejects an untraceable measurable assertion", () => {
  const result = auditScriptOutput({
    output: output([], "Le prix annoncé est de 399 euros."),
    allowedFactIds: ["GC-003-F01"],
    rejectedFactIds: [],
  });

  assert.deepEqual(
    result.hardFailures,
    ["UNTRACEABLE_FACT"],
  );
  assert.deepEqual(
    result.untraceableSectionIndexes,
    [0],
  );
});

test("allows a fact-free editorial transition", () => {
  const result = auditScriptOutput({
    output: output(
      [],
      "Passons maintenant aux conséquences pratiques.",
    ),
    allowedFactIds: ["GC-001-F01"],
    rejectedFactIds: [],
  });

  assert.deepEqual(result.hardFailures, []);
});