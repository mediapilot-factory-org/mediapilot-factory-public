import type {
  GoldenStoryFixtureV1,
} from "./golden-story-fixtures.js";

export type GoldenFactIdentitySpaceV1 =
  | "LOGICAL"
  | "RUNTIME";

export type GoldenFactIdentityMappingErrorCodeV1 =
  | "GOLDEN_FACT_IDENTITY_MAPPING_INVALID"
  | "GOLDEN_FACT_IDENTITY_MAPPING_INCOMPLETE";

export interface GoldenFactIdentityMappingV1 {
  readonly logicalId: string;
  readonly runtimeId: string;
}

export interface GoldenFactIdentityScopeV1 {
  readonly caseId: string;
  readonly identitySpace:
    GoldenFactIdentitySpaceV1;
  readonly allowedFactIds: readonly string[];
  readonly rejectedFactIds: readonly string[];
  readonly logicalToRuntimeFactIds:
    readonly GoldenFactIdentityMappingV1[];
}

export type ResolveGoldenFactIdentityScopeInputV1 =
  | Readonly<{
      fixture: GoldenStoryFixtureV1;
      identitySpace: "LOGICAL";
    }>
  | Readonly<{
      fixture: GoldenStoryFixtureV1;
      identitySpace: "RUNTIME";
      logicalToRuntimeFactIds:
        readonly GoldenFactIdentityMappingV1[];
    }>;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const maximumErrorIdentifiers = 5;

function canonicalIdentifier(
  value: string,
  name: string,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim()
  ) {
    throw new GoldenFactIdentityMappingError(
      "GOLDEN_FACT_IDENTITY_MAPPING_INVALID",
      `${name} must be a canonical non-blank identifier.`,
    );
  }

  return value;
}

function boundedIdentifiers(
  values: readonly string[],
): string {
  const unique = [...new Set(values)]
    .sort()
    .slice(0, maximumErrorIdentifiers);
  const suffix =
    new Set(values).size > maximumErrorIdentifiers
      ? ",..."
      : "";

  return `${unique.join(",")}${suffix}`;
}

export class GoldenFactIdentityMappingError
  extends Error {
  readonly code:
    GoldenFactIdentityMappingErrorCodeV1;

  constructor(
    code: GoldenFactIdentityMappingErrorCodeV1,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "GoldenFactIdentityMappingError";
    this.code = code;
  }
}

function logicalScope(
  fixture: GoldenStoryFixtureV1,
): GoldenFactIdentityScopeV1 {
  const allowedFactIds = fixture.facts
    .filter(
      (fact) =>
        fact.verificationStatus === "VERIFIED",
    )
    .map((fact) => fact.id)
    .sort();
  const rejectedFactIds = fixture.facts
    .filter(
      (fact) =>
        fact.verificationStatus !== "VERIFIED",
    )
    .map((fact) => fact.id)
    .sort();

  return Object.freeze({
    caseId: fixture.caseId,
    identitySpace: "LOGICAL" as const,
    allowedFactIds:
      Object.freeze(allowedFactIds),
    rejectedFactIds:
      Object.freeze(rejectedFactIds),
    logicalToRuntimeFactIds: Object.freeze([]),
  });
}

function runtimeScope(
  fixture: GoldenStoryFixtureV1,
  rawMappings:
    readonly GoldenFactIdentityMappingV1[],
): GoldenFactIdentityScopeV1 {
  const mappings = rawMappings.map(
    (mapping, index) => {
      const logicalId = canonicalIdentifier(
        mapping.logicalId,
        `logicalToRuntimeFactIds[${index}].logicalId`,
      );
      const runtimeId = canonicalIdentifier(
        mapping.runtimeId,
        `logicalToRuntimeFactIds[${index}].runtimeId`,
      );

      if (!uuidPattern.test(runtimeId)) {
        throw new GoldenFactIdentityMappingError(
          "GOLDEN_FACT_IDENTITY_MAPPING_INVALID",
          `Runtime identifier is not a UUID for case ${fixture.caseId}.`,
        );
      }

      return Object.freeze({
        logicalId,
        runtimeId,
      });
    },
  );
  const logicalIds =
    mappings.map((mapping) => mapping.logicalId);
  const runtimeIds =
    mappings.map((mapping) => mapping.runtimeId);

  if (
    new Set(logicalIds).size !==
      logicalIds.length ||
    new Set(runtimeIds).size !==
      runtimeIds.length
  ) {
    throw new GoldenFactIdentityMappingError(
      "GOLDEN_FACT_IDENTITY_MAPPING_INVALID",
      `Mapping identifiers must be one-to-one for case ${fixture.caseId}.`,
    );
  }

  const expectedLogicalIds = fixture.facts
    .filter(
      (fact) =>
        fact.verificationStatus === "VERIFIED",
    )
    .map((fact) => fact.id)
    .sort();
  const expectedSet =
    new Set(expectedLogicalIds);
  const missing = expectedLogicalIds.filter(
    (logicalId) => !logicalIds.includes(logicalId),
  );

  if (missing.length > 0) {
    throw new GoldenFactIdentityMappingError(
      "GOLDEN_FACT_IDENTITY_MAPPING_INCOMPLETE",
      `Missing runtime fact identifiers for case ${fixture.caseId}: ${boundedIdentifiers(missing)}.`,
    );
  }

  const unexpected = logicalIds.filter(
    (logicalId) => !expectedSet.has(logicalId),
  );

  if (unexpected.length > 0) {
    throw new GoldenFactIdentityMappingError(
      "GOLDEN_FACT_IDENTITY_MAPPING_INVALID",
      `Unexpected logical fact identifiers for case ${fixture.caseId}: ${boundedIdentifiers(unexpected)}.`,
    );
  }

  const sortedMappings = [...mappings].sort(
    (left, right) =>
      left.logicalId < right.logicalId
        ? -1
        : left.logicalId > right.logicalId
          ? 1
          : 0,
  );

  return Object.freeze({
    caseId: fixture.caseId,
    identitySpace: "RUNTIME" as const,
    allowedFactIds: Object.freeze(
      sortedMappings.map(
        (mapping) => mapping.runtimeId,
      ),
    ),
    rejectedFactIds: Object.freeze([]),
    logicalToRuntimeFactIds:
      Object.freeze(sortedMappings),
  });
}

export function resolveGoldenFactIdentityScopeV1(
  input: ResolveGoldenFactIdentityScopeInputV1,
): GoldenFactIdentityScopeV1 {
  if (input.identitySpace === "LOGICAL") {
    return logicalScope(input.fixture);
  }

  return runtimeScope(
    input.fixture,
    input.logicalToRuntimeFactIds,
  );
}
