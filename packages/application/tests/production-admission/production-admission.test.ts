import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";

import {
  createAsset,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  type Asset,
  type AssetIngestionDecisionV1,
  type RightsDecisionV1,
  type RightsUsePurpose,
} from "@mediapilot/domain";

import {
  BootstrapPreS11Production,
  ProductionAdmission,
  ProductionAdmissionError,
  type AssetCatalogVersionV1,
  type ProductionAdmissionAuthoritySnapshot,
  type ProductionAdmissionReadinessSnapshot,
  type ProductionAdmissionReasonCode,
} from "../../src/index.js";

const workspaceId = "92000000-0000-4000-8000-000000000001";
const channelProfileId = "92000000-0000-4000-8000-000000000002";
const receiptId = "92000000-0000-4000-8000-000000000003";
const strategyVersionId = "92000000-0000-4000-8000-000000000004";
const templateVersionId = "92000000-0000-4000-8000-000000000005";
const now = "2026-09-03T12:00:00.000Z";
const bytes = Buffer.from("eligible-image-bytes", "utf8");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const rightsUseContext = Object.freeze({
  platform: "YOUTUBE",
  territory: "EU",
  transformations: Object.freeze(["CROP", "RESIZE"]),
  attributionApplied: true,
});

function authority(
  overrides: Partial<ProductionAdmissionAuthoritySnapshot> = {},
): ProductionAdmissionAuthoritySnapshot {
  return {
    kickoffReceiptId: receiptId,
    workspaceId,
    channelProfileId,
    strategyVersionId,
    templateVersionId,
    channelStatus: "ACTIVE",
    currentStrategyVersionId: strategyVersionId,
    currentTemplateVersionId: templateVersionId,
    strategyStatus: "PUBLISHED",
    templateStatus: "PUBLISHED",
    exactPublishedWorkflowCount: 1,
    exactPublishedScriptPromptCount: 1,
    presentationProfiles: [{
      workspaceId,
      channelProfileId,
      status: "PUBLISHED",
      rightsUseContext,
    }],
    ...overrides,
  };
}

function asset(content: Uint8Array = bytes): Asset {
  const contentSha256 = createHash("sha256").update(content).digest("hex");
  return createAsset({
    id: "eligible-image",
    workspaceId,
    assetType: "IMAGE",
    title: "Eligible image",
    metadata: {
      objectKey: `workspaces/${workspaceId}/assets/eligible-image/version-1/original.png`,
      mimeType: "image/png",
      sizeBytes: content.byteLength,
      sha256: contentSha256,
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Direct upload" },
      sourceUrl: { status: "NOT_APPLICABLE", value: null },
      sourceIdentifier: { status: "KNOWN", value: "upload-1" },
      occurredAt: { status: "KNOWN", value: new Date("2026-09-01T10:00:00.000Z") },
      author: { status: "KNOWN", value: "Rights owner" },
    },
    createdAt: new Date("2026-09-01T10:00:00.000Z"),
  });
}

function right(
  candidate: Asset,
  usePurpose: RightsUsePurpose,
  options: Readonly<{
    evaluatedAt?: string;
    validUntil?: string | null;
    targetChannelProfileId?: string;
    useContext?: typeof rightsUseContext;
  }> = {},
): RightsDecisionV1 {
  const evaluatedAt = options.evaluatedAt ?? "2026-09-01T12:00:00.000Z";
  const validUntil = options.validUntil ?? null;
  const sourceProfile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: `profile-${usePurpose.toLowerCase()}`,
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: "ALLOW",
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2026-09-01T09:00:00.000Z",
    validFrom: evaluatedAt,
    validUntil,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: `policy-${usePurpose.toLowerCase()}`,
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [sourceProfile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-09-01T09:30:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `right-${usePurpose.toLowerCase()}`,
    assetVersionId: "version-1",
    asset: candidate,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: sourceProfile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `evidence-${usePurpose.toLowerCase()}`,
      assetVersionId: "version-1",
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "9".repeat(64),
      evidenceObjectKey: `workspaces/${workspaceId}/rights/${usePurpose.toLowerCase()}`,
      status: "VERIFIED",
      verifiedAt: evaluatedAt,
      validFrom: evaluatedAt,
      validUntil,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId: options.targetChannelProfileId ?? channelProfileId,
      usePurpose,
      useContext: options.useContext ?? rightsUseContext,
      evaluatedAt,
    },
  });
}

function ingestion(candidate: Asset): AssetIngestionDecisionV1 {
  return {
    schemaVersion: "asset-ingestion-decision.v1",
    ingestionId: "ingestion-1",
    assetVersionId: "version-1",
    workspaceId,
    assetType: "IMAGE",
    status: "APPROVED",
    usable: true,
    reasons: [],
    sha256: candidate.metadata.sha256,
    sizeBytes: candidate.metadata.sizeBytes,
    detectedMimeType: candidate.metadata.mimeType,
    quarantineObjectKey: `workspaces/${workspaceId}/quarantine/ingestion-1`,
    destinationObjectKey: candidate.metadata.objectKey,
    binaryIdentity: candidate.metadata.sha256,
    policyRef: { policyId: "ingestion", policyVersion: "1.0.0", policyHash: "3".repeat(64) },
    sourceProfileRef: { profileId: "upload", profileVersion: "1.0.0", profileHash: "4".repeat(64) },
    sourceEvidence: { scheme: "https", host: "upload.example.test", port: 443, pathHash: "5".repeat(64) },
    redirectEvidence: [],
    inspectorVersion: "inspector@1.0.0",
    rightsDecisionId: "right-search",
    evaluatedAt: "2026-09-01T12:00:00.000Z",
    decisionHash: "6".repeat(64),
  };
}

function catalog(
  overrides: Partial<AssetCatalogVersionV1> = {},
  candidate = asset(),
): AssetCatalogVersionV1 {
  return {
    assetVersionId: "version-1",
    asset: candidate,
    tags: ["eligible"],
    entities: [],
    provenanceComplete: true,
    ingestionDecision: ingestion(candidate),
    rightsDecisions: [
      right(candidate, "SEARCH"),
      right(candidate, "RENDER_PLAN_FREEZE"),
      right(candidate, "THUMBNAIL_COMPOSITION"),
    ],
    derivative: null,
    ...overrides,
  };
}

function harness(input: Readonly<{
  authority?: ProductionAdmissionAuthoritySnapshot | null;
  versions?: readonly AssetCatalogVersionV1[];
  exact?: AssetCatalogVersionV1 | null;
  readiness?: ProductionAdmissionReadinessSnapshot | Error;
  authorityFailure?: boolean;
  catalogFailure?: boolean;
  storageFailure?: boolean;
  storedBytes?: Uint8Array;
  clock?: () => Date;
}> = {}) {
  const version = input.exact ?? catalog();
  const expected = version.asset.metadata;
  const admission = new ProductionAdmission(
    {
      async load() {
        if (input.authorityFailure) throw new Error("raw database payload");
        return input.authority === undefined ? authority() : input.authority;
      },
    },
    {
      async listKnownVersions() {
        if (input.catalogFailure) throw new Error("malformed database row");
        return input.versions ?? [version];
      },
      async findExactProvisionedVersion() {
        if (input.catalogFailure) throw new Error("ambiguous database evidence");
        return input.exact === undefined ? version : input.exact;
      },
    },
    {
      async head(objectKey) {
        if (input.storageFailure) throw new Error("secret provider payload");
        return {
          exists: true as const,
          object: {
            objectKey,
            mimeType: expected.mimeType,
            sizeBytes: expected.sizeBytes,
            sha256: expected.sha256,
            metadata: {
              "artifact-id": version.assetVersionId,
              "generation-key": `original-${version.assetVersionId}`,
              sha256: expected.sha256,
            },
          },
        };
      },
      async download() {
        if (input.storageFailure) throw new Error("secret provider payload");
        return Readable.from(input.storedBytes ?? bytes);
      },
    },
    {
      async inspect() {
        if (input.readiness instanceof Error) throw input.readiness;
        return input.readiness ?? {
          ready: true,
          dependencies: [
            { name: "postgresql-authorities", ready: true },
            { name: "object-storage", ready: true },
            { name: "openai", ready: true },
            { name: "google-tts", ready: true },
          ],
        };
      },
    },
    {
      rightsUseContext,
      maximumCatalogVersions: 20,
      requiredReadinessDependencies: [
        "postgresql-authorities",
        "object-storage",
        "openai",
        "google-tts",
      ],
      workflow: {
        definitionId: "00000000-0000-4000-8000-000000000714",
        key: "youtube-longform",
        version: 2,
        contentHash: "a".repeat(64),
        graph: {},
      },
      scriptPrompt: { key: "script.youtube-long.fr", version: 6 },
    },
    input.clock ?? (() => new Date(now)),
  );
  return { admission, version };
}

async function reasons(
  admission: ProductionAdmission,
): Promise<readonly ProductionAdmissionReasonCode[]> {
  const result = await admission.evaluate({ kickoffReceiptId: receiptId });
  assert.equal(result.decision, "BLOCK");
  assert.ok(result.reasons.length > 0 && result.reasons.length <= 32);
  assert.equal(JSON.stringify(result).includes("secret provider payload"), false);
  return result.reasons.map((reason) => reason.code);
}

test("A: admits one readable image with exact ingestion, three ALLOW rights, profile and readiness", async () => {
  const result = await harness().admission.evaluate({ kickoffReceiptId: receiptId });
  assert.deepEqual(result, {
    decision: "ALLOW",
    workspaceId,
    channelProfileId,
    admittedAssetVersionId: "version-1",
    evaluatedAt: now,
    reasons: [],
  });
});

test("B: blocks a 100% TEMPLATE_ONLY catalog", async () => {
  assert.deepEqual(await reasons(harness({ versions: [] }).admission), [
    "ADMISSION_TEMPLATE_ONLY_NOT_ALLOWED",
  ]);
});

test("C: blocks when no real image is eligible or readable", async () => {
  const logo = catalog({ asset: createAsset({ ...asset(), assetType: "LOGO" }) });
  assert.ok((await reasons(harness({ versions: [logo], exact: logo }).admission)).includes("ADMISSION_ELIGIBLE_IMAGE_MISSING"));
  const invalidIngestion = catalog({ ingestionDecision: null });
  assert.ok((await reasons(harness({ versions: [invalidIngestion], exact: invalidIngestion }).admission)).includes("ADMISSION_IMAGE_INGESTION_INVALID"));
  assert.ok((await reasons(harness({ storageFailure: true }).admission)).includes("ADMISSION_IMAGE_STORAGE_UNREADABLE"));
  assert.ok((await reasons(harness({ storedBytes: Buffer.alloc(bytes.length, 1) }).admission)).includes("ADMISSION_IMAGE_STORAGE_IDENTITY_MISMATCH"));
  const wrongNamespace = catalog({
    asset: createAsset({
      ...asset(),
      metadata: {
        ...asset().metadata,
        objectKey: `workspaces/${workspaceId}/assets/another-asset/version-1/original.png`,
      },
    }),
  });
  assert.ok((await reasons(harness({ exact: wrongNamespace }).admission)).includes("ADMISSION_ELIGIBLE_IMAGE_MISSING"));
});

for (const [label, purpose] of [
  ["D: missing SEARCH", "SEARCH"],
  ["E: missing RENDER_PLAN_FREEZE", "RENDER_PLAN_FREEZE"],
  ["F: missing THUMBNAIL_COMPOSITION", "THUMBNAIL_COMPOSITION"],
] as const) {
  test(`${label} right blocks admission`, async () => {
    const version = catalog();
    const exact = catalog({ rightsDecisions: version.rightsDecisions.filter((item) => item.usePurpose !== purpose) });
    assert.ok((await reasons(harness({ versions: [exact], exact }).admission)).includes("ADMISSION_ASSET_RIGHT_MISSING"));
  });
}

test("G: an expired right blocks admission", async () => {
  const candidate = asset();
  const exact = catalog({ rightsDecisions: [
    right(candidate, "SEARCH", { validUntil: "2026-09-02T12:00:00.000Z" }),
    right(candidate, "RENDER_PLAN_FREEZE"),
    right(candidate, "THUMBNAIL_COMPOSITION"),
  ] });
  assert.ok((await reasons(harness({ versions: [exact], exact }).admission)).includes("ADMISSION_ASSET_RIGHT_EXPIRED"));
});

test("H: a future/not-yet-valid right blocks admission", async () => {
  const candidate = asset();
  const exact = catalog({ rightsDecisions: [
    right(candidate, "SEARCH", { evaluatedAt: "2026-09-04T12:00:00.000Z" }),
    right(candidate, "RENDER_PLAN_FREEZE"),
    right(candidate, "THUMBNAIL_COMPOSITION"),
  ] });
  assert.ok((await reasons(harness({ versions: [exact], exact }).admission)).includes("ADMISSION_ASSET_RIGHT_NOT_YET_VALID"));
});

test("I: a right from the wrong channel cannot be reused", async () => {
  const candidate = asset();
  const exact = catalog({ rightsDecisions: [
    right(candidate, "SEARCH", { targetChannelProfileId: "92000000-0000-4000-8000-000000000099" }),
    right(candidate, "RENDER_PLAN_FREEZE"),
    right(candidate, "THUMBNAIL_COMPOSITION"),
  ] });
  assert.ok((await reasons(harness({ versions: [exact], exact }).admission)).includes("ADMISSION_ASSET_RIGHT_INVALID"));
});

test("J: wrong asset version, SHA or use context cannot be reused", async () => {
  const version = catalog();
  for (const wrong of [
    { ...version.rightsDecisions[0]!, assetVersionId: "wrong-version" },
    { ...version.rightsDecisions[0]!, assetSha256: "0".repeat(64) },
    { ...version.rightsDecisions[0]!, useContext: { ...rightsUseContext, territory: "US" } },
  ]) {
    const exact = catalog({ rightsDecisions: [wrong, ...version.rightsDecisions.slice(1)] });
    assert.ok((await reasons(harness({ versions: [exact], exact }).admission)).includes("ADMISSION_ASSET_RIGHT_INVALID"));
  }
});

test("K: zero published presentation profiles blocks admission", async () => {
  assert.ok((await reasons(harness({ authority: authority({ presentationProfiles: [] }) }).admission)).includes("ADMISSION_PRESENTATION_PROFILE_MISSING"));
});

test("L: two applicable published presentation profiles fail closed", async () => {
  const profile = authority().presentationProfiles[0]!;
  assert.ok((await reasons(harness({ authority: authority({ presentationProfiles: [profile, profile] }) }).admission)).includes("ADMISSION_PRESENTATION_PROFILE_AMBIGUOUS"));
});

test("M: missing or unpublished template/policy authority blocks admission", async () => {
  for (const changed of [
    authority({ templateStatus: "DRAFT" }),
    authority({ exactPublishedWorkflowCount: 0 }),
    authority({ exactPublishedScriptPromptCount: 0 }),
  ]) {
    const codes = await reasons(harness({ authority: changed }).admission);
    assert.equal(codes.some((code) => code.includes("AUTHORITY") || code.includes("WORKFLOW") || code.includes("PROMPT")), true);
  }
});

test("N: unknown provider/config/storage readiness blocks admission", async () => {
  assert.ok((await reasons(harness({ readiness: new Error("OPENAI_API_KEY=secret") }).admission)).includes("ADMISSION_READINESS_UNKNOWN"));
  assert.ok((await reasons(harness({ readiness: { ready: false, dependencies: [{ name: "openai", ready: false }] } }).admission)).includes("ADMISSION_READINESS_NOT_READY"));
});

test("O: malformed or ambiguous repository evidence fails closed", async () => {
  assert.ok((await reasons(harness({ authorityFailure: true }).admission)).includes("ADMISSION_REPOSITORY_EVIDENCE_INVALID"));
  const version = catalog();
  const exact = catalog({ rightsDecisions: [version.rightsDecisions[0]!, version.rightsDecisions[0]!, ...version.rightsDecisions.slice(1)] });
  assert.ok((await reasons(harness({ versions: [exact], exact }).admission)).includes("ADMISSION_ASSET_RIGHT_AMBIGUOUS"));
});

test("P: admission failure precedes run creation and every paid-provider effect", async () => {
  let bootstrapCalls = 0;
  let openAiCalls = 0;
  let ttsCalls = 0;
  const gate = harness({ versions: [] }).admission;
  const bootstrap = new BootstrapPreS11Production(
    {
      async bootstrap() {
        bootstrapCalls += 1;
        openAiCalls += 1;
        ttsCalls += 1;
        throw new Error("must not run");
      },
      async listPendingReceiptIds() { return []; },
    },
    gate,
  );
  await assert.rejects(
    bootstrap.execute({ kickoffReceiptId: receiptId }),
    (error: unknown) =>
      error instanceof ProductionAdmissionError &&
      error.code === "PRODUCTION_ADMISSION_FAILED",
  );
  assert.deepEqual({ bootstrapCalls, openAiCalls, ttsCalls }, { bootstrapCalls: 0, openAiCalls: 0, ttsCalls: 0 });
});

test("Q: rights are re-evaluated at the actual post-readiness admission instant", async () => {
  const candidate = asset();
  const expiring = catalog({
    rightsDecisions: [
      right(candidate, "SEARCH", { validUntil: "2026-09-03T12:00:01.000Z" }),
      right(candidate, "RENDER_PLAN_FREEZE", { validUntil: "2026-09-03T12:00:01.000Z" }),
      right(candidate, "THUMBNAIL_COMPOSITION", { validUntil: "2026-09-03T12:00:01.000Z" }),
    ],
  }, candidate);
  const instants = [
    new Date("2026-09-03T12:00:00.000Z"),
    new Date("2026-09-03T12:00:02.000Z"),
  ];
  const codes = await reasons(harness({
    exact: expiring,
    storedBytes: bytes,
    clock: () => instants.shift() ?? new Date("2026-09-03T12:00:02.000Z"),
  }).admission);
  assert.ok(codes.includes("ADMISSION_ASSET_RIGHT_EXPIRED"));
});

test("R: thumbnail source byte ceiling is inclusive and blocks the first oversized byte", async () => {
  const atLimitBytes = Buffer.alloc(5_000_000, 1);
  const atLimitAsset = asset(atLimitBytes);
  const atLimit = catalog({
    ingestionDecision: ingestion(atLimitAsset),
    rightsDecisions: [
      right(atLimitAsset, "SEARCH"),
      right(atLimitAsset, "RENDER_PLAN_FREEZE"),
      right(atLimitAsset, "THUMBNAIL_COMPOSITION"),
    ],
  }, atLimitAsset);
  assert.equal((await harness({ exact: atLimit, storedBytes: atLimitBytes }).admission.evaluate({ kickoffReceiptId: receiptId })).decision, "ALLOW");

  const oversizedBytes = Buffer.alloc(5_000_001, 1);
  const oversizedAsset = asset(oversizedBytes);
  const oversized = catalog({
    ingestionDecision: ingestion(oversizedAsset),
    rightsDecisions: [
      right(oversizedAsset, "SEARCH"),
      right(oversizedAsset, "RENDER_PLAN_FREEZE"),
      right(oversizedAsset, "THUMBNAIL_COMPOSITION"),
    ],
  }, oversizedAsset);
  assert.ok((await reasons(harness({ exact: oversized, storedBytes: oversizedBytes }).admission)).includes("ADMISSION_IMAGE_TOO_LARGE"));
});
