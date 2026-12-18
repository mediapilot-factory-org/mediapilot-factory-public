import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const editorialSourceReadinessExecutionsV1 = Object.freeze([
  "GENERATE",
  "BLOCK",
] as const);

export type EditorialSourceReadinessExecutionV1 =
  (typeof editorialSourceReadinessExecutionsV1)[number];

export interface EditorialSourceReadinessV1 {
  readonly schemaVersion: "editorial-source-readiness.v1";
  readonly subject: Readonly<{ storyId: string }>;
  readonly authority: Readonly<{
    evaluatorId: "mediapilot.golden-evaluator";
    evaluatorVersion: 1;
    preflightSchemaVersion: 1;
  }>;
  readonly execution: EditorialSourceReadinessExecutionV1;
  readonly reasonCode: string | null;
  readonly verifiedFactIds: readonly string[];
  readonly sourceReadinessHash: string;
}

export interface CreateEditorialSourceReadinessV1Input {
  readonly schemaVersion: "editorial-source-readiness.v1";
  readonly subject: Readonly<{ storyId: string }>;
  readonly authority: Readonly<{
    evaluatorId: "mediapilot.golden-evaluator";
    evaluatorVersion: 1;
    preflightSchemaVersion: 1;
  }>;
  readonly execution: EditorialSourceReadinessExecutionV1;
  readonly reasonCode: string | null;
  readonly verifiedFactIds: readonly string[];
}

type JsonRecord = Record<string, unknown>;
type SourceReadinessPayload = Omit<EditorialSourceReadinessV1, "sourceReadinessHash">;

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;
const MAX_IDENTIFIER_LENGTH = 128;

function invalidSourceReadiness(message: string): never {
  throw new DomainError("EDITORIAL_SOURCE_READINESS_INVALID", message);
}

function compareCanonicalText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort(compareCanonicalText)
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(",")}}`;
}

function hash(payload: SourceReadinessPayload): string {
  return createHash("sha256").update(canonical(payload), "utf8").digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function plainRecord(value: unknown, field: string): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return invalidSourceReadiness(`${field} must be a plain object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalidSourceReadiness(`${field} must be a plain object.`);
  }
  return value as JsonRecord;
}

function exactKeys(value: JsonRecord, expected: readonly string[], field: string): void {
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    return invalidSourceReadiness(`${field} properties are invalid.`);
  }
  const actual = (keys as string[]).sort(compareCanonicalText);
  const wanted = [...expected].sort(compareCanonicalText);
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    return invalidSourceReadiness(`${field} properties are invalid.`);
  }
  for (const key of actual) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      return invalidSourceReadiness(`${field} must contain enumerable data properties only.`);
    }
  }
}

function denseArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return invalidSourceReadiness(`${field} must be a dense array.`);
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    return invalidSourceReadiness(`${field} must be a dense array.`);
  }
  const ownNames = keys as string[];
  if (
    ownNames.length !== value.length + 1 ||
    !ownNames.includes("length") ||
    Array.from({ length: value.length }, (_, index) => String(index)).some(
      (key) => !ownNames.includes(key),
    )
  ) {
    return invalidSourceReadiness(`${field} must be a dense array.`);
  }
  return value;
}

function identifier(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    !identifierPattern.test(value)
  ) {
    return invalidSourceReadiness(`${field} must be a bounded canonical identifier.`);
  }
  return value;
}

function normalizePayload(value: unknown): SourceReadinessPayload {
  const input = plainRecord(value, "EditorialSourceReadiness");
  exactKeys(
    input,
    ["schemaVersion", "subject", "authority", "execution", "reasonCode", "verifiedFactIds"],
    "EditorialSourceReadiness",
  );
  if (input.schemaVersion !== "editorial-source-readiness.v1") {
    return invalidSourceReadiness("EditorialSourceReadiness schemaVersion is invalid.");
  }
  const subject = plainRecord(input.subject, "EditorialSourceReadiness subject");
  exactKeys(subject, ["storyId"], "EditorialSourceReadiness subject");
  const authority = plainRecord(input.authority, "EditorialSourceReadiness authority");
  exactKeys(
    authority,
    ["evaluatorId", "evaluatorVersion", "preflightSchemaVersion"],
    "EditorialSourceReadiness authority",
  );
  if (
    authority.evaluatorId !== "mediapilot.golden-evaluator" ||
    authority.evaluatorVersion !== 1 ||
    authority.preflightSchemaVersion !== 1
  ) {
    return invalidSourceReadiness("EditorialSourceReadiness authority is not Golden preflight v1.");
  }
  const execution = input.execution;
  if (execution !== "GENERATE" && execution !== "BLOCK") {
    return invalidSourceReadiness("EditorialSourceReadiness execution is invalid.");
  }
  if (execution === "GENERATE" && input.reasonCode !== null) {
    return invalidSourceReadiness("EditorialSourceReadiness GENERATE must not declare a reasonCode.");
  }
  if (execution === "BLOCK" && typeof input.reasonCode !== "string") {
    return invalidSourceReadiness("EditorialSourceReadiness BLOCK must declare a reasonCode.");
  }
  const reasonCode = input.reasonCode === null
    ? null
    : identifier(input.reasonCode, "EditorialSourceReadiness reasonCode");
  const verifiedFactIds = denseArray(
    input.verifiedFactIds,
    "EditorialSourceReadiness verifiedFactIds",
  ).map((factId, index) =>
    identifier(factId, `EditorialSourceReadiness verifiedFactIds[${index}]`)
  );
  if (
    new Set(verifiedFactIds).size !== verifiedFactIds.length ||
    verifiedFactIds.some((factId, index) =>
      index > 0 && compareCanonicalText(verifiedFactIds[index - 1]!, factId) >= 0
    )
  ) {
    return invalidSourceReadiness("EditorialSourceReadiness verifiedFactIds must be unique and canonically ordered.");
  }
  return deepFreeze({
    schemaVersion: "editorial-source-readiness.v1",
    subject: deepFreeze({
      storyId: identifier(subject.storyId, "EditorialSourceReadiness subject storyId"),
    }),
    authority: deepFreeze({
      evaluatorId: "mediapilot.golden-evaluator",
      evaluatorVersion: 1,
      preflightSchemaVersion: 1,
    }),
    execution,
    reasonCode,
    verifiedFactIds: deepFreeze(verifiedFactIds),
  });
}

export function createEditorialSourceReadinessV1(
  value: CreateEditorialSourceReadinessV1Input,
): EditorialSourceReadinessV1 {
  const payload = normalizePayload(value);
  return deepFreeze({ ...payload, sourceReadinessHash: hash(payload) });
}

export function rehydrateEditorialSourceReadinessV1(
  value: unknown,
): EditorialSourceReadinessV1 {
  const input = plainRecord(value, "EditorialSourceReadiness");
  exactKeys(
    input,
    [
      "schemaVersion",
      "subject",
      "authority",
      "execution",
      "reasonCode",
      "verifiedFactIds",
      "sourceReadinessHash",
    ],
    "EditorialSourceReadiness",
  );
  if (typeof input.sourceReadinessHash !== "string" || !sha256Pattern.test(input.sourceReadinessHash)) {
    return invalidSourceReadiness("EditorialSourceReadiness sourceReadinessHash must be a lowercase SHA-256.");
  }
  const payload = normalizePayload({
    schemaVersion: input.schemaVersion,
    subject: input.subject,
    authority: input.authority,
    execution: input.execution,
    reasonCode: input.reasonCode,
    verifiedFactIds: input.verifiedFactIds,
  });
  const sourceReadinessHash = hash(payload);
  if (sourceReadinessHash !== input.sourceReadinessHash) {
    return invalidSourceReadiness("EditorialSourceReadiness sourceReadinessHash does not match its canonical payload.");
  }
  return deepFreeze({ ...payload, sourceReadinessHash });
}
