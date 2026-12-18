export const authorityVersionStatuses = Object.freeze([
  "DRAFT",
  "PUBLISHED",
  "RETIRED",
] as const);

export type AuthorityVersionStatus =
  (typeof authorityVersionStatuses)[number];

interface AuthorityLifecycleV1 {
  readonly status: AuthorityVersionStatus;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly publishedAt: string | null;
  readonly publishedBy: string | null;
}

type AuthorityInvalid = (message: string) => never;

type JsonRecord = Record<string, unknown>;

const canonicalUuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;
const controlCharacterPattern = /[\u0000-\u001f\u007f]/u;

function compareText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function authorityObject(
  value: unknown,
  field: string,
  invalid: AuthorityInvalid,
): JsonRecord {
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

export function authorityExactKeys(
  value: JsonRecord,
  expected: readonly string[],
  field: string,
  invalid: AuthorityInvalid,
): void {
  const keys = Reflect.ownKeys(value);
  const wanted = [...expected].sort(compareText);
  if (keys.some((key) => typeof key !== "string")) {
    return invalid(`${field} properties are invalid.`);
  }
  const actual = (keys as string[]).sort(compareText);
  if (
    actual.length !== wanted.length ||
    actual.some((key, index) => key !== wanted[index])
  ) {
    return invalid(`${field} properties are invalid.`);
  }
  for (const key of actual) {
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

export function authorityDenseArray(
  value: unknown,
  field: string,
  invalid: AuthorityInvalid,
  maximumLength?: number,
): readonly unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    (maximumLength !== undefined && value.length > maximumLength)
  ) {
    return invalid(`${field} must be an array.`);
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    return invalid(`${field} must be a dense canonical array.`);
  }
  const names = keys as string[];
  if (names.length !== value.length + 1 || !names.includes("length")) {
    return invalid(`${field} must be a dense canonical array.`);
  }
  for (const key of names) {
    if (key === "length") {
      continue;
    }
    const index = Number(key);
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= value.length ||
      String(index) !== key
    ) {
      return invalid(`${field} must be a dense canonical array.`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      descriptor.enumerable !== true ||
      !("value" in descriptor)
    ) {
      return invalid(`${field} must contain enumerable data items only.`);
    }
  }
  return value;
}

export function authorityUuid(
  value: unknown,
  field: string,
  invalid: AuthorityInvalid,
): string {
  if (typeof value !== "string" || !canonicalUuidPattern.test(value)) {
    return invalid(`${field} must be a canonical lowercase UUID.`);
  }
  return value;
}

export function authorityText(
  value: unknown,
  field: string,
  maximum: number,
  invalid: AuthorityInvalid,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value ||
    value.normalize("NFC") !== value ||
    controlCharacterPattern.test(value)
  ) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

export function authorityPositiveInteger(
  value: unknown,
  field: string,
  invalid: AuthorityInvalid,
): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    return invalid(`${field} must be a positive safe integer.`);
  }
  return value as number;
}

function authorityInstant(
  value: unknown,
  field: string,
  invalid: AuthorityInvalid,
): string {
  if (typeof value !== "string") {
    return invalid(`${field} must be canonical UTC ISO 8601.`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    return invalid(`${field} must be canonical UTC ISO 8601.`);
  }
  return value;
}

export function authoritySha256(
  value: unknown,
  field: string,
  invalid: AuthorityInvalid,
): string {
  if (typeof value !== "string" || !sha256Pattern.test(value)) {
    return invalid(`${field} must be a lowercase SHA-256.`);
  }
  return value;
}

export function normalizeAuthorityLifecycle(
  value: unknown,
  field: string,
  invalid: AuthorityInvalid,
): Readonly<AuthorityLifecycleV1> {
  const input = authorityObject(value, field, invalid);
  authorityExactKeys(
    input,
    ["status", "createdAt", "createdBy", "publishedAt", "publishedBy"],
    field,
    invalid,
  );
  if (!authorityVersionStatuses.includes(input.status as AuthorityVersionStatus)) {
    return invalid(`${field} status is invalid.`);
  }
  const status = input.status as AuthorityVersionStatus;
  const createdAt = authorityInstant(input.createdAt, `${field} createdAt`, invalid);
  const createdBy = authorityText(input.createdBy, `${field} createdBy`, 128, invalid);
  const publishedAt = input.publishedAt === null
    ? null
    : authorityInstant(input.publishedAt, `${field} publishedAt`, invalid);
  const publishedBy = input.publishedBy === null
    ? null
    : authorityText(input.publishedBy, `${field} publishedBy`, 128, invalid);
  if ((publishedAt === null) !== (publishedBy === null)) {
    return invalid(`${field} publication evidence must be complete.`);
  }
  if (status === "DRAFT" && publishedAt !== null) {
    return invalid(`${field} DRAFT cannot contain publication evidence.`);
  }
  if (status !== "DRAFT" && publishedAt === null) {
    return invalid(`${field} PUBLISHED or RETIRED requires publication evidence.`);
  }
  if (
    publishedAt !== null &&
    Date.parse(publishedAt) < Date.parse(createdAt)
  ) {
    return invalid(`${field} publishedAt cannot precede createdAt.`);
  }
  return Object.freeze({ status, createdAt, createdBy, publishedAt, publishedBy });
}

export function deepFreezeAuthority<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreezeAuthority(child);
    }
    Object.freeze(value);
  }
  return value;
}
