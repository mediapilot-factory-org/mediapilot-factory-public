import assert from "node:assert/strict";
import test from "node:test";

import {
  createAsset,
  createAssetFetchSourceProfileV1,
  evaluateAssetRightsV1,
  publishRightsPolicyV1,
  validateRightsSourceProfileV1,
  type AssetContentInspectionV1,
  type AssetFetchRequestV1,
  type AssetFetchedCandidateV1,
  type AssetProvenance,
  type RightsDecisionV1,
} from "@mediapilot/domain";

import {
  AssetFetchError,
  AssetPromotionError,
  SecureAssetIngestion,
  SecureAssetIngestionError,
  type AssetContentInspector,
  type AssetPromotionHeadResult,
  type AssetPromotionObject,
  type AssetPromotionStore,
  type SecureAssetFetcher,
  type SecureAssetIngestionInput,
} from "../../src/asset-ingestion/secure-asset-ingestion.js";

const workspaceId = "workspace-secure-ingestion";
const assetVersionId = "asset-version-secure-ingestion";
const digest = "a".repeat(64);
const evaluatedAt = "2026-08-02T20:20:00.000Z";

const sourceProfile = createAssetFetchSourceProfileV1({
  schemaVersion: "asset-fetch-source-profile.v1",
  profileId: "approved-media-source",
  profileVersion: "1.0.0",
  workspaceId,
  status: "VALIDATED",
  exactHosts: ["media.example.com"],
  allowQuery: true,
  validatedBy: "security-owner",
  validatedAt: "2026-08-02T20:00:00.000Z",
});

const provenance: AssetProvenance = Object.freeze({
  source: Object.freeze({ status: "KNOWN", value: "Licensed provider" }),
  sourceUrl: Object.freeze({
    status: "KNOWN",
    value: "https://media.example.com/files/photo.jpg",
  }),
  sourceIdentifier: Object.freeze({ status: "KNOWN", value: "photo-001" }),
  occurredAt: Object.freeze({
    status: "KNOWN",
    value: new Date("2026-08-01T10:00:00.000Z"),
  }),
  author: Object.freeze({ status: "KNOWN", value: "Provider author" }),
});

function allowedRightsDecision(): RightsDecisionV1 {
  const asset = createAsset({
    id: "asset-secure-ingestion",
    workspaceId,
    assetType: "IMAGE",
    title: "Approved image",
    metadata: {
      objectKey: `workspaces/${workspaceId}/quarantine/ingestion-001`,
      mimeType: "image/jpeg",
      sizeBytes: 1_024,
      sha256: digest,
      dimensions: { width: 640, height: 360 },
      durationMs: null,
    },
    provenance,
    createdAt: new Date("2026-08-02T20:10:00.000Z"),
  });
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: "licensed-provider-rights",
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: "ALLOW",
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: [
      "source",
      "sourceUrl",
      "sourceIdentifier",
      "occurredAt",
      "author",
    ],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2026-08-01T08:00:00.000Z",
    validFrom: "2026-08-01T09:00:00.000Z",
    validUntil: null,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "rights-policy-ingestion-test",
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: [
      "EXPLICIT_BLOCK",
      "HUMAN_ASSET_VERSION",
      "CHANNEL",
      "WORKSPACE",
    ],
    humanReviewCategories: [
      "PUBLIC_DOMAIN",
      "OPEN_LICENSE",
      "PRESS_KIT",
      "SCREENSHOT",
      "USER_UPLOAD",
      "SYNTHETIC_VISUAL",
    ],
    publishedBy: "rights-owner",
    publishedAt: "2026-08-02T18:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: "rights-decision-ingestion",
    assetVersionId,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: "evidence-license-manifest",
      assetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "b".repeat(64),
      evidenceObjectKey:
        `workspaces/${workspaceId}/rights/evidence-license-manifest`,
      status: "VERIFIED",
      verifiedAt: "2026-08-01T08:00:00.000Z",
      validFrom: "2026-08-01T09:00:00.000Z",
      validUntil: null,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId: null,
      usePurpose: "SEARCH",
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      evaluatedAt,
    },
  });
}

class FakeFetcher implements SecureAssetFetcher {
  public calls = 0;
  public lastRequest: AssetFetchRequestV1 | null = null;
  public error: unknown = null;
  public candidate: AssetFetchedCandidateV1 = {
    finalUrl: "https://media.example.com/files/photo.jpg?token=secret",
    peerAddress: "8.8.8.8",
    redirects: [],
    declaredMimeType: "image/jpeg",
    declaredContentLength: 1_024,
    sizeBytes: 1_024,
    sha256: digest,
    quarantineObjectKey:
      `workspaces/${workspaceId}/quarantine/ingestion-001`,
    completedAt: evaluatedAt,
  };

  public async fetch(
    input: Parameters<SecureAssetFetcher["fetch"]>[0],
  ): Promise<AssetFetchedCandidateV1> {
    this.calls += 1;
    this.lastRequest = input.request;
    if (this.error !== null) throw this.error;
    return this.candidate;
  }
}

class FakeInspector implements AssetContentInspector {
  public calls = 0;
  public error: unknown = null;
  public result: AssetContentInspectionV1 = {
    detectedMimeType: "image/jpeg",
    extension: ".jpg",
    parserStatus: "VALID",
    malwareScanStatus: "CLEAN",
    activeContentDetected: false,
    archiveDetected: false,
    encryptedContentDetected: false,
    polyglotDetected: false,
    inspectorVersion: "isolated-inspector@1.0.0",
  };

  public async inspect(): Promise<AssetContentInspectionV1> {
    this.calls += 1;
    if (this.error !== null) throw this.error;
    return this.result;
  }
}

class FakePromotionStore implements AssetPromotionStore {
  public readonly objects = new Map<string, AssetPromotionObject>();
  public headCalls = 0;
  public promoteCalls = 0;
  public promotionError: unknown = null;
  public storeBeforeUnknown = false;

  public async head(
    objectKey: string,
  ): Promise<AssetPromotionHeadResult> {
    this.headCalls += 1;
    const object = this.objects.get(objectKey);
    return object === undefined
      ? { exists: false }
      : { exists: true, object };
  }

  public async promoteIfAbsent(
    input: Parameters<AssetPromotionStore["promoteIfAbsent"]>[0],
  ) {
    this.promoteCalls += 1;
    const existing = this.objects.get(input.destinationObjectKey);
    if (existing !== undefined) {
      return { outcome: "ALREADY_EXISTS" as const, object: existing };
    }
    const object = Object.freeze({
      objectKey: input.destinationObjectKey,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
    });
    if (this.storeBeforeUnknown) this.objects.set(object.objectKey, object);
    if (this.promotionError !== null) throw this.promotionError;
    this.objects.set(object.objectKey, object);
    return { outcome: "PROMOTED" as const, object };
  }
}

function input(
  overrides: Partial<SecureAssetIngestionInput> = {},
): SecureAssetIngestionInput {
  return {
    ingestionId: "ingestion-001",
    assetVersionId,
    workspaceId,
    assetType: "IMAGE",
    sourceUrl:
      "https://media.example.com/files/photo.jpg?token=secret",
    sourceProfile,
    provenance,
    rightsDecision: allowedRightsDecision(),
    rightsContext: {
      channelProfileId: null,
      useContext: {
        platform: "YOUTUBE",
        territory: "EU",
        transformations: [],
        attributionApplied: true,
      },
      evaluatedAt,
    },
    ...overrides,
  };
}

function harness() {
  const fetcher = new FakeFetcher();
  const inspector = new FakeInspector();
  const store = new FakePromotionStore();
  return {
    fetcher,
    inspector,
    store,
    useCase: new SecureAssetIngestion(fetcher, inspector, store),
  };
}

test("validates source policy before any network or inspection effect", async () => {
  const context = harness();
  await assert.rejects(context.useCase.execute(input({
    sourceUrl: "https://unknown.example.com/file.jpg?token=secret",
  })));
  assert.equal(context.fetcher.calls, 0);
  assert.equal(context.inspector.calls, 0);
  assert.equal(context.store.headCalls, 0);
});

test("promotes only after bounded fetch, isolated inspection, provenance and exact rights ALLOW", async () => {
  const context = harness();
  const result = await context.useCase.execute(input());

  assert.equal(result.disposition, "PROMOTED");
  assert.equal(result.decision.status, "APPROVED");
  assert.equal(result.decision.usable, true);
  assert.equal(context.fetcher.calls, 1);
  assert.equal(context.inspector.calls, 1);
  assert.equal(context.store.promoteCalls, 1);
  assert.ok(result.object);
  assert.equal(
    result.object.objectKey,
    `workspaces/${workspaceId}/assets/${digest}`,
  );
  assert.equal(Object.hasOwn(context.store, "delete"), false);
  assert.equal(JSON.stringify(result).includes("token=secret"), false);
});

test("deduplicates a conforming Workspace object without overwriting it", async () => {
  const context = harness();
  const first = await context.useCase.execute(input());
  const second = await context.useCase.execute(input());

  assert.equal(first.disposition, "PROMOTED");
  assert.equal(second.disposition, "REUSED");
  assert.equal(context.store.promoteCalls, 1);
  assert.equal(context.store.objects.size, 1);
});

test("keeps missing rights and suspicious content out of promotion", async () => {
  const missingRights = harness();
  const review = await missingRights.useCase.execute(input({ rightsDecision: null }));
  assert.equal(review.disposition, "REVIEW");
  assert.equal(missingRights.store.headCalls, 0);

  const suspicious = harness();
  suspicious.inspector.result = {
    ...suspicious.inspector.result,
    polyglotDetected: true,
  };
  const quarantined = await suspicious.useCase.execute(input());
  assert.equal(quarantined.disposition, "QUARANTINED");
  assert.equal(suspicious.store.headCalls, 0);
});

test("does not inspect a fetcher result outside the approved byte budget", async () => {
  const context = harness();
  context.fetcher.candidate = {
    ...context.fetcher.candidate,
    sizeBytes: 25 * 1_048_576 + 1,
    declaredContentLength: 25 * 1_048_576 + 1,
  };

  await assert.rejects(
    context.useCase.execute(input()),
    (error: unknown) =>
      error instanceof SecureAssetIngestionError &&
      error.code === "ASSET_INGEST_FETCH_CONTRACT_VIOLATION",
  );
  assert.equal(context.inspector.calls, 0);
  assert.equal(context.store.headCalls, 0);
});

test("maps transient and uncertain fetch errors without leaking the signed URL", async () => {
  for (const classification of ["TRANSIENT", "UNKNOWN_RESULT"] as const) {
    const context = harness();
    context.fetcher.error = new AssetFetchError({
      classification,
      message:
        "provider failed https://media.example.com/file?token=secret",
      ...(classification === "TRANSIENT" ? { retryAfterMs: 250 } : {}),
    });
    await assert.rejects(
      context.useCase.execute(input()),
      (error: unknown) =>
        error instanceof SecureAssetIngestionError &&
        !error.message.includes("token=secret") &&
        (classification === "TRANSIENT"
          ? error.retryable && error.retryAfterMs === 250
          : error.reconcileBeforeReplay),
    );
    assert.equal(context.inspector.calls, 0);
  }
});

test("reconciles an uncertain promotion before any replay", async () => {
  const context = harness();
  context.store.storeBeforeUnknown = true;
  context.store.promotionError = new AssetPromotionError(
    "UNKNOWN_RESULT",
    "acknowledgement lost",
  );

  const result = await context.useCase.execute(input());
  assert.equal(result.disposition, "REUSED");
  assert.equal(context.store.promoteCalls, 1);
  assert.equal(context.store.headCalls, 2);
});

test("fails permanently when an existing deduplicated object diverges", async () => {
  const context = harness();
  const destination = `workspaces/${workspaceId}/assets/${digest}`;
  context.store.objects.set(destination, {
    objectKey: destination,
    sizeBytes: 1_024,
    sha256: "f".repeat(64),
  });

  await assert.rejects(
    context.useCase.execute(input()),
    (error: unknown) =>
      error instanceof SecureAssetIngestionError &&
      error.code === "ASSET_INGEST_PROMOTED_OBJECT_DIVERGENT" &&
      !error.retryable,
  );
  assert.equal(context.store.promoteCalls, 0);
});
