import { DomainError } from "../errors.js";

export const scriptVersionStatuses = Object.freeze([
  "DRAFT",
  "REVIEW",
  "APPROVED",
  "REJECTED",
  "SUPERSEDED",
] as const);

export type ScriptVersionStatus =
  (typeof scriptVersionStatuses)[number];

export const scriptUnitTypes = Object.freeze([
  "HOOK",
  "INTRO",
  "FACT",
  "EXPLANATION",
  "TRANSITION",
  "CTA",
  "OUTRO",
] as const);

export type ScriptUnitType =
  (typeof scriptUnitTypes)[number];

export interface ScriptOutputSectionV1 {
  readonly heading: string;
  readonly narration: string;
  readonly factIds: readonly string[];
  readonly visualIntent: string;
}

export interface ScriptOutputV1 {
  readonly titleCandidate: string;
  readonly hook: string;
  readonly sections: readonly ScriptOutputSectionV1[];
  readonly conclusion: string;
  readonly metadata: Readonly<{
    wordCount: number;
    estimatedDurationSeconds: number;
  }>;
  readonly warnings: readonly string[];
}

export interface ScriptFactMapV1 {
  readonly version: 1;
  readonly units: readonly Readonly<{
    position: number;
    factIds: readonly string[];
  }>[];
}

export interface ScriptUnit {
  readonly id: string;
  readonly scriptVersionId: string;
  readonly position: number;
  readonly unitType: ScriptUnitType;
  readonly text: string;
  readonly visualIntent: string;
  readonly factIds: readonly string[];
  readonly estimatedDurationMs: number;
}

export interface ScriptVersion {
  readonly id: string;
  readonly storyId: string;
  readonly versionNumber: number;
  readonly formatKey: string;
  readonly promptVersionId: string;
  readonly providerRunId: string | null;
  readonly language: string;
  readonly storyVersion: number;
  readonly factsVersion: number;
  readonly outputSchemaId: string;
  readonly inputHash: string;
  readonly outputHash: string;
  readonly structuredOutput: ScriptOutputV1;
  readonly titleCandidate: string;
  readonly scriptText: string;
  readonly wordCount: number;
  readonly estimatedDurationMs: number;
  readonly factMap: ScriptFactMapV1;
  readonly status: ScriptVersionStatus;
  readonly approvedBy: string | null;
  readonly approvedAt: Date | null;
  readonly createdAt: Date;
  readonly units: readonly ScriptUnit[];
}

export type CreateScriptUnitInput = ScriptUnit;
export type CreateScriptVersionInput = ScriptVersion;

function invalid(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "SCRIPT_VERSION_INVALID",
    message,
    details,
  );
}

function nonBlank(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    return invalid(`${field} must not be blank.`, { field });
  }

  return value;
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    return invalid(`${field} must be a positive safe integer.`, {
      field,
    });
  }

  return value;
}

function sha256(value: string, field: string): string {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    return invalid(`${field} must be a lowercase SHA-256.`, {
      field,
    });
  }

  return value;
}

function validDate(value: Date, field: string): Date {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    return invalid(`${field} must be a valid date.`, { field });
  }

  return new Date(value.getTime());
}

type SafeJsonValue =
  | null
  | boolean
  | number
  | string
  | SafeJsonValue[]
  | SafeJsonObject;

interface SafeJsonObject {
  readonly [key: string]: SafeJsonValue;
}

function cloneSafeJsonValue(
  value: unknown,
  path: string,
  ancestors: Set<object>,
): SafeJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return invalid(`${path} must contain only finite numbers.`, {
        field: path,
      });
    }
    return value;
  }
  if (typeof value !== "object") {
    return invalid(`${path} must be a safe JSON value.`, {
      field: path,
    });
  }
  if (ancestors.has(value)) {
    return invalid(`${path} must not contain a cycle.`, {
      field: path,
    });
  }

  if (Array.isArray(value)) {
    ancestors.add(value);
    const ownKeys = Reflect.ownKeys(value);
    let arrayIndexCount = 0;

    for (const key of ownKeys) {
      if (typeof key === "symbol") {
        return invalid(`${path} must not contain symbol properties.`, {
          field: path,
        });
      }
      if (key === "length") {
        continue;
      }

      const index = Number(key);
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= value.length ||
        String(index) !== key
      ) {
        return invalid(`${path} must not contain additional array properties.`, {
          field: path,
        });
      }
      arrayIndexCount += 1;
    }
    if (arrayIndexCount !== value.length) {
      return invalid(`${path} must not contain empty array slots.`, {
        field: path,
      });
    }

    const result: SafeJsonValue[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        value,
        String(index),
      );
      if (descriptor === undefined) {
        return invalid(`${path} must not contain empty array slots.`, {
          field: path,
        });
      }
      if (!descriptor.enumerable) {
        return invalid(`${path} array elements must be enumerable.`, {
          field: path,
        });
      }
      if (!("value" in descriptor)) {
        return invalid(`${path} must not contain array accessors.`, {
          field: path,
        });
      }
      result.push(cloneSafeJsonValue(
        descriptor.value,
        `${path}[${index}]`,
        ancestors,
      ));
    }
    ancestors.delete(value);
    Object.freeze(result);
    return result;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalid(`${path} must use a safe JSON object prototype.`, {
      field: path,
    });
  }

  ancestors.add(value);
  const ownKeys = Reflect.ownKeys(value);
  const stringKeys: string[] = [];
  for (const key of ownKeys) {
    if (typeof key === "symbol") {
      return invalid(`${path} must not contain symbol properties.`, {
        field: path,
      });
    }
    stringKeys.push(key);
  }

  const entries: Array<readonly [string, SafeJsonValue]> = [];
  for (const key of stringKeys.sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable) {
      return invalid(`${path} properties must be enumerable.`, {
        field: path,
      });
    }
    if (!("value" in descriptor)) {
      return invalid(`${path} must not contain object accessors.`, {
        field: path,
      });
    }
    entries.push([
      key,
      cloneSafeJsonValue(
        descriptor.value,
        `${path}.${key}`,
        ancestors,
      ),
    ]);
  }
  ancestors.delete(value);
  return Object.freeze(Object.fromEntries(entries));
}

function safeJsonObject(
  value: SafeJsonValue,
  field: string,
): SafeJsonObject {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return invalid(`${field} must be an object.`, { field });
  }
  return value;
}

function exactJsonKeys(
  value: SafeJsonObject,
  expected: readonly string[],
  field: string,
): void {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  if (
    actual.length !== sortedExpected.length ||
    actual.some((key, index) => key !== sortedExpected[index])
  ) {
    return invalid(`${field} properties are invalid.`, { field });
  }
}

function safeJsonString(
  value: SafeJsonValue | undefined,
  field: string,
): string {
  return nonBlank(value, field);
}

function safeJsonStringArray(
  value: SafeJsonValue | undefined,
  field: string,
  requireNonBlank: boolean,
): readonly string[] {
  if (!Array.isArray(value)) {
    return invalid(`${field} must be an array.`, { field });
  }
  const strings = value.map((item) => {
    if (typeof item !== "string") {
      return invalid(`${field} must contain only strings.`, { field });
    }
    return requireNonBlank ? nonBlank(item, field) : item;
  });
  return Object.freeze(strings);
}

function normalizeStructuredOutput(
  input: ScriptOutputV1,
): ScriptOutputV1 {
  const cloned = safeJsonObject(
    cloneSafeJsonValue(input, "ScriptVersion structuredOutput", new Set()),
    "ScriptVersion structuredOutput",
  );
  exactJsonKeys(cloned, [
    "titleCandidate",
    "hook",
    "sections",
    "conclusion",
    "metadata",
    "warnings",
  ], "ScriptVersion structuredOutput");

  const rawSections = cloned.sections;
  if (!Array.isArray(rawSections) || rawSections.length === 0) {
    return invalid("ScriptVersion structuredOutput sections are invalid.");
  }
  const sections = rawSections.map((rawSection, index) => {
    const section = safeJsonObject(
      rawSection,
      `ScriptVersion structuredOutput sections[${index}]`,
    );
    exactJsonKeys(section, [
      "heading",
      "narration",
      "factIds",
      "visualIntent",
    ], `ScriptVersion structuredOutput sections[${index}]`);
    return Object.freeze({
      heading: safeJsonString(
        section.heading,
        `ScriptVersion structuredOutput sections[${index}].heading`,
      ),
      narration: safeJsonString(
        section.narration,
        `ScriptVersion structuredOutput sections[${index}].narration`,
      ),
      factIds: safeJsonStringArray(
        section.factIds,
        `ScriptVersion structuredOutput sections[${index}].factIds`,
        true,
      ),
      visualIntent: safeJsonString(
        section.visualIntent,
        `ScriptVersion structuredOutput sections[${index}].visualIntent`,
      ),
    });
  });
  const metadata = safeJsonObject(
    cloned.metadata ?? null,
    "ScriptVersion structuredOutput metadata",
  );
  exactJsonKeys(
    metadata,
    ["wordCount", "estimatedDurationSeconds"],
    "ScriptVersion structuredOutput metadata",
  );
  if (
    typeof metadata.wordCount !== "number" ||
    typeof metadata.estimatedDurationSeconds !== "number"
  ) {
    return invalid("ScriptVersion structuredOutput metadata is invalid.");
  }

  return Object.freeze({
    titleCandidate: safeJsonString(
      cloned.titleCandidate,
      "ScriptVersion structuredOutput titleCandidate",
    ),
    hook: safeJsonString(
      cloned.hook,
      "ScriptVersion structuredOutput hook",
    ),
    sections: Object.freeze(sections),
    conclusion: safeJsonString(
      cloned.conclusion,
      "ScriptVersion structuredOutput conclusion",
    ),
    metadata: Object.freeze({
      wordCount: positiveInteger(
        metadata.wordCount,
        "ScriptVersion structuredOutput wordCount",
      ),
      estimatedDurationSeconds: positiveInteger(
        metadata.estimatedDurationSeconds,
        "ScriptVersion structuredOutput estimatedDurationSeconds",
      ),
    }),
    warnings: safeJsonStringArray(
      cloned.warnings,
      "ScriptVersion structuredOutput warnings",
      false,
    ),
  });
}

function canonicalFactIds(
  values: readonly string[],
  field: string,
): readonly string[] {
  if (!Array.isArray(values)) {
    return invalid(`${field} must be an array.`, { field });
  }

  const normalized = values.map((value) =>
    nonBlank(value, field),
  );
  const sorted = [...normalized].sort();

  if (
    new Set(sorted).size !== sorted.length ||
    sorted.some((value, index) => value !== normalized[index])
  ) {
    return invalid(
      `${field} must be unique and canonically sorted.`,
      { field },
    );
  }

  return Object.freeze(sorted);
}

export function createScriptUnit(
  input: CreateScriptUnitInput,
): ScriptUnit {
  if (!scriptUnitTypes.includes(input.unitType)) {
    return invalid("ScriptUnit unitType is invalid.", {
      unitType: input.unitType,
    });
  }

  return Object.freeze({
    id: nonBlank(input.id, "ScriptUnit id"),
    scriptVersionId: nonBlank(
      input.scriptVersionId,
      "ScriptUnit scriptVersionId",
    ),
    position: positiveInteger(
      input.position,
      "ScriptUnit position",
    ),
    unitType: input.unitType,
    text: nonBlank(input.text, "ScriptUnit text"),
    visualIntent: nonBlank(
      input.visualIntent,
      "ScriptUnit visualIntent",
    ),
    factIds: canonicalFactIds(
      input.factIds,
      "ScriptUnit factIds",
    ),
    estimatedDurationMs: positiveInteger(
      input.estimatedDurationMs,
      "ScriptUnit estimatedDurationMs",
    ),
  });
}

function normalizeFactMap(
  input: ScriptFactMapV1,
): ScriptFactMapV1 {
  if (input.version !== 1 || !Array.isArray(input.units)) {
    return invalid("Script fact map v1 is invalid.");
  }

  const units = input.units.map((unit, index) => {
    const position = positiveInteger(
      unit.position,
      "Script fact map position",
    );

    if (position !== index + 1) {
      return invalid(
        "Script fact map positions must be contiguous from 1.",
      );
    }

    return Object.freeze({
      position,
      factIds: canonicalFactIds(
        unit.factIds,
        "Script fact map factIds",
      ),
    });
  });

  return Object.freeze({
    version: 1,
    units: Object.freeze(units),
  });
}

export function createScriptVersion(
  input: CreateScriptVersionInput,
): ScriptVersion {
  if (!scriptVersionStatuses.includes(input.status)) {
    return invalid("ScriptVersion status is invalid.", {
      status: input.status,
    });
  }

  const providerRunId =
    input.providerRunId === null
      ? null
      : nonBlank(
          input.providerRunId,
          "ScriptVersion providerRunId",
        );

  if (
    !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(
      input.language,
    )
  ) {
    return invalid("ScriptVersion language must be BCP-47 compatible.");
  }

  const approvedAt = input.approvedAt === null
    ? null
    : validDate(input.approvedAt, "ScriptVersion approvedAt");
  const approvedBy = input.approvedBy === null
    ? null
    : nonBlank(input.approvedBy, "ScriptVersion approvedBy");
  const approvalExpected =
    input.status === "APPROVED" ||
    input.status === "SUPERSEDED";

  if (
    approvalExpected !==
      (approvedAt !== null && approvedBy !== null) ||
    (approvedAt === null) !== (approvedBy === null)
  ) {
    return invalid(
      "ScriptVersion approval metadata is inconsistent with its status.",
    );
  }

  const id = nonBlank(input.id, "ScriptVersion id");
  const units = input.units.map(createScriptUnit);

  if (
    units.length === 0 ||
    units.some(
      (unit, index) =>
        unit.scriptVersionId !== id ||
        unit.position !== index + 1,
    )
  ) {
    return invalid(
      "ScriptVersion units must be contiguous and belong to the version.",
    );
  }

  const estimatedDurationMs = positiveInteger(
    input.estimatedDurationMs,
    "ScriptVersion estimatedDurationMs",
  );

  if (
    units.reduce(
      (total, unit) => total + unit.estimatedDurationMs,
      0,
    ) !== estimatedDurationMs
  ) {
    return invalid(
      "ScriptUnit durations must sum to ScriptVersion duration.",
    );
  }

  const structuredOutput = normalizeStructuredOutput(
    input.structuredOutput,
  );
  const titleCandidate = nonBlank(
    input.titleCandidate,
    "ScriptVersion titleCandidate",
  );
  const scriptText = nonBlank(
    input.scriptText,
    "ScriptVersion scriptText",
  );
  const wordCount = positiveInteger(
    input.wordCount,
    "ScriptVersion wordCount",
  );
  const factMap = normalizeFactMap(input.factMap);
  const expectedScriptText = [
    structuredOutput.hook,
    ...structuredOutput.sections.map((section) => section.narration),
    structuredOutput.conclusion,
  ].join("\n\n");
  const expectedDurationMs =
    structuredOutput.metadata.estimatedDurationSeconds * 1000;

  if (
    structuredOutput.titleCandidate !== titleCandidate ||
    expectedScriptText !== scriptText ||
    structuredOutput.metadata.wordCount !== wordCount ||
    expectedDurationMs !== estimatedDurationMs
  ) {
    return invalid(
      "ScriptVersion derived content does not match structuredOutput.",
    );
  }

  if (
    factMap.units.length !== units.length ||
    factMap.units.some((entry, index) => {
      const unit = units[index];
      return unit === undefined ||
        entry.position !== unit.position ||
        entry.factIds.length !== unit.factIds.length ||
        entry.factIds.some(
          (factId, factIndex) => factId !== unit.factIds[factIndex],
        );
    })
  ) {
    return invalid("ScriptVersion fact map does not match its units.");
  }

  if (
    units.length !== structuredOutput.sections.length + 2 ||
    units[0]?.unitType !== "HOOK" ||
    units[0].text !== structuredOutput.hook ||
    units.at(-1)?.unitType !== "OUTRO" ||
    units.at(-1)?.text !== structuredOutput.conclusion ||
    structuredOutput.sections.some((section, index) => {
      const unit = units[index + 1];
      const expectedType = section.factIds.length > 0
        ? "FACT"
        : "EXPLANATION";
      return unit === undefined ||
        unit.unitType !== expectedType ||
        unit.text !== section.narration ||
        unit.visualIntent !== section.visualIntent ||
        unit.factIds.length !== section.factIds.length ||
        unit.factIds.some(
          (factId, factIndex) => factId !== [...section.factIds].sort()[factIndex],
        );
    })
  ) {
    return invalid("ScriptVersion units do not match structuredOutput.");
  }

  return Object.freeze({
    id,
    storyId: nonBlank(input.storyId, "ScriptVersion storyId"),
    versionNumber: positiveInteger(
      input.versionNumber,
      "ScriptVersion versionNumber",
    ),
    formatKey: nonBlank(
      input.formatKey,
      "ScriptVersion formatKey",
    ),
    promptVersionId: nonBlank(
      input.promptVersionId,
      "ScriptVersion promptVersionId",
    ),
    providerRunId,
    language: input.language,
    storyVersion: positiveInteger(
      input.storyVersion,
      "ScriptVersion storyVersion",
    ),
    factsVersion: positiveInteger(
      input.factsVersion,
      "ScriptVersion factsVersion",
    ),
    outputSchemaId: nonBlank(
      input.outputSchemaId,
      "ScriptVersion outputSchemaId",
    ),
    inputHash: sha256(
      input.inputHash,
      "ScriptVersion inputHash",
    ),
    outputHash: sha256(
      input.outputHash,
      "ScriptVersion outputHash",
    ),
    structuredOutput,
    titleCandidate,
    scriptText,
    wordCount,
    estimatedDurationMs,
    factMap,
    status: input.status,
    approvedBy,
    approvedAt,
    createdAt: validDate(
      input.createdAt,
      "ScriptVersion createdAt",
    ),
    units: Object.freeze(units),
  });
}
