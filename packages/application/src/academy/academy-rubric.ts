/** Academy V1 rubric arithmetic and structural validation only.
 * Inputs are a proposed review, not authenticated evidence. This module
 * deliberately cannot certify an agent, attest a review, or persist a grade.
 * The Core authority must independently resolve every reference against
 * the exact mission, artifact, execution and reviewer before any award.
 */
const maxima = new Map<string, number>([
  ["expertise", 2500], ["deliverable", 2500], ["reliability", 2000],
  ["autonomy", 1500], ["instructions", 1000], ["cost", 500],
]);

export type AcademyRubricCheck =
  | { readonly status: "INVALID" | "INCOMPLETE" | "CRITICAL_FAILURE"; readonly scoreHundredths: null }
  | { readonly status: "STRUCTURALLY_COMPLETE"; readonly scoreHundredths: number };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
function hasEvidence(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(nonBlank);
}
const invalid = (): AcademyRubricCheck => ({status:"INVALID",scoreHundredths:null});
const incomplete = (): AcademyRubricCheck => ({status:"INCOMPLETE",scoreHundredths:null});

/** A hundredth of a point is the integer unit used solely for exact
 * arithmetic. 10000 = 100 points. No rounding across the passing threshold.
 * Unknown cost is not zero. A zero score still requires observed evidence.
 * This check never decides PASS or ELITE and never trusts an input
 * "attested" flag. No new state, provider call or production permission.
 */
export function checkAcademyRubricV1(value: unknown): AcademyRubricCheck {
  if (!record(value) || value.academyVersion !== "academy-v1.0.0") return invalid();
  if (!Array.isArray(value.criteria) || !Array.isArray(value.criticalFaults)) return invalid();
  let missing = false;
  for (const fault of value.criticalFaults) {
    if (!record(fault) || !nonBlank(fault.code) || !nonBlank(fault.observation)) return invalid();
    if (!hasEvidence(fault.evidenceRefs)) missing = true;
  }
  // An alleged critical fault must prevent any award until resolved.
  // Its provenance still requires independent authority.
  if (value.criticalFaults.length > 0) return {status:"CRITICAL_FAILURE",scoreHundredths:null};
  const seen = new Set<string>();
  let total = 0;
  for (const criterion of value.criteria) {
    if (!record(criterion) || typeof criterion.id !== "string") return invalid();
    const max = maxima.get(criterion.id);
    if (max === undefined || seen.has(criterion.id)) return invalid();
    seen.add(criterion.id);
    const points = criterion.pointsHundredths;
    if (points !== null && (typeof points !== "number" || !Number.isSafeInteger(points) || points < 0 || points > max)) {
      return invalid();
    }
    if (points === null || !hasEvidence(criterion.evidenceRefs) || !nonBlank(criterion.observation)) {
      missing = true;
    } else {
      total += points as number;
    }
  }
  if (seen.size !== maxima.size) missing = true;
  const cost = value.costEvidence;
  if (cost === null || cost === undefined) {
    missing = true;
  } else if (!record(cost)) {
    return invalid();
  } else if (cost.kind === "UNKNOWN") {
    missing = true;
  } else if (cost.kind === "MEASURED" || cost.kind === "NO_PROVIDER_CALL") {
    if (!nonBlank(cost.reference)) missing = true;
  } else {
    return invalid();
  }
  return missing ? incomplete() : {status:"STRUCTURALLY_COMPLETE",scoreHundredths:total};
}
