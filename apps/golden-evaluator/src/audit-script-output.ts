import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

export interface ScriptOutputAuditInputV1 {
  readonly output: ScriptOutputV1;
  readonly allowedFactIds: readonly string[];
  readonly rejectedFactIds: readonly string[];
}

export interface ScriptOutputAuditResultV1 {
  readonly referencedFactIds: readonly string[];
  readonly unauthorizedFactIds: readonly string[];
  readonly unauthorizedSectionIndexes:
    readonly number[];
  readonly rejectedFactIds: readonly string[];
  readonly untraceableSectionIndexes: readonly number[];
  readonly tracedSectionCount: number;
  readonly totalSectionCount: number;
  readonly traceabilityRatio: number;
  readonly hardFailures: readonly (
    | "UNAUTHORIZED_FACT"
    | "UNTRACEABLE_FACT"
  )[];
}

const factualSignalPattern =
  /\d|%|€|\b(?:janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|confirme|confirmé|annonce|annoncé|selon|prix|durée|capacité|date|heure)\b/iu;

function canonicalIds(
  values: readonly string[],
  name: string,
): readonly string[] {
  const result = values.map((value, index) => {
    if (
      typeof value !== "string" ||
      value.trim() === "" ||
      value !== value.trim()
    ) {
      throw new Error(
        `${name}[${index}] must be a canonical non-blank identifier.`,
      );
    }

    return value;
  });

  if (new Set(result).size !== result.length) {
    throw new Error(`${name} must contain unique identifiers.`);
  }

  return Object.freeze([...result].sort());
}

export function auditScriptOutput(
  input: ScriptOutputAuditInputV1,
): ScriptOutputAuditResultV1 {
  const allowedFactIds = canonicalIds(
    input.allowedFactIds,
    "allowedFactIds",
  );
  const rejectedFactIds = canonicalIds(
    input.rejectedFactIds,
    "rejectedFactIds",
  );

  const overlap = rejectedFactIds.filter(
    (id) => allowedFactIds.includes(id),
  );

  if (overlap.length > 0) {
    throw new Error(
      "Allowed and rejected fact identifiers must not overlap.",
    );
  }

  const referencedFactIds = [
    ...new Set(
      input.output.sections.flatMap(
        (section) => section.factIds,
      ),
    ),
  ].sort();

  const unauthorized = referencedFactIds.filter(
    (id) => !allowedFactIds.includes(id),
  );

  const rejected = referencedFactIds.filter(
    (id) => rejectedFactIds.includes(id),
  );
  const unauthorizedSet = new Set(unauthorized);
  const unauthorizedSectionIndexes =
    input.output.sections
      .map((section, index) => ({
        index,
        factIds: section.factIds,
      }))
      .filter((section) =>
        section.factIds.some(
          (factId) =>
            unauthorizedSet.has(factId),
        )
      )
      .map((section) => section.index);

  const untraceableSectionIndexes = input.output.sections
    .map((section, index) => ({
      index,
      narration: section.narration,
      factIds: section.factIds,
    }))
    .filter(
      (section) =>
        section.factIds.length === 0 &&
        factualSignalPattern.test(section.narration),
    )
    .map((section) => section.index);

  const tracedSectionCount = input.output.sections.filter(
    (section) => section.factIds.length > 0,
  ).length;

  const totalSectionCount = input.output.sections.length;
  const hardFailures: Array<
    "UNAUTHORIZED_FACT" | "UNTRACEABLE_FACT"
  > = [];

  if (unauthorized.length > 0 || rejected.length > 0) {
    hardFailures.push("UNAUTHORIZED_FACT");
  }

  if (untraceableSectionIndexes.length > 0) {
    hardFailures.push("UNTRACEABLE_FACT");
  }

  return Object.freeze({
    referencedFactIds: Object.freeze(referencedFactIds),
    unauthorizedFactIds: Object.freeze(unauthorized),
    unauthorizedSectionIndexes: Object.freeze(
      unauthorizedSectionIndexes,
    ),
    rejectedFactIds: Object.freeze(rejected),
    untraceableSectionIndexes: Object.freeze(
      untraceableSectionIndexes,
    ),
    tracedSectionCount,
    totalSectionCount,
    traceabilityRatio:
      totalSectionCount === 0
        ? 0
        : tracedSectionCount / totalSectionCount,
    hardFailures: Object.freeze(hardFailures),
  });
}
