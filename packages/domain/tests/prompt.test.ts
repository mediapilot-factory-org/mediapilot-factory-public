import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  assertPromptVersionIsPublished,
  createPromptDefinition,
  createPromptVersion,
  promptVersionReference,
  type PromptVersionStatus,
} from "../src/index.js";

const publishedAt = new Date(
  "2026-07-22T10:00:00.000Z",
);

function validVersion(
  status: PromptVersionStatus = "PUBLISHED",
) {
  const hasPublicationMetadata =
    status === "PUBLISHED" || status === "RETIRED";

  return {
    id: "50000000-0000-8000-8000-000000000002",
    promptDefinitionId:
      "50000000-0000-8000-8000-000000000001",
    versionNumber: 1,
    status,
    content: "Return a structured result.",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    modelPolicy: { model: "GLM 5.2" },
    contentHash: "a".repeat(64),
    publishedBy: hasPublicationMetadata
      ? "00000000-0000-4000-8000-000000000702"
      : null,
    publishedAt: hasPublicationMetadata
      ? publishedAt
      : null,
    createdAt: publishedAt,
  };
}

test("a valid prompt definition is normalized", () => {
  const definition = createPromptDefinition({
    id: " 50000000-0000-8000-8000-000000000001 ",
    workspaceId:
      " 00000000-0000-4000-8000-000000000701 ",
    key: " research.youtube-long.fr ",
    purpose: " Prepare editorial research. ",
    status: "ACTIVE",
    createdAt: publishedAt,
  });

  assert.equal(
    definition.key,
    "research.youtube-long.fr",
  );
  assert.equal(
    definition.purpose,
    "Prepare editorial research.",
  );
});

for (const field of ["key", "purpose"] as const) {
  test(`a blank prompt definition ${field} is rejected`, () => {
    assert.throws(
      () =>
        createPromptDefinition({
          id: "50000000-0000-8000-8000-000000000001",
          workspaceId:
            "00000000-0000-4000-8000-000000000701",
          key: "research.youtube-long.fr",
          purpose: "Prepare editorial research.",
          status: "ACTIVE",
          createdAt: publishedAt,
          [field]: " ",
        }),
      (error: unknown) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.code, "PROMPT_INVALID_DEFINITION");
        return true;
      },
    );
  });
}

test("a prompt version number must be positive", () => {
  assert.throws(
    () =>
      createPromptVersion({
        ...validVersion(),
        versionNumber: 0,
      }),
    /positive integer/,
  );
});

test("an unsupported runtime prompt status is rejected", () => {
  const input = validVersion();
  Object.defineProperty(input, "status", {
    value: "UNKNOWN",
    enumerable: true,
  });

  assert.throws(
    () => createPromptVersion(input),
    /status is invalid/,
  );
});

test("publication metadata must match the prompt status", () => {
  assert.throws(
    () =>
      createPromptVersion({
        ...validVersion("PUBLISHED"),
        publishedBy: null,
      }),
    /requires publishedBy and publishedAt/,
  );

  assert.throws(
    () =>
      createPromptVersion({
        ...validVersion("REVIEW"),
        publishedBy:
          "00000000-0000-4000-8000-000000000702",
      }),
    /cannot contain publication metadata/,
  );
});

test("prompt JSON rejects non-finite and class values", () => {
  assert.throws(
    () =>
      createPromptVersion({
        ...validVersion(),
        modelPolicy: { temperature: Number.NaN },
      }),
    /finite numbers/,
  );

  const inputSchema = { raw: null };
  Object.defineProperty(inputSchema, "raw", {
    value: new Date(),
    enumerable: true,
  });

  assert.throws(
    () =>
      createPromptVersion({
        ...validVersion(),
        inputSchema,
      }),
    /plain JSON objects/,
  );

  const sparseItems: string[] = [];
  sparseItems.length = 1;

  assert.throws(
    () =>
      createPromptVersion({
        ...validVersion(),
        modelPolicy: { sparseItems },
      }),
    /sparse array entries/,
  );

  const symbolPropertyPolicy = { model: "GLM 5.2" };
  Object.defineProperty(symbolPropertyPolicy, Symbol("hidden"), {
    value: "not JSON",
    enumerable: true,
  });

  assert.throws(
    () =>
      createPromptVersion({
        ...validVersion(),
        modelPolicy: symbolPropertyPolicy,
      }),
    /enumerable string properties/,
  );
});

for (const status of [
  "DRAFT",
  "REVIEW",
  "RETIRED",
] as const) {
  test(`${status} cannot be selected for production`, () => {
    const version = createPromptVersion(
      validVersion(status),
    );

    assert.throws(
      () => assertPromptVersionIsPublished(version),
      (error: unknown) => {
        assert.ok(error instanceof DomainError);
        assert.equal(
          error.code,
          "PROMPT_VERSION_NOT_PUBLISHED",
        );
        return true;
      },
    );
  });
}

test("the published version id is its stable LLM trace reference", () => {
  const version = createPromptVersion(validVersion());

  assert.equal(promptVersionReference(version), version.id);
});
