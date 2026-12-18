import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  createScriptVersion,
  type CreateScriptVersionInput,
} from "../src/index.js";

function input(): CreateScriptVersionInput {
  const id = "10000000-0000-4000-8000-000000000001";
  return {
    id,
    storyId: "10000000-0000-4000-8000-000000000002",
    versionNumber: 1,
    formatKey: "youtube-long",
    promptVersionId: "10000000-0000-4000-8000-000000000003",
    providerRunId: null,
    language: "fr-FR",
    storyVersion: 2,
    factsVersion: 3,
    outputSchemaId: "mediapilot://prompts/script/output/v1",
    inputHash: "a".repeat(64),
    outputHash: "b".repeat(64),
    structuredOutput: {
      titleCandidate: "Titre",
      hook: "Accroche",
      sections: [{ heading: "Section", narration: "Fait", factIds: ["fact-1"], visualIntent: "Visuel" }],
      conclusion: "Conclusion",
      metadata: { wordCount: 3, estimatedDurationSeconds: 360 },
      warnings: [],
    },
    titleCandidate: "Titre",
    scriptText: "Accroche\n\nFait\n\nConclusion",
    wordCount: 3,
    estimatedDurationMs: 360_000,
    factMap: {
      version: 1,
      units: [
        { position: 1, factIds: [] },
        { position: 2, factIds: ["fact-1"] },
        { position: 3, factIds: [] },
      ],
    },
    status: "REVIEW",
    approvedBy: null,
    approvedAt: null,
    createdAt: new Date("2026-07-22T00:00:00.000Z"),
    units: [
      { id: "unit-1", scriptVersionId: id, position: 1, unitType: "HOOK", text: "Accroche", visualIntent: "Opening", factIds: [], estimatedDurationMs: 120_000 },
      { id: "unit-2", scriptVersionId: id, position: 2, unitType: "FACT", text: "Fait", visualIntent: "Visuel", factIds: ["fact-1"], estimatedDurationMs: 120_000 },
      { id: "unit-3", scriptVersionId: id, position: 3, unitType: "OUTRO", text: "Conclusion", visualIntent: "Closing", factIds: [], estimatedDurationMs: 120_000 },
    ],
  };
}

test("a REVIEW ScriptVersion is immutable and internally consistent", () => {
  const version = createScriptVersion(input());
  assert.equal(version.status, "REVIEW");
  assert.equal(version.providerRunId, null);
  assert.ok(Object.isFrozen(version));
  assert.ok(Object.isFrozen(version.units));
  assert.ok(Object.isFrozen(version.units[0]));
  assert.ok(Object.isFrozen(version.factMap));
  assert.ok(Object.isFrozen(version.factMap.units));
  assert.ok(Object.isFrozen(version.structuredOutput));
  assert.ok(Object.isFrozen(version.structuredOutput.sections));
  assert.ok(Object.isFrozen(version.structuredOutput.sections[0]));
  assert.ok(Object.isFrozen(version.structuredOutput.sections[0]?.factIds));
  assert.ok(Object.isFrozen(version.structuredOutput.metadata));
  assert.ok(Object.isFrozen(version.structuredOutput.warnings));
});

test("unit durations must sum exactly to the version duration", () => {
  assert.throws(
    () => createScriptVersion({ ...input(), estimatedDurationMs: 359_999 }),
    (error: unknown) => error instanceof DomainError && error.code === "SCRIPT_VERSION_INVALID",
  );
});

test("structured output and dates are copied defensively", () => {
  const factIds = ["fact-1"];
  const warnings: string[] = [];
  const sections = [{
    heading: "Section",
    narration: "Fait",
    factIds,
    visualIntent: "Visuel",
  }];
  const metadata = {
    wordCount: 3,
    estimatedDurationSeconds: 360,
  };
  const structuredOutput = {
    titleCandidate: "Titre",
    hook: "Accroche",
    sections,
    conclusion: "Conclusion",
    metadata,
    warnings,
  };
  const createdAt = new Date("2026-07-22T00:00:00.000Z");
  const version = createScriptVersion({
    ...input(),
    structuredOutput,
    createdAt,
  });

  structuredOutput.titleCandidate = "Titre muté";
  sections[0]!.narration = "Narration mutée";
  factIds.push("fact-2");
  warnings.push("Warning muté");
  metadata.wordCount = 999;
  createdAt.setUTCFullYear(2030);

  assert.equal(version.structuredOutput.titleCandidate, "Titre");
  assert.equal(version.structuredOutput.sections[0]?.narration, "Fait");
  assert.deepEqual(version.structuredOutput.sections[0]?.factIds, ["fact-1"]);
  assert.deepEqual(version.structuredOutput.warnings, []);
  assert.equal(version.structuredOutput.metadata.wordCount, 3);
  assert.equal(
    version.createdAt.toISOString(),
    "2026-07-22T00:00:00.000Z",
  );
});

test("structured output rejects accessors without executing them", () => {
  let getterCalls = 0;
  const structuredOutput = { ...input().structuredOutput };
  Object.defineProperty(structuredOutput, "providerData", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return "unsafe";
    },
  });

  assert.throws(
    () => createScriptVersion({ ...input(), structuredOutput }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "SCRIPT_VERSION_INVALID",
  );
  assert.equal(getterCalls, 0);
});

test("structured output rejects sparse arrays and non-finite numbers", () => {
  const base = input();
  const sparseSections = new Array<
    (typeof base.structuredOutput.sections)[number]
  >(1);

  assert.throws(
    () => createScriptVersion({
      ...base,
      structuredOutput: {
        ...base.structuredOutput,
        sections: sparseSections,
      },
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "SCRIPT_VERSION_INVALID",
  );
  assert.throws(
    () => createScriptVersion({
      ...base,
      structuredOutput: {
        ...base.structuredOutput,
        metadata: {
          ...base.structuredOutput.metadata,
          wordCount: Number.POSITIVE_INFINITY,
        },
      },
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "SCRIPT_VERSION_INVALID",
  );
});
