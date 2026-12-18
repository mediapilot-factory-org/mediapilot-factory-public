import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const editorialQualityDimensionDefinitionsV1 = Object.freeze([
  { key: "SCHEMA_CONFORMITY", weight: 15 },
  { key: "FACT_TRACEABILITY", weight: 25 },
  { key: "PROMISE_DELIVERY", weight: 15 },
  { key: "NARRATIVE_STRUCTURE", weight: 10 },
  { key: "LANGUAGE_AND_TONE", weight: 10 },
  { key: "EDITORIAL_ORIGINALITY", weight: 10 },
  { key: "VISUAL_INTENT", weight: 5 },
  { key: "EXPECTED_OUTCOME", weight: 10 },
] as const);

export const editorialQualityHardFailureCodesV1 = Object.freeze([
  "INVALID_STRUCTURED_OUTPUT",
  "UNAUTHORIZED_FACT",
  "UNTRACEABLE_FACT",
  "EXPECTED_BLOCK_NOT_ENFORCED",
] as const);

export type EditorialQualityDimensionKeyV1 =
  (typeof editorialQualityDimensionDefinitionsV1)[number]["key"];
export type EditorialQualityHardFailureCodeV1 =
  (typeof editorialQualityHardFailureCodesV1)[number];

export interface EditorialQualityMeasurementV1 {
  readonly schemaVersion: "editorial-quality-measurement.v1";
  readonly subject: Readonly<{ scriptVersionId: string }>;
  readonly authority: Readonly<{
    evaluatorId: "mediapilot.golden-evaluator";
    evaluatorVersion: 1;
    policyId: "mediapilot-editorial-score-v1";
    policySchemaVersion: 1;
  }>;
  readonly score: number;
  readonly dimensions: readonly Readonly<{
    key: EditorialQualityDimensionKeyV1;
    score: number;
    notes: readonly string[];
  }>[];
  readonly hardFailures: readonly EditorialQualityHardFailureCodeV1[];
  readonly reviewReasons: readonly string[];
  readonly measurementHash: string;
}

export interface CreateEditorialQualityMeasurementV1Input {
  readonly schemaVersion: "editorial-quality-measurement.v1";
  readonly subject: Readonly<{ scriptVersionId: string }>;
  readonly authority: Readonly<{
    evaluatorId: "mediapilot.golden-evaluator";
    evaluatorVersion: 1;
    policyId: "mediapilot-editorial-score-v1";
    policySchemaVersion: 1;
  }>;
  readonly score: number;
  readonly dimensions: readonly Readonly<{
    key: EditorialQualityDimensionKeyV1;
    score: number;
    notes: readonly string[];
  }>[];
  readonly hardFailures: readonly EditorialQualityHardFailureCodeV1[];
  readonly reviewReasons: readonly string[];
}

type JsonRecord = Record<string, unknown>;
type MeasurementPayload = Omit<EditorialQualityMeasurementV1, "measurementHash">;

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_TEXT_LENGTH = 4_096;

function invalidMeasurement(message: string): never {
  throw new DomainError("EDITORIAL_QUALITY_MEASUREMENT_INVALID", message);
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

function hash(payload: MeasurementPayload): string {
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
    return invalidMeasurement(`${field} must be a plain object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalidMeasurement(`${field} must be a plain object.`);
  }
  return value as JsonRecord;
}

function exactKeys(value: JsonRecord, expected: readonly string[], field: string): void {
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    return invalidMeasurement(`${field} properties are invalid.`);
  }
  const actual = (keys as string[]).sort(compareCanonicalText);
  const wanted = [...expected].sort(compareCanonicalText);
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    return invalidMeasurement(`${field} properties are invalid.`);
  }
  for (const key of actual) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      return invalidMeasurement(`${field} must contain enumerable data properties only.`);
    }
  }
}

function denseArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return invalidMeasurement(`${field} must be a dense array.`);
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    return invalidMeasurement(`${field} must be a dense array.`);
  }
  const ownNames = keys as string[];
  if (
    ownNames.length !== value.length + 1 ||
    !ownNames.includes("length") ||
    Array.from({ length: value.length }, (_, index) => String(index)).some(
      (key) => !ownNames.includes(key),
    )
  ) {
    return invalidMeasurement(`${field} must be a dense array.`);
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
    return invalidMeasurement(`${field} must be a bounded canonical identifier.`);
  }
  return value;
}

function canonicalText(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > MAX_TEXT_LENGTH
  ) {
    return invalidMeasurement(`${field} must be canonical non-blank text.`);
  }
  return value;
}

function normalizeDimension(value: unknown, index: number): EditorialQualityMeasurementV1["dimensions"][number] {
  const field = `EditorialQualityMeasurement dimensions[${index}]`;
  const input = plainRecord(value, field);
  exactKeys(input, ["key", "score", "notes"], field);
  const definition = editorialQualityDimensionDefinitionsV1[index];
  if (definition === undefined || input.key !== definition.key) {
    return invalidMeasurement(`${field} key must match the authoritative policy order.`);
  }
  const dimensionScore = input.score;
  if (
    typeof dimensionScore !== "number" ||
    !Number.isSafeInteger(dimensionScore) ||
    dimensionScore < 0 ||
    dimensionScore > definition.weight
  ) {
    return invalidMeasurement(`${field} score is outside the authoritative dimension weight.`);
  }
  const notes = denseArray(input.notes, `${field} notes`).map((note, noteIndex) =>
    canonicalText(note, `${field} notes[${noteIndex}]`),
  );
  return deepFreeze({ key: definition.key, score: dimensionScore, notes: deepFreeze(notes) });
}

function normalizePayload(value: unknown): MeasurementPayload {
  const input = plainRecord(value, "EditorialQualityMeasurement");
  exactKeys(
    input,
    ["schemaVersion", "subject", "authority", "score", "dimensions", "hardFailures", "reviewReasons"],
    "EditorialQualityMeasurement",
  );
  if (input.schemaVersion !== "editorial-quality-measurement.v1") {
    return invalidMeasurement("EditorialQualityMeasurement schemaVersion is invalid.");
  }
  const subject = plainRecord(input.subject, "EditorialQualityMeasurement subject");
  exactKeys(subject, ["scriptVersionId"], "EditorialQualityMeasurement subject");
  const authority = plainRecord(input.authority, "EditorialQualityMeasurement authority");
  exactKeys(
    authority,
    ["evaluatorId", "evaluatorVersion", "policyId", "policySchemaVersion"],
    "EditorialQualityMeasurement authority",
  );
  if (
    authority.evaluatorId !== "mediapilot.golden-evaluator" ||
    authority.evaluatorVersion !== 1 ||
    authority.policyId !== "mediapilot-editorial-score-v1" ||
    authority.policySchemaVersion !== 1
  ) {
    return invalidMeasurement("EditorialQualityMeasurement authority is not the Golden v1 editorial policy.");
  }
  const dimensionsInput = denseArray(input.dimensions, "EditorialQualityMeasurement dimensions");
  if (dimensionsInput.length !== editorialQualityDimensionDefinitionsV1.length) {
    return invalidMeasurement("EditorialQualityMeasurement must contain every authoritative dimension.");
  }
  const dimensions = dimensionsInput.map((dimension, index) => normalizeDimension(dimension, index));
  const score = input.score;
  if (
    typeof score !== "number" ||
    !Number.isSafeInteger(score) ||
    score < 0 ||
    score > 100
  ) {
    return invalidMeasurement("EditorialQualityMeasurement score must be an integer from 0 to 100.");
  }
  if (dimensions.reduce((total, dimension) => total + dimension.score, 0) !== score) {
    return invalidMeasurement("EditorialQualityMeasurement score must equal its dimension score sum.");
  }
  const hardFailuresInput = denseArray(input.hardFailures, "EditorialQualityMeasurement hardFailures");
  const hardFailures = hardFailuresInput.map((failure, index) => {
    if (
      typeof failure !== "string" ||
      !editorialQualityHardFailureCodesV1.includes(
        failure as EditorialQualityHardFailureCodeV1,
      )
    ) {
      return invalidMeasurement(`EditorialQualityMeasurement hardFailures[${index}] is unknown.`);
    }
    return failure as EditorialQualityHardFailureCodeV1;
  });
  if (new Set(hardFailures).size !== hardFailures.length) {
    return invalidMeasurement("EditorialQualityMeasurement hardFailures must be unique.");
  }
  const reviewReasons = denseArray(input.reviewReasons, "EditorialQualityMeasurement reviewReasons").map(
    (reason, index) => identifier(reason, `EditorialQualityMeasurement reviewReasons[${index}]`),
  );
  if (new Set(reviewReasons).size !== reviewReasons.length) {
    return invalidMeasurement("EditorialQualityMeasurement reviewReasons must be unique.");
  }
  return deepFreeze({
    schemaVersion: "editorial-quality-measurement.v1",
    subject: deepFreeze({
      scriptVersionId: identifier(subject.scriptVersionId, "EditorialQualityMeasurement subject scriptVersionId"),
    }),
    authority: deepFreeze({
      evaluatorId: "mediapilot.golden-evaluator",
      evaluatorVersion: 1,
      policyId: "mediapilot-editorial-score-v1",
      policySchemaVersion: 1,
    }),
    score,
    dimensions: deepFreeze(dimensions),
    hardFailures: deepFreeze(hardFailures),
    reviewReasons: deepFreeze(reviewReasons),
  });
}

export function createEditorialQualityMeasurementV1(
  value: CreateEditorialQualityMeasurementV1Input,
): EditorialQualityMeasurementV1 {
  const payload = normalizePayload(value);
  return deepFreeze({ ...payload, measurementHash: hash(payload) });
}

export function rehydrateEditorialQualityMeasurementV1(
  value: unknown,
): EditorialQualityMeasurementV1 {
  const input = plainRecord(value, "EditorialQualityMeasurement");
  exactKeys(
    input,
    [
      "schemaVersion",
      "subject",
      "authority",
      "score",
      "dimensions",
      "hardFailures",
      "reviewReasons",
      "measurementHash",
    ],
    "EditorialQualityMeasurement",
  );
  if (typeof input.measurementHash !== "string" || !sha256Pattern.test(input.measurementHash)) {
    return invalidMeasurement("EditorialQualityMeasurement measurementHash must be a lowercase SHA-256.");
  }
  const payload = normalizePayload({
    schemaVersion: input.schemaVersion,
    subject: input.subject,
    authority: input.authority,
    score: input.score,
    dimensions: input.dimensions,
    hardFailures: input.hardFailures,
    reviewReasons: input.reviewReasons,
  });
  const measurementHash = hash(payload);
  if (measurementHash !== input.measurementHash) {
    return invalidMeasurement("EditorialQualityMeasurement measurementHash does not match its canonical payload.");
  }
  return deepFreeze({ ...payload, measurementHash });
}
