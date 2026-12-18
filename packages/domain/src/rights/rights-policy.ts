import { createHash } from "node:crypto";

import type {
  Asset,
  AssetProvenance,
  AssetProvenanceValueStatus,
} from "../asset/asset.js";
import { DomainError } from "../errors.js";

export const rightsSourceCategories = Object.freeze([
  "MEDIAPILOT_CREATED",
  "DATA_DRIVEN_INTERNAL",
  "LICENSED_LIBRARY",
  "PUBLIC_DOMAIN",
  "OPEN_LICENSE",
  "PRESS_KIT",
  "SCREENSHOT",
  "USER_UPLOAD",
  "SYNTHETIC_VISUAL",
  "THIRD_PARTY_CREATOR_VIDEO",
  "SOCIAL_COMPILATION",
  "FILM_TV_SPORTS_EXCERPT",
  "THIRD_PARTY_GAMEPLAY",
  "UNLICENSED_COMMERCIAL_MUSIC",
] as const);

export const rightsHumanReviewCategories = Object.freeze([
  "PUBLIC_DOMAIN",
  "OPEN_LICENSE",
  "PRESS_KIT",
  "SCREENSHOT",
  "USER_UPLOAD",
  "SYNTHETIC_VISUAL",
] as const);

export const rightsDecisions = Object.freeze([
  "ALLOW",
  "REVIEW",
  "BLOCK",
] as const);

export const rightsProfileScopes = Object.freeze([
  "WORKSPACE",
  "CHANNEL",
] as const);

export const rightsEvidenceStatuses = Object.freeze([
  "VERIFIED",
  "UNVERIFIED",
  "SUPERSEDED",
  "WITHDRAWN",
] as const);

export const rightsUsePurposes = Object.freeze([
  "SEARCH",
  "RENDER_PLAN_FREEZE",
  "THUMBNAIL_COMPOSITION",
  "PUBLICATION",
] as const);

export const rightsProvenanceFields = Object.freeze([
  "source",
  "sourceUrl",
  "sourceIdentifier",
  "occurredAt",
  "author",
] as const);

export const rightsReasonCodes = Object.freeze([
  "RIGHTS_ALLOWED",
  "RIGHTS_WORKSPACE_RULE_APPLIED",
  "RIGHTS_CHANNEL_RULE_APPLIED",
  "RIGHTS_CHANNEL_CANNOT_RELAX_WORKSPACE",
  "RIGHTS_HUMAN_DECISION_APPLIED",
  "RIGHTS_EXPLICIT_BLOCK",
  "RIGHTS_HUMAN_REVIEW_REQUIRED",
  "RIGHTS_PROVENANCE_UNKNOWN",
  "RIGHTS_PROVENANCE_UNVERIFIED",
  "RIGHTS_PROVENANCE_NOT_APPLICABLE",
  "RIGHTS_PROOF_MISSING",
  "RIGHTS_PROOF_UNVERIFIED",
  "RIGHTS_PROOF_SUPERSEDED",
  "RIGHTS_PROOF_WITHDRAWN",
  "RIGHTS_EXPIRED",
  "RIGHTS_SCOPE_MISMATCH",
  "RIGHTS_RESTRICTION_UNSATISFIED",
  "RIGHTS_PARENT_NOT_ALLOWED",
] as const);

export type RightsSourceCategory =
  (typeof rightsSourceCategories)[number];
export type RightsHumanReviewCategory =
  (typeof rightsHumanReviewCategories)[number];
export type RightsDecisionValue =
  (typeof rightsDecisions)[number];
export type RightsProfileScope =
  (typeof rightsProfileScopes)[number];
export type RightsEvidenceStatus =
  (typeof rightsEvidenceStatuses)[number];
export type RightsUsePurpose =
  (typeof rightsUsePurposes)[number];
export type RightsProvenanceField =
  (typeof rightsProvenanceFields)[number];
export type RightsReasonCode =
  (typeof rightsReasonCodes)[number];

export interface RightsRestriction {
  readonly key: string;
  readonly value: string;
}

export interface RightsSourceProfileV1 {
  readonly schemaVersion: "rights-source-profile.v1";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly workspaceId: string;
  readonly scope: RightsProfileScope;
  readonly channelProfileId: string | null;
  readonly sourceCategory: RightsSourceCategory;
  readonly status: "VALIDATED";
  readonly defaultDecision: RightsDecisionValue;
  readonly requiredEvidenceKinds: readonly string[];
  readonly requiredProvenanceFields:
    readonly RightsProvenanceField[];
  readonly restrictions: readonly RightsRestriction[];
  readonly validatedBy: string;
  readonly validatedAt: string;
  readonly validFrom: string;
  readonly validUntil: string | null;
  readonly contentHash: string;
}

export interface RightsPolicyV1 {
  readonly schemaVersion: "rights-policy.v1";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly workspaceId: string;
  readonly status: "PUBLISHED";
  readonly sourceProfiles: readonly RightsSourceProfileV1[];
  readonly decisionPriority: readonly [
    "EXPLICIT_BLOCK",
    "HUMAN_ASSET_VERSION",
    "CHANNEL",
    "WORKSPACE",
  ];
  readonly humanReviewCategories:
    readonly RightsHumanReviewCategory[];
  readonly publishedBy: string;
  readonly publishedAt: string;
  readonly contentHash: string;
}

export interface RightsEvidenceV1 {
  readonly evidenceId: string;
  readonly assetVersionId: string;
  readonly evidenceKind: string;
  readonly contentHash: string;
  readonly evidenceObjectKey: string;
  readonly status: RightsEvidenceStatus;
  readonly verifiedAt: string | null;
  readonly validFrom: string;
  readonly validUntil: string | null;
}

export interface HumanRightsDecisionV1 {
  readonly schemaVersion: "human-rights-decision.v1";
  readonly decisionId: string;
  readonly decisionVersion: string;
  readonly assetVersionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string | null;
  readonly usePurpose: RightsUsePurpose;
  readonly useContext: RightsUseContextV1;
  readonly decision: RightsDecisionValue;
  readonly evidenceIds: readonly string[];
  readonly restrictions: readonly RightsRestriction[];
  readonly decidedBy: string;
  readonly decidedAt: string;
  readonly validFrom: string;
  readonly validUntil: string | null;
  readonly contentHash: string;
}

export interface RightsReason {
  readonly code: RightsReasonCode;
  readonly explanation: string;
}

export interface RightsUseContextV1 {
  readonly platform: string;
  readonly territory: string;
  readonly transformations: readonly string[];
  readonly attributionApplied: boolean;
}

export interface RightsDecisionV1 {
  readonly schemaVersion: "rights-decision.v1";
  readonly decisionId: string;
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly workspaceId: string;
  readonly channelProfileId: string | null;
  readonly usePurpose: RightsUsePurpose;
  readonly useContext: RightsUseContextV1;
  readonly decision: RightsDecisionValue;
  readonly reasons: readonly RightsReason[];
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly provenanceSnapshot: Readonly<
    Record<RightsProvenanceField, AssetProvenanceValueStatus>
  >;
  readonly sourceProfileRefs: readonly Readonly<{
    profileId: string;
    profileVersion: string;
    profileHash: string;
    scope: RightsProfileScope;
  }>[];
  readonly evidenceIds: readonly string[];
  readonly evidenceRefs: readonly Readonly<{
    evidenceId: string;
    evidenceKind: string;
    contentHash: string;
    status: RightsEvidenceStatus;
    verifiedAt: string | null;
    validFrom: string;
    validUntil: string | null;
  }>[];
  readonly parentDecisionIds: readonly string[];
  readonly parentDecisionRefs: readonly Readonly<{
    decisionId: string;
    decisionHash: string;
  }>[];
  readonly restrictions: readonly RightsRestriction[];
  readonly decidedByType: "POLICY" | "HUMAN";
  readonly decidedById: string;
  readonly humanDecisionRef: Readonly<{
    decisionId: string;
    decisionVersion: string;
    decisionHash: string;
  }> | null;
  readonly evaluatedAt: string;
  readonly validFrom: string;
  readonly validUntil: string | null;
  readonly decisionHash: string;
}

export interface EvaluateAssetRightsV1Input {
  readonly decisionId: string;
  readonly assetVersionId: string;
  readonly asset: Asset;
  readonly sourceCategory: RightsSourceCategory;
  readonly policy: RightsPolicyV1;
  readonly workspaceSourceProfileId: string;
  readonly channelSourceProfileId: string | null;
  readonly evidence: readonly RightsEvidenceV1[];
  readonly humanDecision: HumanRightsDecisionV1 | null;
  readonly parentDecisions: readonly RightsDecisionV1[];
  readonly context: Readonly<{
    workspaceId: string;
    channelProfileId: string | null;
    usePurpose: RightsUsePurpose;
    useContext: RightsUseContextV1;
    evaluatedAt: string;
  }>;
}

export interface AssertRightsDecisionAllowsUseInput {
  readonly decision: RightsDecisionV1;
  readonly assetVersionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string | null;
  readonly usePurpose: RightsUsePurpose;
  readonly useContext: RightsUseContextV1;
  readonly at: string;
}

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

const MAX_TEXT_LENGTH = 256;
const MAX_OBJECT_KEY_LENGTH = 1_024;
const MAX_RESTRICTIONS = 32;
const MAX_EVIDENCE = 32;
const MAX_SOURCE_PROFILES = 128;

function compareCanonicalText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

const explanationByCode: Readonly<
  Record<RightsReasonCode, string>
> = Object.freeze({
  RIGHTS_ALLOWED:
    "A valid, scoped ALLOW decision exists for this exact AssetVersion and use.",
  RIGHTS_WORKSPACE_RULE_APPLIED:
    "The validated Workspace SourceProfile supplied the baseline rule.",
  RIGHTS_CHANNEL_RULE_APPLIED:
    "The validated Channel SourceProfile supplied an equal or more restrictive rule.",
  RIGHTS_CHANNEL_CANNOT_RELAX_WORKSPACE:
    "A Channel rule cannot relax its Workspace baseline without a versioned human decision.",
  RIGHTS_HUMAN_DECISION_APPLIED:
    "A valid versioned human decision for this AssetVersion and context was applied.",
  RIGHTS_EXPLICIT_BLOCK:
    "An explicit BLOCK takes precedence over every authorization path.",
  RIGHTS_HUMAN_REVIEW_REQUIRED:
    "This source category or rule requires a specific human decision at MVP.",
  RIGHTS_PROVENANCE_UNKNOWN:
    "Unknown provenance cannot produce ALLOW.",
  RIGHTS_PROVENANCE_UNVERIFIED:
    "Unverified provenance cannot produce ALLOW.",
  RIGHTS_PROVENANCE_NOT_APPLICABLE:
    "A required provenance field cannot be marked not applicable.",
  RIGHTS_PROOF_MISSING:
    "A required item-level proof is missing.",
  RIGHTS_PROOF_UNVERIFIED:
    "An unverified proof cannot produce ALLOW.",
  RIGHTS_PROOF_SUPERSEDED:
    "A superseded proof requires a new evaluation.",
  RIGHTS_PROOF_WITHDRAWN:
    "A withdrawn proof blocks future use.",
  RIGHTS_EXPIRED:
    "An expired profile, proof, human decision, or parent decision blocks future use.",
  RIGHTS_SCOPE_MISMATCH:
    "The rights record does not cover the requested Workspace or Channel.",
  RIGHTS_RESTRICTION_UNSATISFIED:
    "A platform, territory, transformation, or attribution restriction is not satisfied.",
  RIGHTS_PARENT_NOT_ALLOWED:
    "A derivative cannot erase or relax a parent AssetVersion decision.",
});

function invalidPolicy(message: string): never {
  throw new DomainError("RIGHTS_POLICY_INVALID", message);
}

function invalidSourceProfile(message: string): never {
  throw new DomainError("RIGHTS_SOURCE_PROFILE_INVALID", message);
}

function invalidDecision(message: string): never {
  throw new DomainError("RIGHTS_DECISION_INVALID", message);
}

function notEligible(message: string): never {
  throw new DomainError("RIGHTS_NOT_ELIGIBLE", message);
}

function canonical(value: CanonicalValue): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return invalidDecision("Canonical Rights values must be finite.");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((child) => canonical(child)).join(",")}]`;
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => compareCanonicalText(left, right))
    .map(
      ([key, child]) =>
        `${JSON.stringify(key)}:${canonical(child)}`,
    )
    .join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256")
    .update(canonical(value), "utf8")
    .digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function text(
  value: unknown,
  field: string,
  maximumLength = MAX_TEXT_LENGTH,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximumLength
  ) {
    return invalidDecision(
      `${field} must be canonical bounded text.`,
    );
  }
  return value;
}

function profileText(value: unknown, field: string): string {
  try {
    return text(value, field);
  } catch (error) {
    if (
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID"
    ) {
      return invalidSourceProfile(error.message);
    }
    throw error;
  }
}

function policyText(value: unknown, field: string): string {
  try {
    return text(value, field);
  } catch (error) {
    if (
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID"
    ) {
      return invalidPolicy(error.message);
    }
    throw error;
  }
}

function version(value: unknown, field: string): string {
  const normalized = text(value, field, 64);
  return /^\d+\.\d+\.\d+$/u.test(normalized)
    ? normalized
    : invalidDecision(`${field} must be a semantic version.`);
}

function profileVersion(value: unknown, field: string): string {
  try {
    return version(value, field);
  } catch (error) {
    if (
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID"
    ) {
      return invalidSourceProfile(error.message);
    }
    throw error;
  }
}

function policyVersion(value: unknown, field: string): string {
  try {
    return version(value, field);
  } catch (error) {
    if (
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID"
    ) {
      return invalidPolicy(error.message);
    }
    throw error;
  }
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") {
    return invalidDecision(`${field} must be canonical UTC.`);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ||
    parsed.toISOString() !== value
    ? invalidDecision(`${field} must be canonical UTC.`)
    : value;
}

function profileInstant(value: unknown, field: string): string {
  try {
    return instant(value, field);
  } catch (error) {
    if (
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID"
    ) {
      return invalidSourceProfile(error.message);
    }
    throw error;
  }
}

function policyInstant(value: unknown, field: string): string {
  try {
    return instant(value, field);
  } catch (error) {
    if (
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID"
    ) {
      return invalidPolicy(error.message);
    }
    throw error;
  }
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalidDecision(`${field} must be a lowercase SHA-256.`);
}

function uniqueSortedStrings(
  values: readonly string[],
  field: string,
  maximumItems: number,
): readonly string[] {
  if (!Array.isArray(values) || values.length > maximumItems) {
    return invalidDecision(`${field} must be a bounded array.`);
  }
  const normalized = values.map((value, index) =>
    text(value, `${field}[${index}]`, 128),
  );
  if (new Set(normalized).size !== normalized.length) {
    return invalidDecision(`${field} must not contain duplicates.`);
  }
  return Object.freeze(normalized.sort((left, right) =>
    compareCanonicalText(left, right),
  ));
}

function normalizeRestrictions(
  input: readonly RightsRestriction[],
): readonly RightsRestriction[] {
  if (!Array.isArray(input) || input.length > MAX_RESTRICTIONS) {
    return invalidDecision("Rights restrictions must be bounded.");
  }
  const normalized = input.map((restriction, index) => {
    if (
      typeof restriction !== "object" ||
      restriction === null ||
      Array.isArray(restriction)
    ) {
      return invalidDecision(
        `Rights restriction ${index} must be an object.`,
      );
    }
    const key = text(
        restriction.key,
        `Rights restriction ${index} key`,
        128,
      );
    const value = text(
        restriction.value,
        `Rights restriction ${index} value`,
        512,
      );
    if (
      ![
        "PLATFORM",
        "TERRITORY",
        "TRANSFORMATION_ALLOWED",
        "ATTRIBUTION_REQUIRED",
      ].includes(key) ||
      (key === "ATTRIBUTION_REQUIRED" && value !== "true") ||
      (key !== "ATTRIBUTION_REQUIRED" &&
        !/^[A-Z0-9][A-Z0-9_.-]{0,127}$/u.test(value))
    ) {
      return invalidDecision(
        "Rights restrictions must use the supported structured MVP keys and canonical values.",
      );
    }
    return Object.freeze({ key, value });
  });
  normalized.sort((left, right) =>
    compareCanonicalText(left.key, right.key) ||
    compareCanonicalText(left.value, right.value),
  );
  const identities = normalized.map(
    (restriction) => `${restriction.key}\u0000${restriction.value}`,
  );
  if (new Set(identities).size !== identities.length) {
    return invalidDecision("Rights restrictions must not be duplicated.");
  }
  return Object.freeze(normalized);
}

function sourceProfilePayload(
  profile: Omit<RightsSourceProfileV1, "contentHash">,
): CanonicalValue {
  return profile as unknown as CanonicalValue;
}

export function validateRightsSourceProfileV1(
  input: Omit<RightsSourceProfileV1, "contentHash">,
): RightsSourceProfileV1 {
  if (
    input.schemaVersion !== "rights-source-profile.v1" ||
    input.status !== "VALIDATED" ||
    !rightsProfileScopes.includes(input.scope) ||
    !rightsSourceCategories.includes(input.sourceCategory) ||
    !rightsDecisions.includes(input.defaultDecision)
  ) {
    return invalidSourceProfile("Rights SourceProfile enums are invalid.");
  }
  if (
    (input.scope === "WORKSPACE" &&
      input.channelProfileId !== null) ||
    (input.scope === "CHANNEL" &&
      input.channelProfileId === null)
  ) {
    return invalidSourceProfile(
      "Rights SourceProfile scope and Channel must be consistent.",
    );
  }
  if (
    rightsHumanReviewCategories.includes(
      input.sourceCategory as RightsHumanReviewCategory,
    ) &&
    input.defaultDecision === "ALLOW"
  ) {
    return invalidSourceProfile(
      "This Rights source category requires human REVIEW at MVP and cannot default to ALLOW.",
    );
  }

  let requiredEvidenceKinds: readonly string[];
  let requiredProvenanceFields: readonly RightsProvenanceField[];
  let restrictions: readonly RightsRestriction[];
  try {
    requiredEvidenceKinds = uniqueSortedStrings(
      input.requiredEvidenceKinds,
      "Rights SourceProfile requiredEvidenceKinds",
      32,
    );
    requiredProvenanceFields = uniqueSortedStrings(
      input.requiredProvenanceFields,
      "Rights SourceProfile requiredProvenanceFields",
      rightsProvenanceFields.length,
    ) as readonly RightsProvenanceField[];
    restrictions = normalizeRestrictions(input.restrictions);
  } catch (error) {
    if (
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID"
    ) {
      return invalidSourceProfile(error.message);
    }
    throw error;
  }
  if (
    requiredProvenanceFields.some(
      (field) => !rightsProvenanceFields.includes(field),
    ) ||
    !requiredProvenanceFields.includes("source")
  ) {
    return invalidSourceProfile(
      "Rights SourceProfile must require known source provenance.",
    );
  }
  if (
    input.defaultDecision !== "BLOCK" &&
    requiredEvidenceKinds.length === 0
  ) {
    return invalidSourceProfile(
      "A non-blocking Rights SourceProfile must require item-level evidence.",
    );
  }

  const validFrom = profileInstant(
    input.validFrom,
    "Rights SourceProfile validFrom",
  );
  const validUntil = input.validUntil === null
    ? null
    : profileInstant(
        input.validUntil,
        "Rights SourceProfile validUntil",
      );
  const validatedAt = profileInstant(
    input.validatedAt,
    "Rights SourceProfile validatedAt",
  );
  if (
    (validUntil !== null && validUntil <= validFrom) ||
    validatedAt > validFrom
  ) {
    return invalidSourceProfile(
      "Rights SourceProfile validity bounds are inconsistent.",
    );
  }

  const normalized: Omit<
    RightsSourceProfileV1,
    "contentHash"
  > = {
    schemaVersion: "rights-source-profile.v1",
    profileId: profileText(input.profileId, "Rights SourceProfile id"),
    profileVersion: profileVersion(
      input.profileVersion,
      "Rights SourceProfile version",
    ),
    workspaceId: profileText(
      input.workspaceId,
      "Rights SourceProfile workspaceId",
    ),
    scope: input.scope,
    channelProfileId: input.channelProfileId === null
      ? null
      : profileText(
          input.channelProfileId,
          "Rights SourceProfile channelProfileId",
        ),
    sourceCategory: input.sourceCategory,
    status: "VALIDATED",
    defaultDecision: input.defaultDecision,
    requiredEvidenceKinds,
    requiredProvenanceFields,
    restrictions,
    validatedBy: profileText(
      input.validatedBy,
      "Rights SourceProfile validatedBy",
    ),
    validatedAt,
    validFrom,
    validUntil,
  };
  return deepFreeze({
    ...normalized,
    contentHash: hash(sourceProfilePayload(normalized)),
  });
}

function policyPayload(
  policy: Omit<RightsPolicyV1, "contentHash">,
): CanonicalValue {
  return policy as unknown as CanonicalValue;
}

function assertSourceProfileIntegrity(
  profile: RightsSourceProfileV1,
): RightsSourceProfileV1 {
  const {
    contentHash,
    ...payload
  } = profile;
  const normalized = validateRightsSourceProfileV1(payload);
  if (normalized.contentHash !== contentHash) {
    return invalidSourceProfile(
      "Rights SourceProfile contentHash does not match its immutable content.",
    );
  }
  return normalized;
}

export function publishRightsPolicyV1(
  input: Omit<RightsPolicyV1, "contentHash">,
): RightsPolicyV1 {
  if (
    input.schemaVersion !== "rights-policy.v1" ||
    input.status !== "PUBLISHED" ||
    !Array.isArray(input.sourceProfiles) ||
    input.sourceProfiles.length === 0 ||
    input.sourceProfiles.length > MAX_SOURCE_PROFILES ||
    input.decisionPriority.length !== 4 ||
    input.decisionPriority[0] !== "EXPLICIT_BLOCK" ||
    input.decisionPriority[1] !== "HUMAN_ASSET_VERSION" ||
    input.decisionPriority[2] !== "CHANNEL" ||
    input.decisionPriority[3] !== "WORKSPACE" ||
    input.humanReviewCategories.length !==
      rightsHumanReviewCategories.length ||
    input.humanReviewCategories.some(
      (category, index) =>
        category !== rightsHumanReviewCategories[index],
    )
  ) {
    return invalidPolicy("RightsPolicy structure is invalid.");
  }

  const workspaceId = policyText(
    input.workspaceId,
    "RightsPolicy workspaceId",
  );
  const sourceProfiles = input.sourceProfiles.map((profile) => {
    const normalized = assertSourceProfileIntegrity(profile);
    if (normalized.workspaceId !== workspaceId) {
      return invalidPolicy(
        "Every Rights SourceProfile must belong to the policy Workspace.",
      );
    }
    return normalized;
  });
  sourceProfiles.sort((left, right) =>
    compareCanonicalText(left.scope, right.scope) ||
    compareCanonicalText(left.channelProfileId ?? "", right.channelProfileId ?? "") ||
    compareCanonicalText(left.sourceCategory, right.sourceCategory),
  );
  const profileKeys = sourceProfiles.map(
    (profile) =>
      `${profile.scope}\u0000${profile.channelProfileId ?? ""}\u0000${profile.sourceCategory}`,
  );
  if (new Set(profileKeys).size !== profileKeys.length) {
    return invalidPolicy(
      "A RightsPolicy cannot contain competing SourceProfiles for the same scope and category.",
    );
  }
  if (!sourceProfiles.some((profile) => profile.scope === "WORKSPACE")) {
    return invalidPolicy(
      "A RightsPolicy requires at least one Workspace SourceProfile.",
    );
  }

  const normalized: Omit<RightsPolicyV1, "contentHash"> = {
    schemaVersion: "rights-policy.v1",
    policyId: policyText(input.policyId, "RightsPolicy id"),
    policyVersion: policyVersion(
      input.policyVersion,
      "RightsPolicy version",
    ),
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: Object.freeze(sourceProfiles),
    decisionPriority: Object.freeze([
      "EXPLICIT_BLOCK",
      "HUMAN_ASSET_VERSION",
      "CHANNEL",
      "WORKSPACE",
    ]),
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: policyText(
      input.publishedBy,
      "RightsPolicy publishedBy",
    ),
    publishedAt: policyInstant(
      input.publishedAt,
      "RightsPolicy publishedAt",
    ),
  };
  return deepFreeze({
    ...normalized,
    contentHash: hash(policyPayload(normalized)),
  });
}

function assertPolicyIntegrity(policy: RightsPolicyV1): RightsPolicyV1 {
  const { contentHash, ...payload } = policy;
  const normalized = publishRightsPolicyV1(payload);
  if (normalized.contentHash !== contentHash) {
    return invalidPolicy(
      "RightsPolicy contentHash does not match its immutable content.",
    );
  }
  return normalized;
}

function humanDecisionPayload(
  decision: Omit<HumanRightsDecisionV1, "contentHash">,
): CanonicalValue {
  return decision as unknown as CanonicalValue;
}

export function recordHumanRightsDecisionV1(
  input: Omit<HumanRightsDecisionV1, "contentHash">,
): HumanRightsDecisionV1 {
  if (
    input.schemaVersion !== "human-rights-decision.v1" ||
    !rightsUsePurposes.includes(input.usePurpose) ||
    !rightsDecisions.includes(input.decision)
  ) {
    return invalidDecision("Human RightsDecision enums are invalid.");
  }
  const evidenceIds = uniqueSortedStrings(
    input.evidenceIds,
    "Human RightsDecision evidenceIds",
    MAX_EVIDENCE,
  );
  if (input.decision === "ALLOW" && evidenceIds.length === 0) {
    return invalidDecision(
      "A human ALLOW requires item-level evidence.",
    );
  }
  const validFrom = instant(
    input.validFrom,
    "Human RightsDecision validFrom",
  );
  const validUntil = input.validUntil === null
    ? null
    : instant(
        input.validUntil,
        "Human RightsDecision validUntil",
      );
  const decidedAt = instant(
    input.decidedAt,
    "Human RightsDecision decidedAt",
  );
  if (
    (validUntil !== null && validUntil <= validFrom) ||
    decidedAt > validFrom
  ) {
    return invalidDecision(
      "Human RightsDecision validity bounds are inconsistent.",
    );
  }
  const normalized: Omit<
    HumanRightsDecisionV1,
    "contentHash"
  > = {
    schemaVersion: "human-rights-decision.v1",
    decisionId: text(input.decisionId, "Human RightsDecision id"),
    decisionVersion: version(
      input.decisionVersion,
      "Human RightsDecision version",
    ),
    assetVersionId: text(
      input.assetVersionId,
      "Human RightsDecision assetVersionId",
    ),
    workspaceId: text(
      input.workspaceId,
      "Human RightsDecision workspaceId",
    ),
    channelProfileId: input.channelProfileId === null
      ? null
      : text(
          input.channelProfileId,
          "Human RightsDecision channelProfileId",
        ),
    usePurpose: input.usePurpose,
    useContext: normalizeRightsUseContextV1(input.useContext),
    decision: input.decision,
    evidenceIds,
    restrictions: normalizeRestrictions(input.restrictions),
    decidedBy: text(
      input.decidedBy,
      "Human RightsDecision decidedBy",
    ),
    decidedAt,
    validFrom,
    validUntil,
  };
  return deepFreeze({
    ...normalized,
    contentHash: hash(humanDecisionPayload(normalized)),
  });
}

function assertHumanDecisionIntegrity(
  decision: HumanRightsDecisionV1,
): HumanRightsDecisionV1 {
  const { contentHash, ...payload } = decision;
  const normalized = recordHumanRightsDecisionV1(payload);
  if (normalized.contentHash !== contentHash) {
    return invalidDecision(
      "Human RightsDecision contentHash does not match its immutable content.",
    );
  }
  return normalized;
}

function normalizeEvidence(
  input: RightsEvidenceV1,
): RightsEvidenceV1 {
  if (!rightsEvidenceStatuses.includes(input.status)) {
    return invalidDecision("Rights evidence status is invalid.");
  }
  const evidenceObjectKey = text(
    input.evidenceObjectKey,
    "Rights evidence objectKey",
    MAX_OBJECT_KEY_LENGTH,
  );
  if (
    evidenceObjectKey.includes("://") ||
    evidenceObjectKey.includes("?") ||
    evidenceObjectKey.includes("#")
  ) {
    return invalidDecision(
      "Rights evidence must use a private stable object key, not a URL or signed reference.",
    );
  }
  const verifiedAt = input.verifiedAt === null
    ? null
    : instant(input.verifiedAt, "Rights evidence verifiedAt");
  if (input.status === "VERIFIED" && verifiedAt === null) {
    return invalidDecision(
      "Verified Rights evidence requires verifiedAt.",
    );
  }
  const validFrom = instant(
    input.validFrom,
    "Rights evidence validFrom",
  );
  const validUntil = input.validUntil === null
    ? null
    : instant(input.validUntil, "Rights evidence validUntil");
  if (
    (validUntil !== null && validUntil <= validFrom) ||
    (verifiedAt !== null && verifiedAt > validFrom)
  ) {
    return invalidDecision(
      "Rights evidence validity bounds are inconsistent.",
    );
  }
  return deepFreeze({
    evidenceId: text(input.evidenceId, "Rights evidence id"),
    assetVersionId: text(
      input.assetVersionId,
      "Rights evidence assetVersionId",
    ),
    evidenceKind: text(
      input.evidenceKind,
      "Rights evidence kind",
      128,
    ),
    contentHash: sha256(
      input.contentHash,
      "Rights evidence contentHash",
    ),
    evidenceObjectKey,
    status: input.status,
    verifiedAt,
    validFrom,
    validUntil,
  });
}

function isActive(
  validFrom: string,
  validUntil: string | null,
  at: string,
): boolean {
  return validFrom <= at &&
    (validUntil === null || at < validUntil);
}

function severity(decision: RightsDecisionValue): number {
  switch (decision) {
    case "ALLOW":
      return 0;
    case "REVIEW":
      return 1;
    case "BLOCK":
      return 2;
  }
}

function moreRestrictive(
  current: RightsDecisionValue,
  candidate: RightsDecisionValue,
): RightsDecisionValue {
  return severity(candidate) > severity(current)
    ? candidate
    : current;
}

function provenanceStatus(
  provenance: AssetProvenance,
  field: RightsProvenanceField,
): AssetProvenanceValueStatus {
  return provenance[field].status;
}

export function normalizeRightsUseContextV1(
  input: RightsUseContextV1,
): RightsUseContextV1 {
  if (typeof input.attributionApplied !== "boolean") {
    return invalidDecision(
      "Rights use attributionApplied must be boolean.",
    );
  }
  const platform = text(
    input.platform,
    "Rights use platform",
    128,
  );
  const territory = text(
    input.territory,
    "Rights use territory",
    128,
  );
  if (
    !/^[A-Z0-9][A-Z0-9_.-]{0,127}$/u.test(platform) ||
    !/^[A-Z0-9][A-Z0-9_.-]{0,127}$/u.test(territory)
  ) {
    return invalidDecision(
      "Rights use platform and territory must be canonical codes.",
    );
  }
  return Object.freeze({
    platform,
    territory,
    transformations: uniqueSortedStrings(
      input.transformations,
      "Rights use transformations",
      32,
    ),
    attributionApplied: input.attributionApplied,
  });
}

function restrictionsAreSatisfied(
  restrictions: readonly RightsRestriction[],
  context: RightsUseContextV1,
): boolean {
  const allowedTransformations = new Set(
    restrictions
      .filter((restriction) =>
        restriction.key === "TRANSFORMATION_ALLOWED",
      )
      .map((restriction) => restriction.value),
  );
  return restrictions.every((restriction) => {
    switch (restriction.key) {
      case "PLATFORM":
        return restriction.value === context.platform;
      case "TERRITORY":
        return restriction.value === context.territory;
      case "ATTRIBUTION_REQUIRED":
        return context.attributionApplied;
      case "TRANSFORMATION_ALLOWED":
        return true;
      default:
        return false;
    }
  }) &&
    (allowedTransformations.size === 0 ||
      context.transformations.every((transformation) =>
        allowedTransformations.has(transformation),
      ));
}

function addReason(
  reasons: RightsReason[],
  code: RightsReasonCode,
): void {
  if (!reasons.some((reason) => reason.code === code)) {
    reasons.push(Object.freeze({
      code,
      explanation: explanationByCode[code],
    }));
  }
}

function mergeRestrictions(
  ...groups: readonly (readonly RightsRestriction[])[]
): readonly RightsRestriction[] {
  const byIdentity = new Map<string, RightsRestriction>();
  for (const group of groups) {
    for (const restriction of group) {
      const normalized = normalizeRestrictions([restriction])[0];
      if (normalized !== undefined) {
        byIdentity.set(
          `${normalized.key}\u0000${normalized.value}`,
          normalized,
        );
      }
    }
  }
  return Object.freeze(
    [...byIdentity.values()].sort((left, right) =>
      compareCanonicalText(left.key, right.key) ||
      compareCanonicalText(left.value, right.value),
    ),
  );
}

function minimumValidUntil(
  values: readonly (string | null)[],
): string | null {
  const finite = values.filter(
    (value): value is string => value !== null,
  );
  return finite.length === 0
    ? null
    : finite.sort(compareCanonicalText)[0] ?? null;
}

function decisionPayload(
  decision: Omit<RightsDecisionV1, "decisionHash">,
): CanonicalValue {
  return decision as unknown as CanonicalValue;
}

function assertDecisionIntegrity(
  decision: RightsDecisionV1,
): void {
  const { decisionHash, ...payload } = decision;
  if (hash(decisionPayload(payload)) !== decisionHash) {
    return invalidDecision(
      "RightsDecision hash does not match its immutable content.",
    );
  }
}

function safeDecisionClone(value: unknown, field: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) return invalidDecision(`${field} must not be sparse.`);
    return value.map((child, index) => safeDecisionClone(child, `${field}[${index}]`));
  }
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return invalidDecision(`${field} must be a plain object.`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const clone: Record<string, unknown> = {};
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (!("value" in descriptor)) return invalidDecision(`${field}.${key} must not be an accessor.`);
    clone[key] = safeDecisionClone(descriptor.value, `${field}.${key}`);
  }
  return clone;
}

/** Strict, immutable parser for persisted RightsDecision evidence. */
export function rehydrateRightsDecisionV1(value: unknown): RightsDecisionV1 {
  const clone = safeDecisionClone(value, "RightsDecision");
  if (clone === null || typeof clone !== "object" || Array.isArray(clone)) return invalidDecision("RightsDecision must be an object.");
  const root = clone as Record<string, unknown>;
  const keys = Object.keys(root).sort();
  const expected = ["schemaVersion", "decisionId", "assetId", "assetVersionId", "assetSha256", "workspaceId", "channelProfileId", "usePurpose", "useContext", "decision", "reasons", "policyId", "policyVersion", "policyHash", "provenanceSnapshot", "sourceProfileRefs", "evidenceIds", "evidenceRefs", "parentDecisionIds", "parentDecisionRefs", "restrictions", "decidedByType", "decidedById", "humanDecisionRef", "evaluatedAt", "validFrom", "validUntil", "decisionHash"].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) return invalidDecision("RightsDecision contains unknown or missing properties.");
  const record = (entry: unknown, field: string, fields: readonly string[]): Record<string, unknown> => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry) || Object.getPrototypeOf(entry) !== Object.prototype) return invalidDecision(`${field} must be a plain object.`);
    const entryKeys = Object.keys(entry).sort();
    const expectedKeys = [...fields].sort();
    if (entryKeys.length !== expectedKeys.length || entryKeys.some((key, index) => key !== expectedKeys[index])) return invalidDecision(`${field} contains unknown or missing properties.`);
    return entry as Record<string, unknown>;
  };
  const ordered = <T>(items: readonly T[], identity: (item: T) => string, field: string): readonly T[] => {
    if (items.some((item, index) => index > 0 && identity(items[index - 1]!) >= identity(item))) return invalidDecision(`${field} must be unique and canonically ordered.`);
    return items;
  };
  if (root.schemaVersion !== "rights-decision.v1" || !rightsUsePurposes.includes(root.usePurpose as RightsUsePurpose) || !rightsDecisions.includes(root.decision as RightsDecisionValue)) return invalidDecision("RightsDecision enums are invalid.");
  const rawUseContext = record(root.useContext, "RightsDecision useContext", ["platform", "territory", "transformations", "attributionApplied"]);
  const useContext = normalizeRightsUseContextV1(rawUseContext as unknown as RightsUseContextV1);
  if (canonical(rawUseContext as CanonicalValue) !== canonical(useContext as unknown as CanonicalValue)) return invalidDecision("RightsDecision useContext is not canonical.");
  if (!Array.isArray(root.reasons) || root.reasons.length > rightsReasonCodes.length || Object.keys(root.reasons).length !== root.reasons.length) return invalidDecision("RightsDecision reasons must be bounded and non-sparse.");
  const reasons = root.reasons.map((entry, index) => { const item = record(entry, `RightsDecision reasons[${index}]`, ["code", "explanation"]); const code = item.code as RightsReasonCode; if (!rightsReasonCodes.includes(code) || item.explanation !== explanationByCode[code]) return invalidDecision("RightsDecision reason is invalid."); return Object.freeze({ code, explanation: explanationByCode[code] }); });
  ordered(reasons, (item) => item.code, "RightsDecision reasons");
  const provenance = record(root.provenanceSnapshot, "RightsDecision provenanceSnapshot", rightsProvenanceFields);
  const provenanceSnapshot = Object.freeze(Object.fromEntries(rightsProvenanceFields.map((field) => { const status = provenance[field]; if (status !== "KNOWN" && status !== "UNKNOWN" && status !== "NOT_APPLICABLE" && status !== "UNVERIFIED") return invalidDecision("RightsDecision provenance status is invalid."); return [field, status]; }))) as RightsDecisionV1["provenanceSnapshot"];
  const normalizeArray = <T>(raw: unknown, field: string, maximum: number, map: (entry: unknown, index: number) => T): readonly T[] => {
    if (!Array.isArray(raw) || raw.length > maximum || Object.keys(raw).length !== raw.length) return invalidDecision(`${field} must be bounded and non-sparse.`);
    return raw.map(map);
  };
  const sourceProfileRefs = normalizeArray(root.sourceProfileRefs, "RightsDecision sourceProfileRefs", MAX_SOURCE_PROFILES, (entry, index) => { const item = record(entry, `RightsDecision sourceProfileRefs[${index}]`, ["profileId", "profileVersion", "profileHash", "scope"]); const scope = item.scope as RightsProfileScope; if (!rightsProfileScopes.includes(scope)) return invalidDecision("RightsDecision source-profile scope is invalid."); return Object.freeze({ profileId: text(item.profileId, "RightsDecision profileId"), profileVersion: version(item.profileVersion, "RightsDecision profileVersion"), profileHash: sha256(item.profileHash, "RightsDecision profileHash"), scope }); });
  ordered(sourceProfileRefs, (item) => `${item.scope}\u0000${item.profileId}\u0000${item.profileVersion}`, "RightsDecision sourceProfileRefs");
  const evidenceIds = uniqueSortedStrings(root.evidenceIds as readonly string[], "RightsDecision evidenceIds", MAX_EVIDENCE);
  if (canonical(root.evidenceIds as CanonicalValue) !== canonical(evidenceIds as unknown as CanonicalValue)) return invalidDecision("RightsDecision evidenceIds are not canonical.");
  const evidenceRefs = normalizeArray(root.evidenceRefs, "RightsDecision evidenceRefs", MAX_EVIDENCE, (entry, index) => { const item = record(entry, `RightsDecision evidenceRefs[${index}]`, ["evidenceId", "evidenceKind", "contentHash", "status", "verifiedAt", "validFrom", "validUntil"]); const status = item.status as RightsEvidenceStatus; if (!rightsEvidenceStatuses.includes(status)) return invalidDecision("RightsDecision evidence status is invalid."); const verifiedAt = item.verifiedAt === null ? null : instant(item.verifiedAt, "RightsDecision evidence verifiedAt"); const validFrom = instant(item.validFrom, "RightsDecision evidence validFrom"); const validUntil = item.validUntil === null ? null : instant(item.validUntil, "RightsDecision evidence validUntil"); if ((status === "VERIFIED" && verifiedAt === null) || (validUntil !== null && validUntil <= validFrom) || (verifiedAt !== null && verifiedAt > validFrom)) return invalidDecision("RightsDecision evidence validity is invalid."); return Object.freeze({ evidenceId: text(item.evidenceId, "RightsDecision evidenceId", 128), evidenceKind: text(item.evidenceKind, "RightsDecision evidenceKind", 128), contentHash: sha256(item.contentHash, "RightsDecision evidence hash"), status, verifiedAt, validFrom, validUntil }); });
  ordered(evidenceRefs, (item) => item.evidenceId, "RightsDecision evidenceRefs");
  if (canonical(evidenceIds as unknown as CanonicalValue) !== canonical(evidenceRefs.map((item) => item.evidenceId) as unknown as CanonicalValue)) return invalidDecision("RightsDecision evidence ids and refs must match.");
  const parentDecisionIds = uniqueSortedStrings(root.parentDecisionIds as readonly string[], "RightsDecision parentDecisionIds", MAX_EVIDENCE);
  if (canonical(root.parentDecisionIds as CanonicalValue) !== canonical(parentDecisionIds as unknown as CanonicalValue)) return invalidDecision("RightsDecision parentDecisionIds are not canonical.");
  const parentDecisionRefs = normalizeArray(root.parentDecisionRefs, "RightsDecision parentDecisionRefs", MAX_EVIDENCE, (entry, index) => { const item = record(entry, `RightsDecision parentDecisionRefs[${index}]`, ["decisionId", "decisionHash"]); return Object.freeze({ decisionId: text(item.decisionId, "RightsDecision parentDecisionId", 128), decisionHash: sha256(item.decisionHash, "RightsDecision parentDecisionHash") }); });
  ordered(parentDecisionRefs, (item) => item.decisionId, "RightsDecision parentDecisionRefs");
  if (canonical(parentDecisionIds as unknown as CanonicalValue) !== canonical(parentDecisionRefs.map((item) => item.decisionId) as unknown as CanonicalValue)) return invalidDecision("RightsDecision parent ids and refs must match.");
  const restrictions = normalizeRestrictions(root.restrictions as readonly RightsRestriction[]);
  if (canonical(root.restrictions as CanonicalValue) !== canonical(restrictions as unknown as CanonicalValue)) return invalidDecision("RightsDecision restrictions are not canonical.");
  const decidedByType = root.decidedByType;
  if (decidedByType !== "POLICY" && decidedByType !== "HUMAN") return invalidDecision("RightsDecision decidedByType is invalid.");
  const humanDecisionRef = root.humanDecisionRef === null ? null : (() => { const item = record(root.humanDecisionRef, "RightsDecision humanDecisionRef", ["decisionId", "decisionVersion", "decisionHash"]); return Object.freeze({ decisionId: text(item.decisionId, "RightsDecision human decisionId"), decisionVersion: version(item.decisionVersion, "RightsDecision human decisionVersion"), decisionHash: sha256(item.decisionHash, "RightsDecision human decisionHash") }); })();
  if ((decidedByType === "HUMAN") !== (humanDecisionRef !== null)) return invalidDecision("RightsDecision human decision evidence is incoherent.");
  const evaluatedAt = instant(root.evaluatedAt, "RightsDecision evaluatedAt");
  const validFrom = instant(root.validFrom, "RightsDecision validFrom");
  const validUntil = root.validUntil === null ? null : instant(root.validUntil, "RightsDecision validUntil");
  if (validFrom > evaluatedAt || (validUntil !== null && validUntil <= validFrom)) return invalidDecision("RightsDecision validity is incoherent.");
  const decision: RightsDecisionV1 = {
    schemaVersion: "rights-decision.v1", decisionId: text(root.decisionId, "RightsDecision decisionId"), assetId: text(root.assetId, "RightsDecision assetId"), assetVersionId: text(root.assetVersionId, "RightsDecision assetVersionId"), assetSha256: sha256(root.assetSha256, "RightsDecision assetSha256"), workspaceId: text(root.workspaceId, "RightsDecision workspaceId"), channelProfileId: root.channelProfileId === null ? null : text(root.channelProfileId, "RightsDecision channelProfileId"), usePurpose: root.usePurpose as RightsUsePurpose, useContext, decision: root.decision as RightsDecisionValue, reasons: Object.freeze(reasons), policyId: text(root.policyId, "RightsDecision policyId"), policyVersion: version(root.policyVersion, "RightsDecision policyVersion"), policyHash: sha256(root.policyHash, "RightsDecision policyHash"), provenanceSnapshot, sourceProfileRefs: Object.freeze(sourceProfileRefs), evidenceIds, evidenceRefs: Object.freeze(evidenceRefs), parentDecisionIds, parentDecisionRefs: Object.freeze(parentDecisionRefs), restrictions, decidedByType, decidedById: text(root.decidedById, "RightsDecision decidedById"), humanDecisionRef, evaluatedAt, validFrom, validUntil, decisionHash: sha256(root.decisionHash, "RightsDecision decisionHash"),
  };
  assertDecisionIntegrity(decision);
  return deepFreeze(decision);
}

export function evaluateAssetRightsV1(
  input: EvaluateAssetRightsV1Input,
): RightsDecisionV1 {
  if (
    !rightsSourceCategories.includes(input.sourceCategory) ||
    !rightsUsePurposes.includes(input.context.usePurpose) ||
    !Array.isArray(input.evidence) ||
    input.evidence.length > MAX_EVIDENCE ||
    !Array.isArray(input.parentDecisions)
  ) {
    return invalidDecision("Rights evaluation input is invalid.");
  }
  const policy = assertPolicyIntegrity(input.policy);
  const evaluatedAt = instant(
    input.context.evaluatedAt,
    "Rights evaluation evaluatedAt",
  );
  const assetVersionId = text(
    input.assetVersionId,
    "Rights evaluation assetVersionId",
  );
  const decisionId = text(
    input.decisionId,
    "Rights evaluation decisionId",
  );
  const workspaceId = text(
    input.context.workspaceId,
    "Rights evaluation workspaceId",
  );
  const channelProfileId = input.context.channelProfileId === null
    ? null
    : text(
        input.context.channelProfileId,
        "Rights evaluation channelProfileId",
      );
  const useContext = normalizeRightsUseContextV1(input.context.useContext);
  if (
    policy.workspaceId !== workspaceId ||
    input.asset.workspaceId !== workspaceId
  ) {
    return invalidDecision(
      "Rights evaluation cannot cross Workspace boundaries.",
    );
  }
  if (policy.publishedAt > evaluatedAt) {
    return invalidDecision(
      "RightsPolicy cannot be evaluated before publication.",
    );
  }

  const workspaceProfile = policy.sourceProfiles.find(
    (profile) =>
      profile.profileId === input.workspaceSourceProfileId &&
      profile.scope === "WORKSPACE",
  );
  if (
    workspaceProfile === undefined ||
    workspaceProfile.sourceCategory !== input.sourceCategory
  ) {
    return invalidDecision(
      "A matching Workspace SourceProfile is required.",
    );
  }
  let channelProfile: RightsSourceProfileV1 | null = null;
  if (input.channelSourceProfileId !== null) {
    channelProfile = policy.sourceProfiles.find(
      (profile) =>
        profile.profileId === input.channelSourceProfileId &&
        profile.scope === "CHANNEL",
    ) ?? null;
    if (
      channelProfile === null ||
      channelProfile.sourceCategory !== input.sourceCategory ||
      channelProfile.channelProfileId !== channelProfileId
    ) {
      return invalidDecision(
        "The Channel SourceProfile does not match the evaluation context.",
      );
    }
  }

  const normalizedEvidence = input.evidence.map(normalizeEvidence);
  const evidenceIds = normalizedEvidence.map(
    (evidence) => evidence.evidenceId,
  );
  if (
    new Set(evidenceIds).size !== evidenceIds.length ||
    normalizedEvidence.some(
      (evidence) => evidence.assetVersionId !== assetVersionId,
    )
  ) {
    return invalidDecision(
      "Rights evidence must be unique and bound to the exact AssetVersion.",
    );
  }

  let humanDecision: HumanRightsDecisionV1 | null = null;
  if (input.humanDecision !== null) {
    humanDecision = assertHumanDecisionIntegrity(
      input.humanDecision,
    );
    if (
      humanDecision.assetVersionId !== assetVersionId ||
      humanDecision.workspaceId !== workspaceId ||
      humanDecision.channelProfileId !== channelProfileId ||
      humanDecision.usePurpose !== input.context.usePurpose ||
      canonical(
        humanDecision.useContext as unknown as CanonicalValue,
      ) !== canonical(useContext as unknown as CanonicalValue)
    ) {
      return invalidDecision(
        "Human RightsDecision must match the exact AssetVersion and context.",
      );
    }
    if (
      humanDecision.evidenceIds.some(
        (evidenceId) => !evidenceIds.includes(evidenceId),
      )
    ) {
      return invalidDecision(
        "Human RightsDecision references unavailable evidence.",
      );
    }
  }

  const reasons: RightsReason[] = [];
  addReason(reasons, "RIGHTS_WORKSPACE_RULE_APPLIED");
  let decision = workspaceProfile.defaultDecision;
  let explicitBlock = decision === "BLOCK";
  let humanApplied = false;

  if (channelProfile !== null) {
    if (
      severity(channelProfile.defaultDecision) >=
      severity(workspaceProfile.defaultDecision)
    ) {
      decision = channelProfile.defaultDecision;
      addReason(reasons, "RIGHTS_CHANNEL_RULE_APPLIED");
    } else {
      addReason(
        reasons,
        "RIGHTS_CHANNEL_CANNOT_RELAX_WORKSPACE",
      );
    }
    explicitBlock ||= channelProfile.defaultDecision === "BLOCK";
  }

  for (const parent of input.parentDecisions) {
    assertDecisionIntegrity(parent);
    if (
      parent.workspaceId !== workspaceId ||
      parent.channelProfileId !== channelProfileId ||
      parent.usePurpose !== input.context.usePurpose
    ) {
      return invalidDecision(
        "Parent RightsDecisions must match the derivative context.",
      );
    }
    if (!isActive(parent.validFrom, parent.validUntil, evaluatedAt)) {
      decision = "BLOCK";
      explicitBlock = true;
      addReason(reasons, "RIGHTS_EXPIRED");
      addReason(reasons, "RIGHTS_PARENT_NOT_ALLOWED");
    } else if (parent.decision !== "ALLOW") {
      decision = moreRestrictive(decision, parent.decision);
      explicitBlock ||= parent.decision === "BLOCK";
      addReason(reasons, "RIGHTS_PARENT_NOT_ALLOWED");
    }
  }

  if (humanDecision !== null) {
    if (
      !isActive(
        humanDecision.validFrom,
        humanDecision.validUntil,
        evaluatedAt,
      )
    ) {
      decision = "BLOCK";
      explicitBlock = true;
      addReason(reasons, "RIGHTS_EXPIRED");
    } else if (humanDecision.decision === "BLOCK") {
      decision = "BLOCK";
      explicitBlock = true;
      humanApplied = true;
      addReason(reasons, "RIGHTS_HUMAN_DECISION_APPLIED");
    } else if (!explicitBlock) {
      decision = humanDecision.decision;
      humanApplied = true;
      addReason(reasons, "RIGHTS_HUMAN_DECISION_APPLIED");
    }
  }

  if (
    !isActive(
      workspaceProfile.validFrom,
      workspaceProfile.validUntil,
      evaluatedAt,
    ) ||
    (channelProfile !== null &&
      !isActive(
        channelProfile.validFrom,
        channelProfile.validUntil,
        evaluatedAt,
      ))
  ) {
    decision = "BLOCK";
    explicitBlock = true;
    addReason(reasons, "RIGHTS_EXPIRED");
  }

  const profiles = channelProfile === null
    ? [workspaceProfile]
    : [workspaceProfile, channelProfile];
  const requiredProvenanceFields = new Set(
    profiles.flatMap((profile) =>
      [...profile.requiredProvenanceFields],
    ),
  );
  for (const field of rightsProvenanceFields) {
    const status = provenanceStatus(input.asset.provenance, field);
    if (status === "UNKNOWN") {
      decision = moreRestrictive(decision, "REVIEW");
      addReason(reasons, "RIGHTS_PROVENANCE_UNKNOWN");
    } else if (status === "UNVERIFIED") {
      decision = moreRestrictive(decision, "REVIEW");
      addReason(reasons, "RIGHTS_PROVENANCE_UNVERIFIED");
    } else if (
      status === "NOT_APPLICABLE" &&
      requiredProvenanceFields.has(field)
    ) {
      decision = moreRestrictive(decision, "REVIEW");
      addReason(
        reasons,
        "RIGHTS_PROVENANCE_NOT_APPLICABLE",
      );
    }
  }

  const requiredEvidenceKinds = new Set(
    profiles.flatMap((profile) =>
      [...profile.requiredEvidenceKinds],
    ),
  );
  for (const evidenceKind of requiredEvidenceKinds) {
    const candidates = normalizedEvidence.filter(
      (evidence) => evidence.evidenceKind === evidenceKind,
    );
    if (candidates.length === 0) {
      decision = moreRestrictive(decision, "REVIEW");
      addReason(reasons, "RIGHTS_PROOF_MISSING");
      continue;
    }
    for (const evidence of candidates) {
      switch (evidence.status) {
        case "WITHDRAWN":
          decision = "BLOCK";
          explicitBlock = true;
          addReason(reasons, "RIGHTS_PROOF_WITHDRAWN");
          break;
        case "SUPERSEDED":
          decision = moreRestrictive(decision, "REVIEW");
          addReason(reasons, "RIGHTS_PROOF_SUPERSEDED");
          break;
        case "UNVERIFIED":
          decision = moreRestrictive(decision, "REVIEW");
          addReason(reasons, "RIGHTS_PROOF_UNVERIFIED");
          break;
        case "VERIFIED":
          if (
            !isActive(
              evidence.validFrom,
              evidence.validUntil,
              evaluatedAt,
            )
          ) {
            decision = "BLOCK";
            explicitBlock = true;
            addReason(reasons, "RIGHTS_EXPIRED");
          }
          break;
      }
    }
  }

  const restrictions = mergeRestrictions(
    workspaceProfile.restrictions,
    channelProfile?.restrictions ?? [],
    humanDecision?.restrictions ?? [],
    ...input.parentDecisions.map((parent) => parent.restrictions),
  );
  if (!restrictionsAreSatisfied(restrictions, useContext)) {
    decision = moreRestrictive(decision, "REVIEW");
    addReason(reasons, "RIGHTS_RESTRICTION_UNSATISFIED");
  }

  if (
    rightsHumanReviewCategories.includes(
      input.sourceCategory as RightsHumanReviewCategory,
    ) &&
    !humanApplied &&
    !explicitBlock
  ) {
    decision = moreRestrictive(decision, "REVIEW");
    addReason(reasons, "RIGHTS_HUMAN_REVIEW_REQUIRED");
  }
  if (explicitBlock) {
    decision = "BLOCK";
    addReason(reasons, "RIGHTS_EXPLICIT_BLOCK");
  }
  if (decision === "ALLOW") {
    addReason(reasons, "RIGHTS_ALLOWED");
  } else if (
    decision === "REVIEW" &&
    !reasons.some(
      (reason) =>
        reason.code === "RIGHTS_HUMAN_REVIEW_REQUIRED",
    )
  ) {
    addReason(reasons, "RIGHTS_HUMAN_REVIEW_REQUIRED");
  }

  const validUntil = minimumValidUntil([
    workspaceProfile.validUntil,
    channelProfile?.validUntil ?? null,
    humanApplied ? humanDecision?.validUntil ?? null : null,
    ...normalizedEvidence
      .filter((evidence) =>
        requiredEvidenceKinds.has(evidence.evidenceKind),
      )
      .map((evidence) => evidence.validUntil),
    ...input.parentDecisions.map((parent) => parent.validUntil),
  ]);
  const sourceProfileRefs = Object.freeze(
    profiles.map((profile) => Object.freeze({
      profileId: profile.profileId,
      profileVersion: profile.profileVersion,
      profileHash: profile.contentHash,
      scope: profile.scope,
    })).sort((left, right) => {
      const leftIdentity = `${left.scope}\u0000${left.profileId}\u0000${left.profileVersion}`;
      const rightIdentity = `${right.scope}\u0000${right.profileId}\u0000${right.profileVersion}`;
      return leftIdentity < rightIdentity ? -1 : leftIdentity > rightIdentity ? 1 : 0;
    }),
  );
  const humanDecisionRef = humanApplied && humanDecision !== null
    ? Object.freeze({
        decisionId: humanDecision.decisionId,
        decisionVersion: humanDecision.decisionVersion,
        decisionHash: humanDecision.contentHash,
      })
    : null;
  const provenanceSnapshot = Object.freeze(
    Object.fromEntries(
      rightsProvenanceFields.map((field) => [
        field,
        provenanceStatus(input.asset.provenance, field),
      ]),
    ),
  ) as Readonly<
    Record<RightsProvenanceField, AssetProvenanceValueStatus>
  >;
  const evidenceRefs = Object.freeze(
    normalizedEvidence
      .map((item) => Object.freeze({
        evidenceId: item.evidenceId,
        evidenceKind: item.evidenceKind,
        contentHash: item.contentHash,
        status: item.status,
        verifiedAt: item.verifiedAt,
        validFrom: item.validFrom,
        validUntil: item.validUntil,
      }))
      .sort((left, right) =>
        compareCanonicalText(left.evidenceId, right.evidenceId),
      ),
  );
  const parentDecisionRefs = Object.freeze(
    input.parentDecisions
      .map((parent) => Object.freeze({
        decisionId: parent.decisionId,
        decisionHash: parent.decisionHash,
      }))
      .sort((left, right) =>
        compareCanonicalText(left.decisionId, right.decisionId),
      ),
  );
  const normalized: Omit<RightsDecisionV1, "decisionHash"> = {
    schemaVersion: "rights-decision.v1",
    decisionId,
    assetId: input.asset.id,
    assetVersionId,
    assetSha256: input.asset.metadata.sha256,
    workspaceId,
    channelProfileId,
    usePurpose: input.context.usePurpose,
    useContext,
    decision,
    reasons: Object.freeze([...reasons].sort((left, right) =>
      left.code < right.code ? -1 : left.code > right.code ? 1 : 0,
    )),
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    policyHash: policy.contentHash,
    provenanceSnapshot,
    sourceProfileRefs,
    evidenceIds: Object.freeze(
      [...evidenceIds].sort((left, right) =>
        compareCanonicalText(left, right),
      ),
    ),
    evidenceRefs,
    parentDecisionIds: Object.freeze(
      input.parentDecisions
        .map((parent) => parent.decisionId)
        .sort(compareCanonicalText),
    ),
    parentDecisionRefs,
    restrictions,
    decidedByType: humanApplied ? "HUMAN" : "POLICY",
    decidedById: humanApplied && humanDecision !== null
      ? humanDecision.decidedBy
      : policy.policyId,
    humanDecisionRef,
    evaluatedAt,
    validFrom: evaluatedAt,
    validUntil,
  };
  return deepFreeze({
    ...normalized,
    decisionHash: hash(decisionPayload(normalized)),
  });
}

export function assertRightsDecisionAllowsUse(
  input: AssertRightsDecisionAllowsUseInput,
): void {
  assertDecisionIntegrity(input.decision);
  const at = instant(input.at, "Rights eligibility instant");
  if (
    input.decision.assetVersionId !== input.assetVersionId ||
    input.decision.workspaceId !== input.workspaceId ||
    input.decision.channelProfileId !== input.channelProfileId ||
    input.decision.usePurpose !== input.usePurpose
  ) {
    return notEligible(
      "RightsDecision does not cover the exact AssetVersion and use context.",
    );
  }
  const useContext = normalizeRightsUseContextV1(input.useContext);
  if (
    canonical(
      input.decision.useContext as unknown as CanonicalValue,
    ) !== canonical(useContext as unknown as CanonicalValue)
  ) {
    return notEligible(
      "RightsDecision does not cover the exact requested rights restrictions.",
    );
  }
  if (
    input.decision.decision !== "ALLOW" ||
    !isActive(
      input.decision.validFrom,
      input.decision.validUntil,
      at,
    )
  ) {
    return notEligible(
      "A currently valid ALLOW RightsDecision is required.",
    );
  }
}
