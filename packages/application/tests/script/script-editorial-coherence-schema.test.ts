import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { PromptJsonObject } from "@mediapilot/domain";

import {
  LLMProviderError,
  createScriptOutputSchemaV1,
} from "../../src/index.js";

function isObject(value: unknown): value is PromptJsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function loadObject(path: string): Promise<PromptJsonObject> {
  const value: unknown = JSON.parse(
    await readFile(new URL(path, import.meta.url), "utf8"),
  );
  if (!isObject(value)) throw new Error("Fixture must be an object");
  return value;
}

const outputSchema = await loadObject(
  "../../../db/prompts/v1/schemas/script-output.v1.json",
);
const modelPolicy = await loadObject(
  "../../../db/prompts/v1/policies/glm-5.2-structured.v1.json",
);

function words(prefix: string, count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `${prefix}${index + 1}`,
  ).join(" ");
}

function schema() {
  return createScriptOutputSchemaV1({
    outputSchema,
    modelPolicy,
    allowedFactIds: ["fact-1", "fact-2"],
  });
}

function assertValidationCode(
  operation: () => unknown,
  code: string,
): void {
  assert.throws(operation, (error: unknown) => {
    assert.ok(error instanceof LLMProviderError);
    assert.equal(error.classification, "VALIDATION");
    assert.equal(error.code, "LLM_OUTPUT_VALIDATION_FAILED");
    assert.match(JSON.stringify(error.details), new RegExp(code));
    return true;
  });
}

test("Script schema rejects duplicate narrated blocks before persistence", () => {
  const narration = words("bloc", 450);

  assertValidationCode(
    () => schema().parse({
      titleCandidate: "Titre",
      hook: "Ouverture",
      sections: [
        {
          heading: "A",
          narration,
          factIds: ["fact-1"],
          visualIntent: "Visuel A",
        },
        {
          heading: "B",
          narration,
          factIds: ["fact-1"],
          visualIntent: "Visuel B",
        },
      ],
      conclusion: "Conclusion",
      metadata: {
        wordCount: 902,
        estimatedDurationSeconds: 420,
      },
      warnings: [],
    }),
    "SCRIPT_NARRATION_DUPLICATE",
  );
});

test("Script schema rejects a fifth disjoint narrative return to one fact", () => {
  const sections = Array.from({ length: 9 }, (_, index) => ({
    heading: `Partie ${index + 1}`,
    narration: words(`s${index + 1}mot`, 100),
    factIds: [index % 2 === 0 ? "fact-1" : "fact-2"],
    visualIntent: `Visuel ${index + 1}`,
  }));

  assertValidationCode(
    () => schema().parse({
      titleCandidate: "Titre",
      hook: "Ouverture",
      sections,
      conclusion: "Conclusion",
      metadata: {
        wordCount: 902,
        estimatedDurationSeconds: 420,
      },
      warnings: [],
    }),
    "SCRIPT_FACT_FRAGMENTED",
  );
});
