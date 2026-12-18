import assert from "node:assert/strict";
import test from "node:test";

import {
  assertRightsDecisionAllowsUse,
  createAsset,
  DomainError,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  recordHumanRightsDecisionV1,
  rehydrateRightsDecisionV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type Asset,
  type HumanRightsDecisionV1,
  type RightsDecisionValue,
  type RightsEvidenceStatus,
  type RightsEvidenceV1,
  type RightsPolicyV1,
  type RightsProfileScope,
  type RightsRestriction,
  type RightsSourceCategory,
  type RightsSourceProfileV1,
  type RightsUseContextV1,
  type RightsUsePurpose,
} from "../src/index.js";

const workspaceId = "70000000-0000-4000-8000-000000000001";
const channelProfileId = "70000000-0000-4000-8000-000000000002";
const assetVersionId = "70000000-0000-4000-8000-000000000003";
const evaluatedAt = "2026-08-03T10:00:00.000Z";

function asset(
  provenanceOverride: Partial<Asset["provenance"]> = {},
  id = "70000000-0000-4000-8000-000000000004",
): Asset {
  return createAsset({
    id,
    workspaceId,
    assetType: "IMAGE",
    title: "licensed-library-image",
    metadata: {
      objectKey: `workspaces/${workspaceId}/assets/${id}/original`,
      mimeType: "image/png",
      sizeBytes: 48_044,
      sha256: "a".repeat(64),
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Validated library item" },
      sourceUrl: {
        status: "KNOWN",
        value: "https://assets.example.test/library/item",
      },
      sourceIdentifier: { status: "KNOWN", value: "item-123" },
      occurredAt: {
        status: "KNOWN",
        value: new Date("2026-08-01T10:00:00.000Z"),
      },
      author: { status: "KNOWN", value: "Example creator" },
      ...provenanceOverride,
    },
    createdAt: new Date("2026-08-02T10:00:00.000Z"),
  });
}

function sourceProfile(
  sourceCategory: RightsSourceCategory,
  defaultDecision: RightsDecisionValue,
  options: Readonly<{
    scope?: RightsProfileScope;
    channelId?: string | null;
    restrictions?: readonly RightsRestriction[];
    version?: string;
    profileId?: string;
  }> = {},
): RightsSourceProfileV1 {
  const scope = options.scope ?? "WORKSPACE";
  return validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId:
      options.profileId ??
      `profile-${scope.toLowerCase()}-${sourceCategory.toLowerCase()}`,
    profileVersion: options.version ?? "1.0.0",
    workspaceId,
    scope,
    channelProfileId:
      scope === "CHANNEL"
        ? options.channelId ?? channelProfileId
        : null,
    sourceCategory,
    status: "VALIDATED",
    defaultDecision,
    requiredEvidenceKinds:
      defaultDecision === "BLOCK" ? [] : ["LICENSE_MANIFEST"],
    requiredProvenanceFields: [
      "source",
      "sourceIdentifier",
      "occurredAt",
      "author",
    ],
    restrictions: options.restrictions ?? [],
    validatedBy: "rights-owner",
    validatedAt: "2026-08-01T08:00:00.000Z",
    validFrom: "2026-08-01T09:00:00.000Z",
    validUntil: null,
  });
}

function policy(
  sourceProfiles: readonly RightsSourceProfileV1[],
  version = "1.0.0",
): RightsPolicyV1 {
  return publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "rights-policy-mvp",
    policyVersion: version,
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles,
    decisionPriority: [
      "EXPLICIT_BLOCK",
      "HUMAN_ASSET_VERSION",
      "CHANNEL",
      "WORKSPACE",
    ],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-02T18:00:00.000Z",
  });
}

function evidence(
  status: RightsEvidenceStatus = "VERIFIED",
  overrides: Partial<RightsEvidenceV1> = {},
): RightsEvidenceV1 {
  return {
    evidenceId: "evidence-license-manifest",
    assetVersionId,
    evidenceKind: "LICENSE_MANIFEST",
    contentHash: "b".repeat(64),
    evidenceObjectKey:
      `workspaces/${workspaceId}/rights/evidence-license-manifest`,
    status,
    verifiedAt:
      status === "VERIFIED"
        ? "2026-08-01T08:00:00.000Z"
        : null,
    validFrom: "2026-08-01T09:00:00.000Z",
    validUntil: null,
    ...overrides,
  };
}

function humanDecision(
  decision: RightsDecisionValue,
  purpose: RightsUsePurpose = "SEARCH",
  overrides: Partial<HumanRightsDecisionV1> = {},
): HumanRightsDecisionV1 {
  return recordHumanRightsDecisionV1({
    schemaVersion: "human-rights-decision.v1",
    decisionId: "human-decision-asset-version",
    decisionVersion: "1.0.0",
    assetVersionId,
    workspaceId,
    channelProfileId,
    usePurpose: purpose,
    useContext: {
      platform: "YOUTUBE",
      territory: "EU",
      transformations: [],
      attributionApplied: true,
    },
    decision,
    evidenceIds:
      decision === "ALLOW" ? ["evidence-license-manifest"] : [],
    restrictions: [],
    decidedBy: "rights-owner",
    decidedAt: "2026-08-02T19:00:00.000Z",
    validFrom: "2026-08-02T19:00:00.000Z",
    validUntil: null,
    ...overrides,
  });
}

function evaluate(
  rightsPolicy: RightsPolicyV1,
  sourceCategory: RightsSourceCategory,
  options: Readonly<{
    asset?: Asset;
    evidence?: readonly RightsEvidenceV1[];
    humanDecision?: HumanRightsDecisionV1 | null;
    parents?: readonly ReturnType<typeof evaluateAssetRightsV1>[];
    purpose?: RightsUsePurpose;
    workspaceProfileId?: string;
    channelProfileId?: string | null;
    decisionId?: string;
    versionId?: string;
    evaluatedAt?: string;
    useContext?: Partial<RightsUseContextV1>;
  }> = {},
) {
  const workspaceProfile = rightsPolicy.sourceProfiles.find(
    (profile) =>
      profile.scope === "WORKSPACE" &&
      profile.sourceCategory === sourceCategory,
  );
  assert.ok(workspaceProfile);
  return evaluateAssetRightsV1({
    decisionId: options.decisionId ?? "rights-decision-current",
    assetVersionId: options.versionId ?? assetVersionId,
    asset: options.asset ?? asset(),
    sourceCategory,
    policy: rightsPolicy,
    workspaceSourceProfileId:
      options.workspaceProfileId ?? workspaceProfile.profileId,
    channelSourceProfileId: options.channelProfileId ?? null,
    evidence: options.evidence ?? [evidence()],
    humanDecision: options.humanDecision ?? null,
    parentDecisions: options.parents ?? [],
    context: {
      workspaceId,
      channelProfileId,
      usePurpose: options.purpose ?? "SEARCH",
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
        ...options.useContext,
      },
      evaluatedAt: options.evaluatedAt ?? evaluatedAt,
    },
  });
}

test("publishes an immutable versioned policy and produces a deterministic explainable ALLOW", () => {
  const profile = sourceProfile("LICENSED_LIBRARY", "ALLOW", {
    restrictions: [{ key: "PLATFORM", value: "YOUTUBE" }],
  });
  const rightsPolicy = policy([profile]);
  const first = evaluate(rightsPolicy, "LICENSED_LIBRARY");
  const second = evaluate(rightsPolicy, "LICENSED_LIBRARY");

  assert.equal(first.decision, "ALLOW");
  assert.equal(first.policyVersion, "1.0.0");
  assert.equal(first.decisionHash, second.decisionHash);
  assert.deepEqual(first.provenanceSnapshot, {
    source: "KNOWN",
    sourceUrl: "KNOWN",
    sourceIdentifier: "KNOWN",
    occurredAt: "KNOWN",
    author: "KNOWN",
  });
  assert.deepEqual(first.evidenceRefs, [{
    evidenceId: "evidence-license-manifest",
    evidenceKind: "LICENSE_MANIFEST",
    contentHash: "b".repeat(64),
    status: "VERIFIED",
    verifiedAt: "2026-08-01T08:00:00.000Z",
    validFrom: "2026-08-01T09:00:00.000Z",
    validUntil: null,
  }]);
  assert.deepEqual(first.reasons.map((reason) => reason.code), [
    "RIGHTS_ALLOWED",
    "RIGHTS_WORKSPACE_RULE_APPLIED",
  ]);
  assert.deepEqual(first.restrictions, [
    { key: "PLATFORM", value: "YOUTUBE" },
  ]);
  assert.ok(Object.isFrozen(rightsPolicy));
  assert.ok(Object.isFrozen(rightsPolicy.sourceProfiles));
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.reasons));
  assert.ok(Object.isFrozen(first.reasons[0]));

  const priorHash = first.decisionHash;
  const versionTwo = policy([
    sourceProfile("LICENSED_LIBRARY", "ALLOW", {
      version: "2.0.0",
      restrictions: [
        { key: "PLATFORM", value: "YOUTUBE" },
        { key: "TERRITORY", value: "EU" },
      ],
    }),
  ], "2.0.0");
  const newer = evaluate(versionTwo, "LICENSED_LIBRARY");

  assert.notEqual(newer.policyHash, first.policyHash);
  assert.notEqual(newer.decisionHash, priorHash);
  assert.equal(first.decisionHash, priorHash);
  assert.deepEqual(first.restrictions, [
    { key: "PLATFORM", value: "YOUTUBE" },
  ]);

  const changedProof = evaluate(rightsPolicy, "LICENSED_LIBRARY", {
    evidence: [evidence("VERIFIED", {
      contentHash: "c".repeat(64),
    })],
  });
  assert.notEqual(changedProof.decisionHash, first.decisionHash);
});

test("rehydrates only complete, canonical RightsDecision evidence without mutating the source", () => {
  const rightsPolicy = policy([sourceProfile("LICENSED_LIBRARY", "ALLOW")]);
  const decision = evaluate(rightsPolicy, "LICENSED_LIBRARY");
  const input = structuredClone(decision);
  const rehydrated = rehydrateRightsDecisionV1(input);
  assert.deepEqual(rehydrated, decision);
  assert.deepEqual(input, decision);
  assert.ok(Object.isFrozen(rehydrated));

  const corruptions: readonly ((value: Record<string, unknown>) => void)[] = [
    (value) => { (value.useContext as Record<string, unknown>).foreign = true; },
    (value) => { (value.reasons as unknown[]).push({ code: "RIGHTS_ALLOWED", explanation: "forged" }); },
    (value) => { (value.provenanceSnapshot as Record<string, unknown>).source = "FORGED"; },
    (value) => { (value.sourceProfileRefs as unknown[]).push({ profileId: "z", profileVersion: "1.0.0", profileHash: "0".repeat(64), scope: "WORKSPACE" }); },
    (value) => { (value.evidenceIds as unknown[]).push("evidence-license-manifest"); },
    (value) => { (value.parentDecisionRefs as unknown[]).push({ decisionId: "parent", decisionHash: "0".repeat(64) }); },
    (value) => { value.humanDecisionRef = { decisionId: "human", decisionVersion: "1.0.0", decisionHash: "0".repeat(64) }; },
  ];
  for (const corrupt of corruptions) {
    const altered = structuredClone(decision) as unknown as Record<string, unknown>;
    corrupt(altered);
    assert.throws(
      () => rehydrateRightsDecisionV1(altered),
      (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_DECISION_INVALID",
    );
  }
  const accessor = structuredClone(decision) as unknown as Record<string, unknown>;
  Object.defineProperty(accessor, "decisionId", { enumerable: true, get: () => "forged" });
  assert.throws(() => rehydrateRightsDecisionV1(accessor), (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_DECISION_INVALID");
});

test("uses lexical order for hash-bearing rights collections across JSON rehydration", () => {
  const workspaceProfile = sourceProfile("LICENSED_LIBRARY", "ALLOW", { profileId: "Profile-Z" });
  const channelProfile = sourceProfile("LICENSED_LIBRARY", "ALLOW", { scope: "CHANNEL", channelId: channelProfileId, profileId: "profile-Ä" });
  const rightsPolicy = policy([channelProfile, workspaceProfile]);
  const parentA = evaluate(rightsPolicy, "LICENSED_LIBRARY", { decisionId: "Parent-9", versionId: "parent-version-9", asset: asset({}, "parent-asset-9"), evidence: [evidence("VERIFIED", { assetVersionId: "parent-version-9" })], channelProfileId: channelProfile.profileId });
  const parentB = evaluate(rightsPolicy, "LICENSED_LIBRARY", { decisionId: "parent-a", versionId: "parent-version-a", asset: asset({}, "parent-asset-a"), evidence: [evidence("VERIFIED", { assetVersionId: "parent-version-a" })], channelProfileId: channelProfile.profileId });
  const evidenceRefs = [
    evidence("VERIFIED", { evidenceId: "Évidence-2", contentHash: "c".repeat(64) }),
    evidence("VERIFIED", { evidenceId: "evidence-A", evidenceKind: "LICENSE_RECEIPT", contentHash: "d".repeat(64) }),
  ];
  const first = evaluate(rightsPolicy, "LICENSED_LIBRARY", { evidence: [...evidenceRefs].reverse(), parents: [parentB, parentA], channelProfileId: channelProfile.profileId });
  const second = evaluate(rightsPolicy, "LICENSED_LIBRARY", { evidence: evidenceRefs, parents: [parentA, parentB], channelProfileId: channelProfile.profileId });
  assert.deepEqual(first, second);
  assert.equal(rehydrateRightsDecisionV1(JSON.parse(JSON.stringify(first))).decisionHash, first.decisionHash);
  assert.equal(first.sourceProfileRefs.length, 2);
  assert.equal(first.evidenceRefs.length, 2);
  assert.equal(first.parentDecisionRefs.length, 2);
});

test("blocks explicitly forbidden sources and never lets a human ALLOW override BLOCK", () => {
  const profile = sourceProfile(
    "THIRD_PARTY_CREATOR_VIDEO",
    "BLOCK",
  );
  const rightsPolicy = policy([profile]);
  const attemptedOverride = humanDecision("ALLOW");
  const decision = evaluate(
    rightsPolicy,
    "THIRD_PARTY_CREATOR_VIDEO",
    { humanDecision: attemptedOverride },
  );

  assert.equal(decision.decision, "BLOCK");
  assert.ok(decision.reasons.some(
    (reason) => reason.code === "RIGHTS_EXPLICIT_BLOCK",
  ));
  assert.throws(
    () => assertRightsDecisionAllowsUse({
      decision,
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: "SEARCH",
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      at: evaluatedAt,
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_NOT_ELIGIBLE",
  );
});

test("forces every legally sensitive MVP category through human REVIEW", () => {
  for (const sourceCategory of rightsHumanReviewCategories) {
    assert.throws(
      () => sourceProfile(sourceCategory, "ALLOW"),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "RIGHTS_SOURCE_PROFILE_INVALID",
    );

    const profile = sourceProfile(sourceCategory, "REVIEW");
    const decision = evaluate(policy([profile]), sourceCategory);
    assert.equal(decision.decision, "REVIEW", sourceCategory);
    assert.ok(decision.reasons.some(
      (reason) =>
        reason.code === "RIGHTS_HUMAN_REVIEW_REQUIRED",
    ));
  }
});

test("allows a forced-review category only through an exact versioned human decision with proof", () => {
  const profile = sourceProfile("PUBLIC_DOMAIN", "REVIEW");
  const rightsPolicy = policy([profile]);
  const decision = evaluate(rightsPolicy, "PUBLIC_DOMAIN", {
    humanDecision: humanDecision("ALLOW"),
  });

  assert.equal(decision.decision, "ALLOW");
  assert.equal(decision.decidedByType, "HUMAN");
  assert.equal(decision.humanDecisionRef?.decisionVersion, "1.0.0");
  assert.ok(decision.reasons.some(
    (reason) => reason.code === "RIGHTS_HUMAN_DECISION_APPLIED",
  ));
});

test("never ALLOWs unknown or unverified provenance, even with a human decision", () => {
  const profile = sourceProfile("PUBLIC_DOMAIN", "REVIEW");
  const rightsPolicy = policy([profile]);
  const unknown = evaluate(rightsPolicy, "PUBLIC_DOMAIN", {
    asset: asset({ author: { status: "UNKNOWN", value: null } }),
    humanDecision: humanDecision("ALLOW"),
  });
  const unverified = evaluate(rightsPolicy, "PUBLIC_DOMAIN", {
    asset: asset({
      sourceIdentifier: {
        status: "UNVERIFIED",
        value: "declared-item",
      },
    }),
    humanDecision: humanDecision("ALLOW"),
  });

  assert.equal(unknown.decision, "REVIEW");
  assert.equal(unverified.decision, "REVIEW");
  assert.ok(unknown.reasons.some(
    (reason) => reason.code === "RIGHTS_PROVENANCE_UNKNOWN",
  ));
  assert.ok(unverified.reasons.some(
    (reason) => reason.code === "RIGHTS_PROVENANCE_UNVERIFIED",
  ));
});

test("fails closed for missing, unverified, superseded, withdrawn, and expired proof", () => {
  const profile = sourceProfile("LICENSED_LIBRARY", "ALLOW");
  const rightsPolicy = policy([profile]);
  const cases: readonly [
    string,
    readonly RightsEvidenceV1[],
    RightsDecisionValue,
    string,
  ][] = [
    ["missing", [], "REVIEW", "RIGHTS_PROOF_MISSING"],
    [
      "unverified",
      [evidence("UNVERIFIED")],
      "REVIEW",
      "RIGHTS_PROOF_UNVERIFIED",
    ],
    [
      "superseded",
      [evidence("SUPERSEDED")],
      "REVIEW",
      "RIGHTS_PROOF_SUPERSEDED",
    ],
    [
      "withdrawn",
      [evidence("WITHDRAWN")],
      "BLOCK",
      "RIGHTS_PROOF_WITHDRAWN",
    ],
    [
      "expired",
      [evidence("VERIFIED", {
        validUntil: "2026-08-02T09:00:00.000Z",
      })],
      "BLOCK",
      "RIGHTS_EXPIRED",
    ],
  ];

  for (const [name, proof, expected, reasonCode] of cases) {
    const decision = evaluate(rightsPolicy, "LICENSED_LIBRARY", {
      evidence: proof,
      decisionId: `rights-decision-${name}`,
    });
    assert.equal(decision.decision, expected, name);
    assert.ok(decision.reasons.some(
      (reason) => reason.code === reasonCode,
    ), name);
  }
});

test("applies BLOCK > human > Channel > Workspace and prevents Channel relaxation", () => {
  const workspaceAllow = sourceProfile(
    "LICENSED_LIBRARY",
    "ALLOW",
    {
      restrictions: [{ key: "PLATFORM", value: "YOUTUBE" }],
    },
  );
  const channelReview = sourceProfile(
    "LICENSED_LIBRARY",
    "REVIEW",
    {
      scope: "CHANNEL",
      restrictions: [
        { key: "ATTRIBUTION_REQUIRED", value: "true" },
      ],
    },
  );
  const restrictivePolicy = policy([workspaceAllow, channelReview]);
  const restricted = evaluate(
    restrictivePolicy,
    "LICENSED_LIBRARY",
    { channelProfileId: channelReview.profileId },
  );
  assert.equal(restricted.decision, "REVIEW");
  assert.deepEqual(restricted.restrictions, [
    { key: "ATTRIBUTION_REQUIRED", value: "true" },
    { key: "PLATFORM", value: "YOUTUBE" },
  ]);

  const workspaceReview = sourceProfile(
    "LICENSED_LIBRARY",
    "REVIEW",
  );
  const channelAllow = sourceProfile(
    "LICENSED_LIBRARY",
    "ALLOW",
    { scope: "CHANNEL" },
  );
  const permissivePolicy = policy([workspaceReview, channelAllow]);
  const ignored = evaluate(permissivePolicy, "LICENSED_LIBRARY", {
    channelProfileId: channelAllow.profileId,
  });
  assert.equal(ignored.decision, "REVIEW");
  assert.ok(ignored.reasons.some(
    (reason) =>
      reason.code === "RIGHTS_CHANNEL_CANNOT_RELAX_WORKSPACE",
  ));

  const humanAllowed = evaluate(
    permissivePolicy,
    "LICENSED_LIBRARY",
    {
      channelProfileId: channelAllow.profileId,
      humanDecision: humanDecision("ALLOW"),
    },
  );
  assert.equal(humanAllowed.decision, "ALLOW");
  assert.equal(humanAllowed.decidedByType, "HUMAN");

  const unsatisfiedRestriction = evaluate(
    restrictivePolicy,
    "LICENSED_LIBRARY",
    {
      channelProfileId: channelReview.profileId,
      humanDecision: humanDecision("ALLOW", "SEARCH", {
        useContext: {
          platform: "YOUTUBE",
          territory: "EU",
          transformations: [],
          attributionApplied: false,
        },
      }),
      useContext: { attributionApplied: false },
    },
  );
  assert.equal(unsatisfiedRestriction.decision, "REVIEW");
  assert.ok(unsatisfiedRestriction.reasons.some(
    (reason) =>
      reason.code === "RIGHTS_RESTRICTION_UNSATISFIED",
  ));
});

test("rejects cross-Workspace and mismatched human scopes", () => {
  const rightsPolicy = policy([
    sourceProfile("LICENSED_LIBRARY", "ALLOW"),
  ]);
  const foreignAsset = createAsset({
    ...asset(),
    workspaceId: "foreign-workspace",
  });

  assert.throws(
    () => evaluate(rightsPolicy, "LICENSED_LIBRARY", {
      asset: foreignAsset,
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID",
  );
  assert.throws(
    () => evaluate(rightsPolicy, "LICENSED_LIBRARY", {
      humanDecision: humanDecision("ALLOW", "PUBLICATION"),
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID",
  );
  assert.throws(
    () => evaluate(rightsPolicy, "LICENSED_LIBRARY", {
      humanDecision: humanDecision("ALLOW", "SEARCH", {
        useContext: {
          platform: "VIMEO",
          territory: "EU",
          transformations: [],
          attributionApplied: true,
        },
      }),
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID",
  );
});

test("derivatives retain all parent restrictions and cannot wash a parent REVIEW or BLOCK", () => {
  const allowProfile = sourceProfile("LICENSED_LIBRARY", "ALLOW", {
    restrictions: [{ key: "PLATFORM", value: "YOUTUBE" }],
  });
  const allowPolicy = policy([allowProfile]);
  const parentAllow = evaluate(allowPolicy, "LICENSED_LIBRARY", {
    decisionId: "rights-decision-parent-allow",
  });
  const childAllowed = evaluate(allowPolicy, "LICENSED_LIBRARY", {
    asset: asset({}, "70000000-0000-4000-8000-000000000099"),
    versionId: "70000000-0000-4000-8000-000000000098",
    evidence: [evidence("VERIFIED", {
      assetVersionId:
        "70000000-0000-4000-8000-000000000098",
    })],
    parents: [parentAllow],
    decisionId: "rights-decision-child-allow",
  });
  assert.equal(childAllowed.decision, "ALLOW");
  assert.deepEqual(childAllowed.restrictions, parentAllow.restrictions);
  assert.deepEqual(childAllowed.parentDecisionIds, [
    "rights-decision-parent-allow",
  ]);
  assert.deepEqual(childAllowed.parentDecisionRefs, [{
    decisionId: "rights-decision-parent-allow",
    decisionHash: parentAllow.decisionHash,
  }]);

  const reviewPolicy = policy([
    sourceProfile("LICENSED_LIBRARY", "REVIEW"),
  ]);
  const parentReview = evaluate(reviewPolicy, "LICENSED_LIBRARY", {
    decisionId: "rights-decision-parent-review",
  });
  const childBlockedFromAllow = evaluate(allowPolicy, "LICENSED_LIBRARY", {
    parents: [parentReview],
    decisionId: "rights-decision-child-review",
  });
  assert.equal(childBlockedFromAllow.decision, "REVIEW");
  assert.ok(childBlockedFromAllow.reasons.some(
    (reason) => reason.code === "RIGHTS_PARENT_NOT_ALLOWED",
  ));
});

test("requires a fresh exact ALLOW for search, RenderPlan freeze, thumbnail composition, and publication", () => {
  const rightsPolicy = policy([
    sourceProfile("LICENSED_LIBRARY", "ALLOW"),
  ]);

  for (const purpose of [
    "SEARCH",
    "RENDER_PLAN_FREEZE",
    "THUMBNAIL_COMPOSITION",
    "PUBLICATION",
  ] as const) {
    const decision = evaluate(rightsPolicy, "LICENSED_LIBRARY", {
      purpose,
      decisionId: `rights-decision-${purpose.toLowerCase()}`,
    });
    assert.doesNotThrow(() => assertRightsDecisionAllowsUse({
      decision,
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: purpose,
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      at: evaluatedAt,
    }));
  }

  const freezeDecision = evaluate(
    rightsPolicy,
    "LICENSED_LIBRARY",
    { purpose: "RENDER_PLAN_FREEZE" },
  );
  assert.throws(
    () => assertRightsDecisionAllowsUse({
      decision: freezeDecision,
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: "PUBLICATION",
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      at: evaluatedAt,
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_NOT_ELIGIBLE",
  );

  const searchDecision = evaluate(
    rightsPolicy,
    "LICENSED_LIBRARY",
  );
  assert.throws(
    () => assertRightsDecisionAllowsUse({
      decision: searchDecision,
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: "SEARCH",
      useContext: {
        platform: "VIMEO",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      at: evaluatedAt,
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_NOT_ELIGIBLE",
  );

  const expiring = evaluate(rightsPolicy, "LICENSED_LIBRARY", {
    evidence: [evidence("VERIFIED", {
      validUntil: "2026-08-04T10:00:00.000Z",
    })],
  });
  assert.throws(
    () => assertRightsDecisionAllowsUse({
      decision: expiring,
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: "SEARCH",
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      at: "2026-08-04T10:00:00.000Z",
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_NOT_ELIGIBLE",
  );
});

test("binds thumbnail composition to the complete exact Rights authority", () => {
  const rightsPolicy = policy([
    sourceProfile("LICENSED_LIBRARY", "ALLOW"),
  ]);
  const thumbnail = evaluate(rightsPolicy, "LICENSED_LIBRARY", {
    purpose: "THUMBNAIL_COMPOSITION",
    decisionId: "rights-decision-thumbnail-composition",
    useContext: { transformations: ["CROP"] },
  });
  const persisted = structuredClone(thumbnail);
  const rehydrated = rehydrateRightsDecisionV1(persisted);
  assert.equal(rehydrated.decisionHash, thumbnail.decisionHash);
  assert.doesNotThrow(() => assertRightsDecisionAllowsUse({
    decision: rehydrated,
    assetVersionId,
    workspaceId,
    channelProfileId,
    usePurpose: "THUMBNAIL_COMPOSITION",
    useContext: { platform: "YOUTUBE", territory: "EU", transformations: ["CROP"], attributionApplied: true },
    at: evaluatedAt,
  }));

  for (const mismatch of [
    { workspaceId: "other-workspace" },
    { channelProfileId: "other-channel" },
    { assetVersionId: "other-asset-version" },
    { usePurpose: "PUBLICATION" as const },
    { useContext: { platform: "VIMEO", territory: "EU", transformations: ["CROP"], attributionApplied: true } },
    { useContext: { platform: "YOUTUBE", territory: "US", transformations: ["CROP"], attributionApplied: true } },
    { useContext: { platform: "YOUTUBE", territory: "EU", transformations: [], attributionApplied: true } },
    { useContext: { platform: "YOUTUBE", territory: "EU", transformations: ["CROP"], attributionApplied: false } },
  ] as const) {
    assert.throws(() => assertRightsDecisionAllowsUse({
      decision: rehydrated,
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose: "THUMBNAIL_COMPOSITION",
      useContext: { platform: "YOUTUBE", territory: "EU", transformations: ["CROP"], attributionApplied: true },
      at: evaluatedAt,
      ...mismatch,
    }), (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE");
  }

  const forgedSha = structuredClone(persisted) as unknown as { assetSha256: string };
  forgedSha.assetSha256 = "f".repeat(64);
  assert.throws(() => rehydrateRightsDecisionV1(forgedSha), (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_DECISION_INVALID");

  const expiring = evaluate(rightsPolicy, "LICENSED_LIBRARY", {
    purpose: "THUMBNAIL_COMPOSITION",
    useContext: { transformations: ["CROP"] },
    evidence: [evidence("VERIFIED", { validUntil: "2026-08-04T10:00:00.000Z" })],
  });
  assert.throws(() => assertRightsDecisionAllowsUse({ decision: expiring, assetVersionId, workspaceId, channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext: { platform: "YOUTUBE", territory: "EU", transformations: ["CROP"], attributionApplied: true }, at: "2026-08-04T10:00:00.000Z" }), (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE");
});

test("applies every existing restriction to thumbnail composition without defaults", () => {
  const restrictions: readonly RightsRestriction[] = [
    { key: "PLATFORM", value: "YOUTUBE" },
    { key: "TERRITORY", value: "EU" },
    { key: "ATTRIBUTION_REQUIRED", value: "true" },
    { key: "TRANSFORMATION_ALLOWED", value: "CROP" },
  ];
  const rightsPolicy = policy([sourceProfile("LICENSED_LIBRARY", "ALLOW", { restrictions })]);
  const allowed = evaluate(rightsPolicy, "LICENSED_LIBRARY", { purpose: "THUMBNAIL_COMPOSITION", useContext: { transformations: ["CROP"] } });
  assert.equal(allowed.decision, "ALLOW");
  for (const useContext of [
    { platform: "VIMEO" },
    { territory: "US" },
    { attributionApplied: false },
    { transformations: ["RESIZE"] },
  ] as const) {
    const decision = evaluate(rightsPolicy, "LICENSED_LIBRARY", { purpose: "THUMBNAIL_COMPOSITION", useContext });
    assert.equal(decision.decision, "REVIEW");
    assert.ok(decision.reasons.some((reason) => reason.code === "RIGHTS_RESTRICTION_UNSATISFIED"));
  }
});

test("rejects mutable or sensitive proof payloads instead of retaining them", () => {
  const rightsPolicy = policy([
    sourceProfile("LICENSED_LIBRARY", "ALLOW"),
  ]);
  assert.throws(
    () => evaluate(rightsPolicy, "LICENSED_LIBRARY", {
      evidence: [evidence("VERIFIED", {
        evidenceObjectKey:
          "https://storage.example.test/proof?token=secret",
      })],
    }),
    (error: unknown) =>
      error instanceof DomainError &&
      error.code === "RIGHTS_DECISION_INVALID",
  );
});
