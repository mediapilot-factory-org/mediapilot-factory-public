export const STRATEGY_VERSION_REFERENCE_SCHEMA =
  "strategy-version-reference.v1" as const;
export const TEMPLATE_VERSION_REFERENCE_SCHEMA =
  "template-version-reference.v1" as const;

export const AUTHORITY_VERSION_REFERENCE_INVALID =
  "AUTHORITY_VERSION_REFERENCE_INVALID" as const;

export class AuthorityVersionReferenceContractError extends Error {
  public readonly code = AUTHORITY_VERSION_REFERENCE_INVALID;

  public constructor(message: string) {
    super(message);
    this.name = "AuthorityVersionReferenceContractError";
  }
}

export interface StrategyVersionReferenceV1 {
  readonly schemaVersion: typeof STRATEGY_VERSION_REFERENCE_SCHEMA;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly strategyVersionId: string;
  readonly versionNumber: number;
  readonly contentHash: string;
}

export interface TemplateVersionReferenceV1 {
  readonly schemaVersion: typeof TEMPLATE_VERSION_REFERENCE_SCHEMA;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly templateVersionId: string;
  readonly versionNumber: number;
  readonly contentHash: string;
}

type ReferenceSchema =
  | typeof STRATEGY_VERSION_REFERENCE_SCHEMA
  | typeof TEMPLATE_VERSION_REFERENCE_SCHEMA;
type ReferenceIdField = "strategyVersionId" | "templateVersionId";
type JsonRecord = Record<string, unknown>;

const canonicalUuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

function invalid(message: string): never {
  throw new AuthorityVersionReferenceContractError(message);
}

function object(value: unknown, field: string): JsonRecord {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    return invalid(`${field} must be a plain object.`);
  }
  return value as JsonRecord;
}

function exactKeys(
  value: JsonRecord,
  expected: readonly string[],
  field: string,
): void {
  const keys = Reflect.ownKeys(value);
  if (
    keys.some((key) => typeof key !== "string") ||
    keys.length !== expected.length ||
    keys.some((key) => typeof key !== "string" || !expected.includes(key))
  ) {
    return invalid(`${field} properties are invalid.`);
  }
  for (const key of keys as string[]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      descriptor.enumerable !== true ||
      !("value" in descriptor)
    ) {
      return invalid(`${field} must contain enumerable data properties only.`);
    }
  }
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !canonicalUuidPattern.test(value)) {
    return invalid(`${field} must be a canonical lowercase UUID.`);
  }
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    return invalid(`${field} must be a positive safe integer.`);
  }
  return value as number;
}

function sha256(value: unknown, field: string): string {
  if (typeof value !== "string" || !sha256Pattern.test(value)) {
    return invalid(`${field} must be a lowercase SHA-256.`);
  }
  return value;
}

function parseReference(
  value: unknown,
  schemaVersion: ReferenceSchema,
  idField: ReferenceIdField,
): Readonly<Record<string, string | number>> {
  const field = schemaVersion === STRATEGY_VERSION_REFERENCE_SCHEMA
    ? "StrategyVersion reference"
    : "TemplateVersion reference";
  const input = object(value, field);
  exactKeys(
    input,
    [
      "schemaVersion",
      "workspaceId",
      "channelProfileId",
      idField,
      "versionNumber",
      "contentHash",
    ],
    field,
  );
  if (input.schemaVersion !== schemaVersion) {
    return invalid(`${field} schemaVersion is invalid.`);
  }
  return Object.freeze({
    schemaVersion,
    workspaceId: uuid(input.workspaceId, `${field} workspaceId`),
    channelProfileId: uuid(
      input.channelProfileId,
      `${field} channelProfileId`,
    ),
    [idField]: uuid(input[idField], `${field} ${idField}`),
    versionNumber: positiveInteger(input.versionNumber, `${field} versionNumber`),
    contentHash: sha256(input.contentHash, `${field} contentHash`),
  });
}

export function parseStrategyVersionReferenceV1(
  value: unknown,
): StrategyVersionReferenceV1 {
  return parseReference(
    value,
    STRATEGY_VERSION_REFERENCE_SCHEMA,
    "strategyVersionId",
  ) as unknown as StrategyVersionReferenceV1;
}

export function parseTemplateVersionReferenceV1(
  value: unknown,
): TemplateVersionReferenceV1 {
  return parseReference(
    value,
    TEMPLATE_VERSION_REFERENCE_SCHEMA,
    "templateVersionId",
  ) as unknown as TemplateVersionReferenceV1;
}
