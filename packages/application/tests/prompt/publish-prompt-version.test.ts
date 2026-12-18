import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  promptVersionReference,
  type PromptDefinition,
  type PromptVersion,
} from "@mediapilot/domain";

import {
  GetPublishedPromptVersionById,
  GetPublishedPromptVersionByKey,
  PublishPromptVersion,
  canonicalizePromptVersionPayload,
  computePromptContentHash,
  createPromptDefinitionId,
  createPromptVersionId,
  type FindPublishedPromptVersionByIdInput,
  type FindPublishedPromptVersionByKeyInput,
  type PromptVersionRepository,
  type PublishPromptVersionInput,
  type PublishPromptVersionRecord,
  type StoredPromptVersion,
} from "../../src/index.js";

const publicationDate = new Date(
  "2026-07-22T10:00:00.000Z",
);

function validInput(): PublishPromptVersionInput {
  return {
    definitionId:
      "50000000-0000-8000-8000-000000000001",
    versionId:
      "50000000-0000-8000-8000-000000000002",
    workspaceId:
      "00000000-0000-4000-8000-000000000701",
    key: "research.youtube-long.fr",
    purpose: "Prepare verified editorial research.",
    versionNumber: 1,
    sourceStatus: "REVIEW",
    content: "Return only structured research.",
    inputSchema: {
      type: "object",
      properties: {
        facts: { type: "array" },
      },
    },
    outputSchema: { type: "object" },
    modelPolicy: {
      model: "GLM 5.2",
      maxRepairAttempts: 2,
    },
    publishedBy:
      "00000000-0000-4000-8000-000000000702",
    publishedAt: publicationDate,
  };
}

class InMemoryPromptVersionRepository
  implements PromptVersionRepository {
  public record: PublishPromptVersionRecord | null = null;

  public async publish(
    input: PublishPromptVersionRecord,
  ): Promise<StoredPromptVersion> {
    this.record = input;
    return input;
  }

  public async findPublishedById(
    input: FindPublishedPromptVersionByIdInput,
  ): Promise<StoredPromptVersion | null> {
    if (
      this.record?.definition.workspaceId ===
        input.workspaceId &&
      this.record.version.id === input.promptVersionId
    ) {
      return this.record;
    }

    return null;
  }

  public async findPublishedByKeyAndVersion(
    input: FindPublishedPromptVersionByKeyInput,
  ): Promise<StoredPromptVersion | null> {
    if (
      this.record?.definition.workspaceId ===
        input.workspaceId &&
      this.record.definition.key === input.key &&
      this.record.version.versionNumber ===
        input.versionNumber
    ) {
      return this.record;
    }

    return null;
  }
}

test("prompt payload canonicalization sorts object keys recursively", () => {
  const first = validInput();
  const second = {
    ...first,
    inputSchema: {
      properties: {
        facts: { type: "array" },
      },
      type: "object",
    },
    modelPolicy: {
      maxRepairAttempts: 2,
      model: "GLM 5.2",
    },
  };

  assert.equal(
    canonicalizePromptVersionPayload(first),
    canonicalizePromptVersionPayload(second),
  );
  assert.equal(
    computePromptContentHash(first),
    computePromptContentHash(second),
  );
});

test("prompt identifiers are deterministic and isolated by Workspace", () => {
  const input = validInput();
  const definitionId = createPromptDefinitionId(
    input.workspaceId,
    input.key,
  );
  const versionId = createPromptVersionId(
    input.workspaceId,
    input.key,
    1,
  );

  assert.match(
    definitionId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.equal(
    definitionId,
    createPromptDefinitionId(input.workspaceId, input.key),
  );
  assert.equal(
    versionId,
    createPromptVersionId(input.workspaceId, input.key, 1),
  );
  assert.notEqual(definitionId, versionId);
  assert.notEqual(
    definitionId,
    createPromptDefinitionId(
      "00000000-0000-4000-8000-000000000799",
      input.key,
    ),
  );
  assert.notEqual(
    definitionId,
    createPromptDefinitionId(input.workspaceId, "script.youtube-long.fr"),
  );
  assert.equal(
    definitionId,
    createPromptDefinitionId(
      ` ${input.workspaceId} `,
      ` ${input.key} `,
    ),
  );
  assert.notEqual(
    versionId,
    createPromptVersionId(input.workspaceId, input.key, 2),
  );
  assert.match(
    versionId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

test("prompt hashing preserves array order, null and Unicode", () => {
  const input = validInput();
  const first = {
    ...input,
    content: "Résumé éditorial — français.",
    modelPolicy: {
      candidates: ["premier", null, "deuxième"],
    },
  };
  const reordered = {
    ...first,
    modelPolicy: {
      candidates: ["deuxième", null, "premier"],
    },
  };

  assert.equal(
    computePromptContentHash(first),
    computePromptContentHash({ ...first }),
  );
  assert.notEqual(
    computePromptContentHash(first),
    computePromptContentHash(reordered),
  );
});

test("prompt hashing neither mutates payloads nor hashes publication metadata", () => {
  const input = validInput();
  const before = structuredClone(input);
  const originalHash = computePromptContentHash(input);
  const metadataChanged = {
    ...input,
    workspaceId: "00000000-0000-4000-8000-000000000799",
    versionNumber: 99,
    publishedBy: "00000000-0000-4000-8000-000000000798",
    publishedAt: new Date("2030-01-01T00:00:00.000Z"),
  };

  assert.deepEqual(input, before);
  assert.equal(
    computePromptContentHash(metadataChanged),
    originalHash,
  );
});

for (const field of [
  "content",
  "inputSchema",
  "outputSchema",
  "modelPolicy",
] as const) {
  test(`changing ${field} changes the prompt hash`, () => {
    const original = validInput();
    const changed = {
      ...original,
      [field]: field === "content"
        ? "Different prompt content."
        : { changed: field },
    };

    assert.notEqual(
      computePromptContentHash(original),
      computePromptContentHash(changed),
    );
  });
}

test("prompt canonicalization rejects non-JSON values", () => {
  const input = validInput();
  const maliciousPolicy = { value: 1 };
  Object.defineProperty(maliciousPolicy, "value", {
    value: Number.POSITIVE_INFINITY,
    enumerable: true,
  });

  assert.throws(
    () =>
      computePromptContentHash({
        ...input,
        modelPolicy: maliciousPolicy,
      }),
    /finite/,
  );

  const sparseItems: string[] = [];
  sparseItems.length = 1;

  assert.throws(
    () =>
      computePromptContentHash({
        ...input,
        modelPolicy: { sparseItems },
      }),
    /sparse arrays/,
  );

  for (const invalidValue of [
    undefined,
    () => "not JSON",
    Symbol("not-json"),
    1n,
    new Date(),
  ]) {
    const modelPolicy = { model: "GLM 5.2" };
    Object.defineProperty(modelPolicy, "invalid", {
      value: invalidValue,
      enumerable: true,
    });

    assert.throws(
      () =>
        computePromptContentHash({
          ...input,
          modelPolicy,
        }),
      /JSON-compatible|plain JSON objects/,
    );
  }

  const symbolPropertyPolicy = { model: "GLM 5.2" };
  Object.defineProperty(symbolPropertyPolicy, Symbol("hidden"), {
    value: "not representable in JSON",
    enumerable: true,
  });

  assert.throws(
    () =>
      computePromptContentHash({
        ...input,
        modelPolicy: symbolPropertyPolicy,
      }),
    /enumerable string properties/,
  );
});

test("an explicitly reviewed source is published and referenced", async () => {
  const repository = new InMemoryPromptVersionRepository();
  const publisher = new PublishPromptVersion(repository);
  const stored = await publisher.execute(validInput());

  assert.equal(stored.definition.status, "ACTIVE");
  assert.equal(stored.version.status, "PUBLISHED");
  assert.match(stored.version.contentHash, /^[0-9a-f]{64}$/);
  assert.equal(
    promptVersionReference(stored.version),
    validInput().versionId,
  );

  const byId = await new GetPublishedPromptVersionById(
    repository,
  ).execute({
    workspaceId: validInput().workspaceId,
    promptVersionId: validInput().versionId,
  });
  const byKey = await new GetPublishedPromptVersionByKey(
    repository,
  ).execute({
    workspaceId: validInput().workspaceId,
    key: validInput().key,
    versionNumber: 1,
  });

  assert.equal(byId.version.id, byKey.version.id);
});

test("a local draft cannot cross the human publication boundary", async () => {
  const publisher = new PublishPromptVersion(
    new InMemoryPromptVersionRepository(),
  );

  await assert.rejects(
    publisher.execute({
      ...validInput(),
      sourceStatus: "DRAFT",
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_INVALID_VERSION");
      return true;
    },
  );
});

test("published reads always require the Workspace scope", async () => {
  const repository = new InMemoryPromptVersionRepository();
  await new PublishPromptVersion(repository).execute(
    validInput(),
  );

  await assert.rejects(
    new GetPublishedPromptVersionById(repository).execute({
      workspaceId:
        "00000000-0000-4000-8000-000000000799",
      promptVersionId: validInput().versionId,
    }),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "PROMPT_VERSION_NOT_FOUND");
      return true;
    },
  );
});

test("a repository cannot make a review version selectable", async () => {
  const input = validInput();
  const repository: PromptVersionRepository = {
    async publish(record) {
      return record;
    },
    async findPublishedById() {
      const definition: PromptDefinition = {
        id: input.definitionId,
        workspaceId: input.workspaceId,
        key: input.key,
        purpose: input.purpose,
        status: "ACTIVE",
        createdAt: publicationDate,
      };
      const version: PromptVersion = {
        id: input.versionId,
        promptDefinitionId: input.definitionId,
        versionNumber: 1,
        status: "REVIEW",
        content: input.content,
        inputSchema: input.inputSchema,
        outputSchema: input.outputSchema,
        modelPolicy: input.modelPolicy,
        contentHash: "a".repeat(64),
        publishedBy: null,
        publishedAt: null,
        createdAt: publicationDate,
      };
      return { definition, version };
    },
    async findPublishedByKeyAndVersion() {
      return null;
    },
  };

  await assert.rejects(
    new GetPublishedPromptVersionById(repository).execute({
      workspaceId: input.workspaceId,
      promptVersionId: input.versionId,
    }),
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
