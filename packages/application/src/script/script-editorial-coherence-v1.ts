import type { ScriptOutputV1 } from "@mediapilot/domain";

import type {
  JsonSchemaValidationIssue,
} from "../validation/json-schema-validator.js";

export const maximumScriptFactNarrativeSpansV1 = 4 as const;

const factualSignalPattern =
  /\d|%|€|\b(?:janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|confirme|confirmé|annonce|annoncé|selon|prix|durée|capacité|date|heure)\b/iu;

function normalizeNarration(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("fr-FR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function scriptEditorialCoherenceIssuesV1(
  output: ScriptOutputV1,
  allowedFactIds: ReadonlySet<string>,
): readonly JsonSchemaValidationIssue[] {
  const issues: JsonSchemaValidationIssue[] = [];
  const firstNarrationIndexByNormalizedText = new Map<string, number>();

  output.sections.forEach((section, sectionIndex) => {
    const normalized = normalizeNarration(section.narration);
    const firstIndex = firstNarrationIndexByNormalizedText.get(normalized);

    if (normalized !== "" && firstIndex !== undefined) {
      issues.push({
        path: `$.sections[${sectionIndex}].narration`,
        code: "SCRIPT_NARRATION_DUPLICATE",
        message:
          `Narration duplicates section ${firstIndex + 1}; each narrated block must advance the Script.`,
      });
    } else if (normalized !== "") {
      firstNarrationIndexByNormalizedText.set(normalized, sectionIndex);
    }
  });

  const spanCountByFactId = new Map<string, number>();
  let previousFactIds = new Set<string>();

  output.sections.forEach((section, sectionIndex) => {
    if (
      section.factIds.length === 0 &&
      factualSignalPattern.test(section.narration)
    ) {
      issues.push({
        path: `$.sections[${sectionIndex}].factIds`,
        code: "SCRIPT_FACT_TRACEABILITY_REQUIRED",
        message:
          "A narration with a factual signal must reference at least one approved fact.",
      });
    }

    const currentFactIds = new Set(
      section.factIds.filter((factId) => allowedFactIds.has(factId)),
    );

    currentFactIds.forEach((factId) => {
      if (previousFactIds.has(factId)) return;

      const spanCount = (spanCountByFactId.get(factId) ?? 0) + 1;
      spanCountByFactId.set(factId, spanCount);

      if (spanCount === maximumScriptFactNarrativeSpansV1 + 1) {
        issues.push({
          path: `$.sections[${sectionIndex}].factIds`,
          code: "SCRIPT_FACT_FRAGMENTED",
          message:
            "An approved fact is fragmented across too many disjoint narrative clusters; consolidate its treatment before moving on.",
        });
      }
    });

    previousFactIds = currentFactIds;
  });

  return Object.freeze(
    issues.map((issue) => Object.freeze(issue)),
  );
}

