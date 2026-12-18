import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  evaluatePolicyV1,
  publishPolicyVersionV1,
  rehydratePolicyEvaluationReportV1,
  rehydratePolicyVersionV1,
  type CanonicalJsonValue,
  type PolicyEvaluationReportV1,
  type PolicyRuleEvaluationV1,
  type PolicyRuleEvaluatorContextV1,
  type PolicyRuleEvaluatorV1,
  type PolicyVersionV1,
} from "../policy-engine/policy-engine.js";
import {
  rehydrateThumbnailVariantV1,
  thumbnailVariantIdsV1,
  type ThumbnailProvenanceV1,
  type ThumbnailVariantIdV1,
  type ThumbnailVariantV1,
} from "./thumbnail-template.js";

export const thumbnailSelectionReasonCodesV1 = Object.freeze(["HUMAN_VALIDATED"] as const);
export type ThumbnailSelectionReasonCodeV1 = (typeof thumbnailSelectionReasonCodesV1)[number];

export interface ThumbnailSelectionCandidateEvidenceV1 {
  readonly variantId: ThumbnailVariantIdV1;
  readonly variantIdentity: string;
  readonly svgSha256: string;
  readonly svgBytes: number;
  readonly contentHash: string;
  readonly provenance: ThumbnailProvenanceV1;
}

export interface ThumbnailSelectionV1 {
  readonly schemaVersion: "thumbnail-selection.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly candidates: readonly ThumbnailSelectionCandidateEvidenceV1[];
  readonly candidateSetHash: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly policyReport: PolicyEvaluationReportV1;
  readonly selectedVariantId: ThumbnailVariantIdV1;
  readonly selectedVariantIdentity: string;
  readonly selectedSvgSha256: string;
  readonly reasonCode: ThumbnailSelectionReasonCodeV1;
  readonly explanation: string;
  readonly authorizedBy: Readonly<{ readonly ruleId: "thumbnail.explicit-selection"; readonly ruleVersion: "1.0.0" }>;
  readonly selectionHash: string;
}

export interface SelectThumbnailV1Input {
  readonly schemaVersion: "thumbnail-selection-request.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly candidates: readonly ThumbnailVariantV1[];
  readonly selectedVariantId: ThumbnailVariantIdV1;
  readonly reasonCode: ThumbnailSelectionReasonCodeV1;
  readonly explanation: string;
  readonly policy: PolicyVersionV1;
}

type Json = CanonicalJsonValue;
type RecordValue = Record<string, unknown>;
type SelectionRuleInput = Readonly<{
  readonly candidateSetHash: string;
  readonly selectedVariantId: ThumbnailVariantIdV1;
  readonly selectedVariantIdentity: string;
  readonly reasonCode: ThumbnailSelectionReasonCodeV1;
  readonly explanation: string;
}>;

const sha = /^[0-9a-f]{64}$/u;
const explicitSelectionExplanation = "The explicitly supplied variant and bounded human validation reason are authorized by the published selection policy.";
const compare = (a: string, b: string): -1 | 0 | 1 => a < b ? -1 : a > b ? 1 : 0;
const fail = (message: string): never => { throw new DomainError("THUMBNAIL_SELECTION_INVALID", message); };
const canonical = (value: Json): string => value === null || typeof value === "string" || typeof value === "boolean" ? JSON.stringify(value) : typeof value === "number" ? Number.isFinite(value) ? JSON.stringify(value) : fail("Numbers must be finite.") : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.keys(value as { readonly [key: string]: Json }).sort(compare).map((key) => `${JSON.stringify(key)}:${canonical((value as { readonly [key: string]: Json })[key]!)}`).join(",")}}`;
const hash = (value: Json): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");
const text = (value: unknown, field: string, maximum = 128): string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value) ? value : fail(`${field} must be canonical bounded text.`);

function safeJson(value: unknown, field: string, ancestors = new WeakSet<object>()): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : fail(`${field} has a non-finite number.`);
  if (typeof value !== "object") return fail(`${field} must contain JSON only.`);
  if (ancestors.has(value)) return fail(`${field} must not be cyclic.`);
  ancestors.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string")) return fail(`${field} must not contain symbols.`);
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype || keys.length !== value.length + 1) return fail(`${field} must be a dense canonical array.`);
      return Object.freeze(Array.from({ length: value.length }, (_, index) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        return descriptor !== undefined && "value" in descriptor && descriptor.enumerable ? safeJson(descriptor.value, `${field}[${index}]`, ancestors) : fail(`${field}[${index}] must be enumerable data.`);
      }));
    }
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return fail(`${field} must be a plain object.`);
    const copy: Record<string, Json> = Object.create(null);
    for (const key of (keys as string[]).sort(compare)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return fail(`${field}.${key} must be enumerable data.`);
      copy[key] = safeJson(descriptor.value, `${field}.${key}`, ancestors);
    }
    return Object.freeze(copy);
  } finally {
    ancestors.delete(value);
  }
}

function record(value: unknown, keys: readonly string[], field: string): RecordValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail(`${field} has an invalid shape.`);
  const actual = Reflect.ownKeys(value);
  if (actual.length !== keys.length || actual.some((key) => typeof key !== "string") || (actual as string[]).sort(compare).some((key, index) => key !== [...keys].sort(compare)[index])) return fail(`${field} has invalid keys.`);
  return value as RecordValue;
}

function candidates(value: unknown): readonly ThumbnailVariantV1[] {
  if (!Array.isArray(value) || value.length !== thumbnailVariantIdsV1.length) fail("Thumbnail selection must contain exactly the three S10-005 candidates.");
  const candidateArray = value as readonly unknown[];
  const normalized = candidateArray.map((candidate) => rehydrateThumbnailVariantV1(candidate));
  const ids = normalized.map((candidate) => candidate.variantId);
  if (new Set(ids).size !== thumbnailVariantIdsV1.length || thumbnailVariantIdsV1.some((variantId) => !ids.includes(variantId))) fail("Thumbnail selection candidates must be thumbnail-a, thumbnail-b, and thumbnail-c exactly once.");
  const ordered = [...normalized].sort((left, right) => thumbnailVariantIdsV1.indexOf(left.variantId) - thumbnailVariantIdsV1.indexOf(right.variantId));
  const baseline = canonical(ordered[0]!.provenance as unknown as Json);
  if (ordered.some((candidate) => canonical(candidate.provenance as unknown as Json) !== baseline)) fail("Thumbnail selection candidates must share one exact AssetVersion and Rights provenance.");
  if (new Set(ordered.map((candidate) => candidate.variantIdentity)).size !== thumbnailVariantIdsV1.length) fail("Thumbnail selection candidate identities must be unique.");
  return Object.freeze(ordered);
}

function candidateEvidence(candidate: ThumbnailVariantV1): ThumbnailSelectionCandidateEvidenceV1 {
  return Object.freeze({ variantId: candidate.variantId, variantIdentity: candidate.variantIdentity, svgSha256: candidate.svgSha256, svgBytes: candidate.svgBytes, contentHash: candidate.contentHash, provenance: candidate.provenance });
}

function ruleConfig(value: CanonicalJsonValue): readonly ThumbnailSelectionReasonCodeV1[] {
  const raw = record(value, ["allowedReasonCodes"], "Thumbnail selection policy rule config");
  if (!Array.isArray(raw.allowedReasonCodes) || raw.allowedReasonCodes.length !== thumbnailSelectionReasonCodesV1.length || raw.allowedReasonCodes.some((code) => !thumbnailSelectionReasonCodesV1.includes(code as ThumbnailSelectionReasonCodeV1))) fail("Thumbnail selection policy rule config has invalid reason codes.");
  return Object.freeze([...(raw.allowedReasonCodes as readonly ThumbnailSelectionReasonCodeV1[])]);
}

const thumbnailExplicitSelectionEvaluatorV1: PolicyRuleEvaluatorV1<SelectionRuleInput> = Object.freeze({
  ruleId: "thumbnail.explicit-selection",
  ruleVersion: "1.0.0",
  evaluate: ({ input, config }: Readonly<PolicyRuleEvaluatorContextV1<SelectionRuleInput>>): PolicyRuleEvaluationV1 => {
    const allowedReasonCodes = ruleConfig(config);
    const allowed = allowedReasonCodes.includes(input.reasonCode);
    return allowed ? {
      outcome: "PASS",
      explanationCode: "THUMBNAIL_EXPLICIT_SELECTION_VALID",
      explanation: explicitSelectionExplanation,
      correctiveAction: null,
      evidence: { candidateSetHash: input.candidateSetHash, selectedVariantId: input.selectedVariantId, selectedVariantIdentity: input.selectedVariantIdentity, reasonCode: input.reasonCode, explanation: input.explanation },
    } : {
      outcome: "FAIL",
      explanationCode: "THUMBNAIL_REASON_CODE_NOT_ALLOWED",
      explanation: "The supplied thumbnail selection reason is not authorized by the published selection policy.",
      correctiveAction: "Supply an explicit reason code authorized by the published thumbnail selection policy.",
      evidence: { candidateSetHash: input.candidateSetHash, selectedVariantId: input.selectedVariantId, selectedVariantIdentity: input.selectedVariantIdentity, reasonCode: input.reasonCode, explanation: input.explanation },
    };
  },
});

export const officialThumbnailSelectionPolicyV1 = publishPolicyVersionV1({
  schemaVersion: "policy-version.v1",
  policyId: "mediapilot.thumbnail-selection",
  policyVersion: "1.0.0",
  status: "PUBLISHED",
  rules: [{ ruleId: "thumbnail.explicit-selection", ruleVersion: "1.0.0", impact: "BLOCKING", config: { allowedReasonCodes: ["HUMAN_VALIDATED"] } }],
});

function isOfficialThumbnailSelectionPolicyV1(policy: PolicyVersionV1): boolean {
  const expected = officialThumbnailSelectionPolicyV1;
  const rule = policy.rules[0];
  const expectedRule = expected.rules[0]!;
  return policy.policyId === expected.policyId &&
    policy.policyVersion === expected.policyVersion &&
    policy.contentHash === expected.contentHash &&
    policy.rules.length === 1 &&
    rule !== undefined &&
    rule.ruleId === expectedRule.ruleId &&
    rule.ruleVersion === expectedRule.ruleVersion &&
    rule.impact === expectedRule.impact &&
    canonical(rule.config) === canonical(expectedRule.config);
}

function selectionPayload(value: Omit<ThumbnailSelectionV1, "selectionHash">): Json {
  return {
    schemaVersion: value.schemaVersion, workspaceId: value.workspaceId, channelProfileId: value.channelProfileId,
    candidates: value.candidates.map((candidate) => ({ variantId: candidate.variantId, variantIdentity: candidate.variantIdentity, svgSha256: candidate.svgSha256, svgBytes: candidate.svgBytes, contentHash: candidate.contentHash, provenance: candidate.provenance as unknown as Json })),
    candidateSetHash: value.candidateSetHash, policyId: value.policyId, policyVersion: value.policyVersion, policyHash: value.policyHash,
    policyReport: value.policyReport as unknown as Json, selectedVariantId: value.selectedVariantId, selectedVariantIdentity: value.selectedVariantIdentity,
    selectedSvgSha256: value.selectedSvgSha256, reasonCode: value.reasonCode, explanation: value.explanation, authorizedBy: value.authorizedBy,
  };
}

/** Validates the complete S10-005 candidate set, records an explicit choice, and emits an immutable replayable selection proof. */
export function selectThumbnailV1(value: unknown): ThumbnailSelectionV1 {
  const raw = record(safeJson(value, "Thumbnail selection request"), ["schemaVersion", "workspaceId", "channelProfileId", "candidates", "selectedVariantId", "reasonCode", "explanation", "policy"], "Thumbnail selection request");
  if (raw.schemaVersion !== "thumbnail-selection-request.v1") fail("Thumbnail selection request schemaVersion is invalid.");
  const workspaceId = text(raw.workspaceId, "workspaceId");
  const channelProfileId = text(raw.channelProfileId, "channelProfileId");
  const variants = candidates(raw.candidates);
  if (!thumbnailVariantIdsV1.includes(raw.selectedVariantId as ThumbnailVariantIdV1)) fail("Thumbnail selection selectedVariantId is invalid.");
  const selectedVariantId = raw.selectedVariantId as ThumbnailVariantIdV1;
  const selected = variants.find((candidate) => candidate.variantId === selectedVariantId);
  if (selected === undefined) fail("Thumbnail selection selectedVariantId is not in the candidate set.");
  const selectedCandidate = selected as ThumbnailVariantV1;
  if (!thumbnailSelectionReasonCodesV1.includes(raw.reasonCode as ThumbnailSelectionReasonCodeV1)) fail("Thumbnail selection reasonCode is invalid.");
  const reasonCode = raw.reasonCode as ThumbnailSelectionReasonCodeV1;
  const explanation = text(raw.explanation, "explanation", 512);
  const policy = rehydratePolicyVersionV1(raw.policy);
  if (!isOfficialThumbnailSelectionPolicyV1(policy)) fail("Thumbnail selection policy must be the exact published S10-006 v1 authority.");
  const normalizedCandidates = Object.freeze(variants.map(candidateEvidence));
  const candidateSetHash = hash(normalizedCandidates as unknown as Json);
  const policyReport = evaluatePolicyV1({ policy, input: { candidateSetHash, selectedVariantId, selectedVariantIdentity: selectedCandidate.variantIdentity, reasonCode, explanation }, evaluators: [thumbnailExplicitSelectionEvaluatorV1] });
  if (policyReport.verdict !== "PASS") fail("Thumbnail selection policy did not authorize the explicit choice.");
  const proof = {
    schemaVersion: "thumbnail-selection.v1" as const, workspaceId, channelProfileId, candidates: normalizedCandidates, candidateSetHash,
    policyId: policy.policyId, policyVersion: policy.policyVersion, policyHash: policy.contentHash, policyReport,
    selectedVariantId, selectedVariantIdentity: selectedCandidate.variantIdentity, selectedSvgSha256: selectedCandidate.svgSha256,
    reasonCode, explanation, authorizedBy: Object.freeze({ ruleId: "thumbnail.explicit-selection" as const, ruleVersion: "1.0.0" as const }),
  };
  return Object.freeze({ ...proof, selectionHash: hash(selectionPayload(proof)) });
}

/** Rehydrates a persisted proof without re-evaluating policy rules. */
export function rehydrateThumbnailSelectionV1(value: unknown): ThumbnailSelectionV1 {
  const raw = record(safeJson(value, "Thumbnail selection"), ["schemaVersion", "workspaceId", "channelProfileId", "candidates", "candidateSetHash", "policyId", "policyVersion", "policyHash", "policyReport", "selectedVariantId", "selectedVariantIdentity", "selectedSvgSha256", "reasonCode", "explanation", "authorizedBy", "selectionHash"], "Thumbnail selection");
  const candidateList = raw.candidates;
  if (!Array.isArray(candidateList) || candidateList.length !== thumbnailVariantIdsV1.length) fail("Thumbnail selection proof candidates are invalid.");
  const evidence = (candidateList as readonly unknown[]).map((candidate) => {
    const item = record(candidate, ["variantId", "variantIdentity", "svgSha256", "svgBytes", "contentHash", "provenance"], "Thumbnail selection proof candidate");
    if (!thumbnailVariantIdsV1.includes(item.variantId as ThumbnailVariantIdV1) || typeof item.variantIdentity !== "string" || !/^thumbnail\.v1:[0-9a-f]{64}$/u.test(item.variantIdentity) || typeof item.svgSha256 !== "string" || !sha.test(item.svgSha256) || typeof item.svgBytes !== "number" || !Number.isSafeInteger(item.svgBytes) || item.svgBytes <= 0 || typeof item.contentHash !== "string" || !sha.test(item.contentHash)) fail("Thumbnail selection proof candidate integrity is invalid.");
    return Object.freeze({ variantId: item.variantId as ThumbnailVariantIdV1, variantIdentity: item.variantIdentity as string, svgSha256: item.svgSha256 as string, svgBytes: item.svgBytes as number, contentHash: item.contentHash as string, provenance: item.provenance as ThumbnailProvenanceV1 });
  }).sort((left, right) => thumbnailVariantIdsV1.indexOf(left.variantId) - thumbnailVariantIdsV1.indexOf(right.variantId));
  if (new Set(evidence.map((candidate) => candidate.variantId)).size !== thumbnailVariantIdsV1.length || evidence.some((candidate, index) => candidate.variantId !== thumbnailVariantIdsV1[index])) fail("Thumbnail selection proof candidate set is invalid.");
  const candidateSetHash = typeof raw.candidateSetHash === "string" && sha.test(raw.candidateSetHash) ? raw.candidateSetHash : fail("Thumbnail selection proof candidateSetHash is invalid.");
  if (hash(evidence as unknown as Json) !== candidateSetHash) fail("Thumbnail selection proof candidateSetHash does not match its candidates.");
  const selectedVariantId = raw.selectedVariantId as ThumbnailVariantIdV1;
  const selected = evidence.find((candidate) => candidate.variantId === selectedVariantId);
  if (raw.schemaVersion !== "thumbnail-selection.v1" || selected === undefined || raw.selectedVariantIdentity !== selected.variantIdentity || raw.selectedSvgSha256 !== selected.svgSha256 || !thumbnailSelectionReasonCodesV1.includes(raw.reasonCode as ThumbnailSelectionReasonCodeV1)) fail("Thumbnail selection proof selected variant is invalid.");
  const selectedEvidence = selected as ThumbnailSelectionCandidateEvidenceV1;
  if (raw.policyId !== officialThumbnailSelectionPolicyV1.policyId || raw.policyVersion !== officialThumbnailSelectionPolicyV1.policyVersion || raw.policyHash !== officialThumbnailSelectionPolicyV1.contentHash) fail("Thumbnail selection proof policy authority is invalid.");
  let policyReport: PolicyEvaluationReportV1;
  try {
    policyReport = rehydratePolicyEvaluationReportV1(raw.policyReport);
  } catch (error) {
    if (error instanceof DomainError) fail("Thumbnail selection proof policy report is invalid.");
    throw error;
  }
  const result = policyReport.ruleResults[0];
  const expectedPolicyEvidence = { candidateSetHash, selectedVariantId, selectedVariantIdentity: selectedEvidence.variantIdentity, reasonCode: raw.reasonCode, explanation: raw.explanation };
  if (policyReport.schemaVersion !== "policy-evaluation-report.v1" || policyReport.verdict !== "PASS" || policyReport.policyId !== raw.policyId || policyReport.policyVersion !== raw.policyVersion || policyReport.policyContentHash !== raw.policyHash || policyReport.ruleResults.length !== 1 || result === undefined || result.ruleId !== "thumbnail.explicit-selection" || result.ruleVersion !== "1.0.0" || result.impact !== "BLOCKING" || result.outcome !== "PASS" || result.explanationCode !== "THUMBNAIL_EXPLICIT_SELECTION_VALID" || result.explanation !== explicitSelectionExplanation || result.correctiveAction !== null || canonical(result.evidence) !== canonical(expectedPolicyEvidence as unknown as Json)) fail("Thumbnail selection proof policy report is invalid.");
  const authorizedBy = record(raw.authorizedBy, ["ruleId", "ruleVersion"], "Thumbnail selection proof authorizedBy");
  if (authorizedBy.ruleId !== "thumbnail.explicit-selection" || authorizedBy.ruleVersion !== "1.0.0") fail("Thumbnail selection proof authorizing rule is invalid.");
  const proof = { schemaVersion: "thumbnail-selection.v1" as const, workspaceId: text(raw.workspaceId, "workspaceId"), channelProfileId: text(raw.channelProfileId, "channelProfileId"), candidates: Object.freeze(evidence), candidateSetHash, policyId: text(raw.policyId, "policyId"), policyVersion: text(raw.policyVersion, "policyVersion", 64), policyHash: typeof raw.policyHash === "string" && sha.test(raw.policyHash) ? raw.policyHash : fail("Thumbnail selection proof policyHash is invalid."), policyReport, selectedVariantId, selectedVariantIdentity: selectedEvidence.variantIdentity, selectedSvgSha256: selectedEvidence.svgSha256, reasonCode: raw.reasonCode as ThumbnailSelectionReasonCodeV1, explanation: text(raw.explanation, "explanation", 512), authorizedBy: Object.freeze({ ruleId: "thumbnail.explicit-selection" as const, ruleVersion: "1.0.0" as const }) };
  const selectionHash = typeof raw.selectionHash === "string" && sha.test(raw.selectionHash) ? raw.selectionHash : fail("Thumbnail selection proof selectionHash is invalid.");
  if (hash(selectionPayload(proof)) !== selectionHash) fail("Thumbnail selection proof selectionHash does not match its canonical payload.");
  return Object.freeze({ ...proof, selectionHash });
}
