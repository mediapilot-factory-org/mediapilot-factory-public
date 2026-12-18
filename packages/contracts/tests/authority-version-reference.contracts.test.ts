import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTHORITY_VERSION_REFERENCE_INVALID,
  AuthorityVersionReferenceContractError,
  parseStrategyVersionReferenceV1,
  parseTemplateVersionReferenceV1,
  type StrategyVersionReferenceV1,
  type TemplateVersionReferenceV1,
} from "../src/index.js";

const workspaceId = "13000000-0000-4000-8000-000000000001";
const channelProfileId = "13000000-0000-4000-8000-000000000002";
const contentHash = "a".repeat(64);

function strategyReference(): StrategyVersionReferenceV1 {
  return {
    schemaVersion: "strategy-version-reference.v1",
    workspaceId,
    channelProfileId,
    strategyVersionId: "13000000-0000-4000-8000-000000000003",
    versionNumber: 1,
    contentHash,
  };
}

function templateReference(): TemplateVersionReferenceV1 {
  return {
    schemaVersion: "template-version-reference.v1",
    workspaceId,
    channelProfileId,
    templateVersionId: "13000000-0000-4000-8000-000000000004",
    versionNumber: 2,
    contentHash,
  };
}

function assertInvalid(action: () => unknown): void {
  assert.throws(
    action,
    (error: unknown) =>
      error instanceof AuthorityVersionReferenceContractError &&
      error.code === AUTHORITY_VERSION_REFERENCE_INVALID,
  );
}

test("parses exact versioned Strategy and Template authority references", () => {
  const strategy = parseStrategyVersionReferenceV1(
    structuredClone(strategyReference()),
  );
  const template = parseTemplateVersionReferenceV1(
    structuredClone(templateReference()),
  );

  assert.deepEqual(strategy, strategyReference());
  assert.deepEqual(template, templateReference());
  assert.ok(Object.isFrozen(strategy));
  assert.ok(Object.isFrozen(template));
  assert.deepEqual(Object.keys(strategy), [
    "schemaVersion",
    "workspaceId",
    "channelProfileId",
    "strategyVersionId",
    "versionNumber",
    "contentHash",
  ]);
});

test("rejects missing, additional, infrastructure, and secret-bearing properties", () => {
  const { contentHash: _contentHash, ...missing } = strategyReference();
  const candidates = [
    missing,
    { ...strategyReference(), latest: true },
    { ...strategyReference(), queueName: "editorial" },
    { ...strategyReference(), llmProvider: "provider" },
    { ...strategyReference(), apiKey: "secret" },
    { ...strategyReference(), metadata: {} },
  ];

  for (const candidate of candidates) {
    assertInvalid(() => parseStrategyVersionReferenceV1(candidate));
  }
});

test("rejects cross-kind substitution and malformed scalar fields", () => {
  const candidates = [
    templateReference(),
    { ...strategyReference(), schemaVersion: "strategy-version-reference.v2" },
    { ...strategyReference(), workspaceId: "workspace-latest" },
    {
      ...strategyReference(),
      channelProfileId: "13000000-0000-4000-8000-00000000000A",
    },
    { ...strategyReference(), strategyVersionId: "13000000-0000-0000-0000-000000000003" },
    { ...strategyReference(), versionNumber: 0 },
    { ...strategyReference(), versionNumber: 1.5 },
    { ...strategyReference(), contentHash: "A".repeat(64) },
    { ...strategyReference(), contentHash: "a".repeat(63) },
  ];

  for (const candidate of candidates) {
    assertInvalid(() => parseStrategyVersionReferenceV1(candidate));
  }
  assertInvalid(() => parseTemplateVersionReferenceV1(strategyReference()));
});

test("rejects arrays, custom prototypes, symbols, accessors, and non-enumerable data", () => {
  const customPrototype = Object.assign(
    Object.create({ inherited: true }) as Record<string, unknown>,
    strategyReference(),
  );
  const withSymbol = { ...strategyReference() } as Record<PropertyKey, unknown>;
  withSymbol[Symbol("secret")] = "hidden";
  const withAccessor = { ...strategyReference() } as Record<string, unknown>;
  Object.defineProperty(withAccessor, "contentHash", {
    enumerable: true,
    get: () => contentHash,
  });
  const nonEnumerable = { ...strategyReference() } as Record<string, unknown>;
  Object.defineProperty(nonEnumerable, "contentHash", {
    value: contentHash,
    enumerable: false,
  });

  for (const candidate of [
    null,
    [],
    customPrototype,
    withSymbol,
    withAccessor,
    nonEnumerable,
  ]) {
    assertInvalid(() => parseStrategyVersionReferenceV1(candidate));
  }
});

test("accepts null-prototype decoded records without coercion", () => {
  const candidate = Object.assign(
    Object.create(null) as Record<string, unknown>,
    strategyReference(),
  );
  assert.deepEqual(
    parseStrategyVersionReferenceV1(candidate),
    strategyReference(),
  );
});
