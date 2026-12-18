import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  authorityDenseArray,
  authorityExactKeys,
  authorityObject,
  authorityPositiveInteger,
  authoritySha256,
  authorityText,
  authorityUuid,
  deepFreezeAuthority,
  normalizeAuthorityLifecycle,
  type AuthorityVersionStatus,
} from "../authority/version-authority.js";

export const STRATEGY_VERSION_SCHEMA = "strategy-version.v1" as const;

export interface StrategyContentV1 {
  readonly editorialLanguage: string;
  readonly targetAudience: string;
  readonly editorialPromise: string;
  readonly contentPillars: readonly string[];
  readonly editorialStyle: string;
  readonly editorialConstraints: readonly string[];
}

export interface StrategyVersionV1 {
  readonly schemaVersion: typeof STRATEGY_VERSION_SCHEMA;
  readonly strategyVersionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly versionNumber: number;
  readonly status: AuthorityVersionStatus;
  readonly content: Readonly<StrategyContentV1>;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly publishedAt: string | null;
  readonly publishedBy: string | null;
}

export interface CreateStrategyVersionDraftV1Input {
  readonly strategyVersionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly versionNumber: number;
  readonly content: StrategyContentV1;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface PublishStrategyVersionV1Input {
  readonly publishedAt: string;
  readonly publishedBy: string;
}

const languagePattern = /^[a-z]{2,3}(?:-[A-Z]{2})?$/u;
const MAX_PILLARS = 12;
const MAX_CONSTRAINTS = 24;

type CanonicalAuthorityValue =
  | string
  | readonly CanonicalAuthorityValue[]
  | { readonly [key: string]: CanonicalAuthorityValue };

function invalid(message: string): never {
  throw new DomainError("STRATEGY_VERSION_INVALID", message);
}

function normalizeStringList(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
  itemMaximum: number,
): readonly string[] {
  const input = authorityDenseArray(value, field, invalid, maximum);
  if (input.length < minimum || input.length > maximum) {
    return invalid(`${field} must contain between ${minimum} and ${maximum} items.`);
  }
  const normalized = input.map((item, index) =>
    authorityText(item, `${field}[${index}]`, itemMaximum, invalid),
  );
  if (new Set(normalized).size !== normalized.length) {
    return invalid(`${field} must not contain duplicates.`);
  }
  return Object.freeze(normalized);
}

function normalizeContent(value: unknown): Readonly<StrategyContentV1> {
  const input = authorityObject(value, "StrategyVersion content", invalid);
  authorityExactKeys(
    input,
    [
      "editorialLanguage",
      "targetAudience",
      "editorialPromise",
      "contentPillars",
      "editorialStyle",
      "editorialConstraints",
    ],
    "StrategyVersion content",
    invalid,
  );
  const editorialLanguage = authorityText(
    input.editorialLanguage,
    "StrategyVersion content editorialLanguage",
    16,
    invalid,
  );
  if (!languagePattern.test(editorialLanguage)) {
    return invalid(
      "StrategyVersion content editorialLanguage must be a canonical language code.",
    );
  }
  return deepFreezeAuthority({
    editorialLanguage,
    targetAudience: authorityText(
      input.targetAudience,
      "StrategyVersion content targetAudience",
      1_000,
      invalid,
    ),
    editorialPromise: authorityText(
      input.editorialPromise,
      "StrategyVersion content editorialPromise",
      1_000,
      invalid,
    ),
    contentPillars: normalizeStringList(
      input.contentPillars,
      "StrategyVersion content contentPillars",
      1,
      MAX_PILLARS,
      200,
    ),
    editorialStyle: authorityText(
      input.editorialStyle,
      "StrategyVersion content editorialStyle",
      1_000,
      invalid,
    ),
    editorialConstraints: normalizeStringList(
      input.editorialConstraints,
      "StrategyVersion content editorialConstraints",
      0,
      MAX_CONSTRAINTS,
      400,
    ),
  });
}

function canonicalContent(
  content: Readonly<StrategyContentV1>,
): CanonicalAuthorityValue {
  return {
    editorialLanguage: content.editorialLanguage,
    targetAudience: content.targetAudience,
    editorialPromise: content.editorialPromise,
    contentPillars: content.contentPillars,
    editorialStyle: content.editorialStyle,
    editorialConstraints: content.editorialConstraints,
  };
}

function canonicalizeAuthorityValue(value: CanonicalAuthorityValue): string {
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeAuthorityValue).join(",")}]`;
  }
  const record = value as {
    readonly [key: string]: CanonicalAuthorityValue;
  };
  return `{${Object.keys(record)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalizeAuthorityValue(record[key]!)}`,
    )
    .join(",")}}`;
}

function hashAuthorityValue(value: CanonicalAuthorityValue): string {
  return createHash("sha256")
    .update(canonicalizeAuthorityValue(value), "utf8")
    .digest("hex");
}

function normalizeSnapshot(
  value: unknown,
  hashEvidence?: Readonly<{ value: unknown }>,
): StrategyVersionV1 {
  const input = authorityObject(value, "StrategyVersion", invalid);
  authorityExactKeys(
    input,
    [
      "schemaVersion",
      "strategyVersionId",
      "workspaceId",
      "channelProfileId",
      "versionNumber",
      "status",
      "content",
      "createdAt",
      "createdBy",
      "publishedAt",
      "publishedBy",
    ],
    "StrategyVersion",
    invalid,
  );
  if (input.schemaVersion !== STRATEGY_VERSION_SCHEMA) {
    return invalid("StrategyVersion schemaVersion is invalid.");
  }
  const identity = {
    strategyVersionId: authorityUuid(
      input.strategyVersionId,
      "StrategyVersion strategyVersionId",
      invalid,
    ),
    workspaceId: authorityUuid(
      input.workspaceId,
      "StrategyVersion workspaceId",
      invalid,
    ),
    channelProfileId: authorityUuid(
      input.channelProfileId,
      "StrategyVersion channelProfileId",
      invalid,
    ),
    versionNumber: authorityPositiveInteger(
      input.versionNumber,
      "StrategyVersion versionNumber",
      invalid,
    ),
  };
  const content = normalizeContent(input.content);
  const contentHash = hashAuthorityValue(canonicalContent(content));
  if (
    hashEvidence !== undefined &&
    authoritySha256(
      hashEvidence.value,
      "StrategyVersion contentHash",
      invalid,
    ) !== contentHash
  ) {
    return invalid("StrategyVersion contentHash does not match its canonical content.");
  }
  const lifecycle = normalizeAuthorityLifecycle(
    {
      status: input.status,
      createdAt: input.createdAt,
      createdBy: input.createdBy,
      publishedAt: input.publishedAt,
      publishedBy: input.publishedBy,
    },
    "StrategyVersion",
    invalid,
  );
  return deepFreezeAuthority({
    schemaVersion: STRATEGY_VERSION_SCHEMA,
    ...identity,
    ...lifecycle,
    content,
    contentHash,
  });
}

export function createStrategyVersionDraftV1(
  value: CreateStrategyVersionDraftV1Input,
): StrategyVersionV1 {
  const input = authorityObject(value, "StrategyVersion draft input", invalid);
  authorityExactKeys(
    input,
    [
      "strategyVersionId",
      "workspaceId",
      "channelProfileId",
      "versionNumber",
      "content",
      "createdAt",
      "createdBy",
    ],
    "StrategyVersion draft input",
    invalid,
  );
  return normalizeSnapshot({
    schemaVersion: STRATEGY_VERSION_SCHEMA,
    ...input,
    status: "DRAFT",
    publishedAt: null,
    publishedBy: null,
  });
}

export function publishStrategyVersionV1(
  value: unknown,
  publication: PublishStrategyVersionV1Input,
): StrategyVersionV1 {
  const draft = rehydrateStrategyVersionV1(value);
  if (draft.status !== "DRAFT") {
    return invalid("Only a DRAFT StrategyVersion can be published.");
  }
  const evidence = authorityObject(
    publication,
    "StrategyVersion publication",
    invalid,
  );
  authorityExactKeys(
    evidence,
    ["publishedAt", "publishedBy"],
    "StrategyVersion publication",
    invalid,
  );
  return normalizeSnapshot({
    schemaVersion: draft.schemaVersion,
    strategyVersionId: draft.strategyVersionId,
    workspaceId: draft.workspaceId,
    channelProfileId: draft.channelProfileId,
    versionNumber: draft.versionNumber,
    status: "PUBLISHED",
    content: draft.content,
    createdAt: draft.createdAt,
    createdBy: draft.createdBy,
    publishedAt: evidence.publishedAt,
    publishedBy: evidence.publishedBy,
  });
}

export function retireStrategyVersionV1(value: unknown): StrategyVersionV1 {
  const published = requirePublishedStrategyVersionV1(value);
  return normalizeSnapshot({
    schemaVersion: published.schemaVersion,
    strategyVersionId: published.strategyVersionId,
    workspaceId: published.workspaceId,
    channelProfileId: published.channelProfileId,
    versionNumber: published.versionNumber,
    status: "RETIRED",
    content: published.content,
    createdAt: published.createdAt,
    createdBy: published.createdBy,
    publishedAt: published.publishedAt,
    publishedBy: published.publishedBy,
  });
}

export function rehydrateStrategyVersionV1(value: unknown): StrategyVersionV1 {
  const input = authorityObject(value, "StrategyVersion", invalid);
  authorityExactKeys(
    input,
    [
      "schemaVersion",
      "strategyVersionId",
      "workspaceId",
      "channelProfileId",
      "versionNumber",
      "status",
      "content",
      "contentHash",
      "createdAt",
      "createdBy",
      "publishedAt",
      "publishedBy",
    ],
    "StrategyVersion",
    invalid,
  );
  const { contentHash, ...snapshot } = input;
  return normalizeSnapshot(snapshot, { value: contentHash });
}

export function requirePublishedStrategyVersionV1(
  value: unknown,
): StrategyVersionV1 {
  const version = rehydrateStrategyVersionV1(value);
  if (version.status !== "PUBLISHED") {
    throw new DomainError(
      "STRATEGY_VERSION_NOT_PUBLISHED",
      "Only a human-published StrategyVersion can be used in production.",
      {
        strategyVersionId: version.strategyVersionId,
        status: version.status,
      },
    );
  }
  return version;
}
