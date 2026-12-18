import assert from "node:assert/strict";
import test from "node:test";

import {
  assertAssetFetchRedirectV1,
  assertPublicAssetFetchAddress,
  createAsset,
  createAssetBinaryIdentityV1,
  createAssetFetchSourceProfileV1,
  evaluateAssetIngestionV1,
  evaluateAssetRightsV1,
  prepareAssetFetchRequestV1,
  publishRightsPolicyV1,
  rehydrateAssetIngestionDecisionV1,
  secureAssetIngestionPolicyV1,
  validateRightsSourceProfileV1,
  type AssetContentInspectionV1,
  type AssetFetchSourceProfileV1,
  type AssetFetchedCandidateV1,
  type RightsDecisionV1,
} from "../src/index.js";

const workspaceId = "workspace-secure-ingestion";
const assetVersionId = "asset-version-secure-ingestion";
const sha256 = "a".repeat(64);
const evaluatedAt = "2026-08-02T20:20:00.000Z";

function sourceProfile(
  allowQuery = false,
): AssetFetchSourceProfileV1 {
  return createAssetFetchSourceProfileV1({
    schemaVersion: "asset-fetch-source-profile.v1",
    profileId: "approved-media-source",
    profileVersion: "1.0.0",
    workspaceId,
    status: "VALIDATED",
    exactHosts: ["cdn.example.com", "media.example.com"],
    allowQuery,
    validatedBy: "security-owner",
    validatedAt: "2026-08-02T20:00:00.000Z",
  });
}

function request(
  overrides: Readonly<{
    sourceUrl?: string;
    expectedSha256?: string | null;
    profile?: AssetFetchSourceProfileV1;
  }> = {},
) {
  const profile = overrides.profile ?? sourceProfile();
  return prepareAssetFetchRequestV1({
    ingestionId: "ingestion-001",
    assetVersionId,
    workspaceId,
    assetType: "IMAGE",
    sourceUrl:
      overrides.sourceUrl ?? "https://media.example.com/files/photo.jpg",
    sourceProfile: profile,
    ...(overrides.expectedSha256 !== undefined
      ? { expectedSha256: overrides.expectedSha256 }
      : {}),
  });
}

function fetched(
  overrides: Partial<AssetFetchedCandidateV1> = {},
): AssetFetchedCandidateV1 {
  return {
    finalUrl: "https://media.example.com/files/photo.jpg",
    peerAddress: "93.184.216.34",
    redirects: [],
    declaredMimeType: "image/jpeg",
    declaredContentLength: 1_024,
    sizeBytes: 1_024,
    sha256,
    quarantineObjectKey:
      `workspaces/${workspaceId}/quarantine/ingestion-001`,
    completedAt: evaluatedAt,
    ...overrides,
  };
}

function inspection(
  overrides: Partial<AssetContentInspectionV1> = {},
): AssetContentInspectionV1 {
  return {
    detectedMimeType: "image/jpeg",
    extension: ".jpg",
    parserStatus: "VALID",
    malwareScanStatus: "CLEAN",
    activeContentDetected: false,
    archiveDetected: false,
    encryptedContentDetected: false,
    polyglotDetected: false,
    inspectorVersion: "isolated-inspector@1.0.0",
    ...overrides,
  };
}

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
      sha256,
      dimensions: { width: 640, height: 360 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Licensed provider" },
      sourceUrl: {
        status: "KNOWN",
        value: "https://media.example.com/files/photo.jpg",
      },
      sourceIdentifier: { status: "KNOWN", value: "photo-001" },
      occurredAt: {
        status: "KNOWN",
        value: new Date("2026-08-01T10:00:00.000Z"),
      },
      author: { status: "KNOWN", value: "Provider author" },
    },
    createdAt: new Date("2026-08-02T20:10:00.000Z"),
  });
  const rightsProfile = validateRightsSourceProfileV1({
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
    sourceProfiles: [rightsProfile],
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
    workspaceSourceProfileId: rightsProfile.profileId,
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

function evaluate(
  overrides: Readonly<{
    profile?: AssetFetchSourceProfileV1;
    fetched?: AssetFetchedCandidateV1;
    inspection?: AssetContentInspectionV1;
    provenanceComplete?: boolean;
    rightsDecision?: RightsDecisionV1 | null;
    request?: ReturnType<typeof request>;
  }> = {},
) {
  const profile = overrides.profile ?? sourceProfile();
  return evaluateAssetIngestionV1({
    policy: secureAssetIngestionPolicyV1,
    sourceProfile: profile,
    request: overrides.request ?? request({ profile }),
    fetched: overrides.fetched ?? fetched(),
    inspection: overrides.inspection ?? inspection(),
    provenanceComplete: overrides.provenanceComplete ?? true,
    rightsDecision:
      overrides.rightsDecision === undefined
        ? allowedRightsDecision()
        : overrides.rightsDecision,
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
  });
}

test("publishes the exact immutable MVP budgets and deterministic source profiles", () => {
  const first = sourceProfile();
  const second = sourceProfile();

  assert.equal(first.contentHash, second.contentHash);
  assert.deepEqual(first.exactHosts, [
    "cdn.example.com",
    "media.example.com",
  ]);
  assert.equal(secureAssetIngestionPolicyV1.maxRedirects, 3);
  assert.equal(
    secureAssetIngestionPolicyV1.maxBytesByAssetType.IMAGE,
    25 * 1_048_576,
  );
  assert.equal(
    secureAssetIngestionPolicyV1.maxBytesByAssetType.MUSIC,
    250 * 1_048_576,
  );
  assert.equal(secureAssetIngestionPolicyV1.memoryBudgetBytes, 8_388_608);
  assert.equal(secureAssetIngestionPolicyV1.signatureBudgetBytes, 65_536);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.exactHosts));
  assert.ok(Object.isFrozen(secureAssetIngestionPolicyV1));

  assert.throws(() => request({
    profile: {
      ...first,
      allowQuery: true,
    },
  }));
});

test("rehydrates only exact durable Asset ingestion authority evidence", () => {
  const decision = evaluate();
  const persisted = JSON.parse(JSON.stringify(decision)) as unknown;
  assert.deepEqual(
    rehydrateAssetIngestionDecisionV1(persisted),
    decision,
  );
  const forged = JSON.parse(JSON.stringify(decision)) as Record<string, unknown>;
  forged["destinationObjectKey"] =
    `workspaces/${workspaceId}/assets/${"0".repeat(64)}`;
  assert.throws(
    () => rehydrateAssetIngestionDecisionV1(forged),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("destination"),
  );
});

test("validates scheme, exact host, credentials, query, IP literal and URL length before fetch", () => {
  for (const sourceUrl of [
    "http://media.example.com/photo.jpg",
    "https://unknown.example.com/photo.jpg",
    "https://user:secret@media.example.com/photo.jpg",
    "https://93.184.216.34/photo.jpg",
    "https://media.example.com/photo.jpg?token=secret",
    `https://media.example.com/${"a".repeat(2_100)}`,
  ]) {
    assert.throws(
      () => request({ sourceUrl }),
      (error: unknown) =>
        error instanceof Error &&
        !error.message.includes("secret"),
    );
  }

  const queryProfile = sourceProfile(true);
  const prepared = request({
    profile: queryProfile,
    sourceUrl: "https://media.example.com/photo.jpg?token=secret",
  });
  assert.equal(prepared.sourceUrl.includes("token=secret"), true);
  assert.equal(JSON.stringify(prepared.auditLocation).includes("secret"), false);
});

test("blocks private, local, metadata, documentation and mapped addresses", () => {
  for (const address of [
    "0.0.0.0",
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "198.51.100.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
  ]) {
    assert.throws(() => assertPublicAssetFetchAddress(address));
  }
  assert.equal(assertPublicAssetFetchAddress("8.8.8.8"), "8.8.8.8");
  assert.equal(
    assertPublicAssetFetchAddress("2606:4700:4700::1111"),
    "2606:4700:4700::1111",
  );
});

test("revalidates every redirect and enforces the three-hop bound", () => {
  const profile = sourceProfile();
  const evidence = assertAssetFetchRedirectV1({
    redirectNumber: 1,
    redirect: {
      statusCode: 302,
      targetUrl: "https://cdn.example.com/final.jpg",
      peerAddress: "8.8.8.8",
    },
    sourceProfile: profile,
  });
  assert.equal(evidence.scheme, "https");
  assert.equal(evidence.host, "cdn.example.com");
  assert.equal(evidence.port, 443);
  assert.match(evidence.pathHash, /^[0-9a-f]{64}$/u);
  assert.throws(() => assertAssetFetchRedirectV1({
    redirectNumber: 4,
    redirect: {
      statusCode: 302,
      targetUrl: "https://cdn.example.com/final.jpg",
      peerAddress: "8.8.8.8",
    },
    sourceProfile: profile,
  }));
  assert.throws(() => assertAssetFetchRedirectV1({
    redirectNumber: 1,
    redirect: {
      statusCode: 302,
      targetUrl: "https://unknown.example.com/final.jpg",
      peerAddress: "8.8.8.8",
    },
    sourceProfile: profile,
  }));
});

test("rejects redirect loops, unrecorded final hops and unsafe quarantine keys", () => {
  const profile = sourceProfile();
  assert.throws(() => evaluate({
    profile,
    request: request({ profile }),
    fetched: fetched({
      redirects: [{
        statusCode: 302,
        targetUrl: "https://media.example.com/files/photo.jpg",
        peerAddress: "8.8.8.8",
      }],
    }),
  }));

  assert.throws(() => evaluate({
    fetched: fetched({
      finalUrl: "https://cdn.example.com/final.jpg",
    }),
  }));

  assert.throws(() => evaluate({
    fetched: fetched({
      quarantineObjectKey:
        `workspaces/${workspaceId}/quarantine/../published/${sha256}`,
    }),
  }));
});

test("rejects forged parser, scanner and boolean inspection signals", () => {
  assert.throws(() => evaluate({
    inspection: {
      ...inspection(),
      parserStatus: "UNKNOWN" as "VALID",
    },
  }));
  assert.throws(() => evaluate({
    inspection: {
      ...inspection(),
      malwareScanStatus: "UNKNOWN" as "CLEAN",
    },
  }));
  assert.throws(() => evaluate({
    inspection: {
      ...inspection(),
      activeContentDetected: "false" as unknown as boolean,
    },
  }));
});

test("produces a deterministic approved decision with Workspace-scoped deduplication", () => {
  const first = evaluate();
  const second = evaluate();

  assert.equal(first.status, "APPROVED");
  assert.equal(first.usable, true);
  assert.equal(first.decisionHash, second.decisionHash);
  assert.equal(
    first.destinationObjectKey,
    `workspaces/${workspaceId}/assets/${sha256}`,
  );
  assert.equal(first.sourceEvidence.host, "media.example.com");
  assert.equal(JSON.stringify(first).includes("token="), false);
  assert.notEqual(
    first.binaryIdentity,
    createAssetBinaryIdentityV1("other-workspace", sha256),
  );
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.reasons));
});

test("rejects active content, archives and encrypted content without legal or parser override", () => {
  for (const [field, reasonCode] of [
    ["activeContentDetected", "ASSET_INGEST_ACTIVE_CONTENT_BLOCKED"],
    ["archiveDetected", "ASSET_INGEST_ARCHIVE_BLOCKED"],
    ["encryptedContentDetected", "ASSET_INGEST_ENCRYPTED_FILE_BLOCKED"],
  ] as const) {
    const result = evaluate({
      inspection: inspection({ [field]: true }),
    });
    assert.equal(result.status, "REJECTED");
    assert.ok(result.reasons.some((item) => item.code === reasonCode));
  }

  const svg = evaluate({
    fetched: fetched({ declaredMimeType: "image/svg+xml" }),
    inspection: inspection({
      detectedMimeType: "image/svg+xml",
      extension: ".svg",
      activeContentDetected: true,
    }),
  });
  assert.equal(svg.status, "REJECTED");
});

test("quarantines MIME disagreement, polyglots, scanner absence and checksum mismatch", () => {
  const cases = [
    evaluate({
      inspection: inspection({ detectedMimeType: "image/png" }),
    }),
    evaluate({
      inspection: inspection({ polyglotDetected: true }),
    }),
    evaluate({
      inspection: inspection({ malwareScanStatus: "UNAVAILABLE" }),
    }),
    evaluate({
      request: request({ expectedSha256: "f".repeat(64) }),
    }),
  ];
  for (const result of cases) {
    assert.equal(result.status, "QUARANTINED");
    assert.equal(result.usable, false);
    assert.equal(result.destinationObjectKey, null);
  }
});

test("rejects oversize and empty files and quarantines inconsistent lengths", () => {
  const oversize = evaluate({
    fetched: fetched({
      sizeBytes: 25 * 1_048_576 + 1,
      declaredContentLength: 25 * 1_048_576 + 1,
    }),
  });
  assert.equal(oversize.status, "REJECTED");

  const empty = evaluate({
    fetched: fetched({ sizeBytes: 0, declaredContentLength: 0 }),
  });
  assert.equal(empty.status, "REJECTED");

  const truncated = evaluate({
    fetched: fetched({ declaredContentLength: 2_048 }),
  });
  assert.equal(truncated.status, "QUARANTINED");
  assert.ok(truncated.reasons.some(
    (item) => item.code === "ASSET_INGEST_CONTENT_LENGTH_INVALID",
  ));
});

test("never makes content usable without complete provenance and an exact ALLOW", () => {
  const missingProvenance = evaluate({ provenanceComplete: false });
  assert.equal(missingProvenance.status, "REVIEW");
  assert.equal(missingProvenance.usable, false);

  const missingRights = evaluate({ rightsDecision: null });
  assert.equal(missingRights.status, "REVIEW");
  assert.equal(missingRights.usable, false);

  const allowed = allowedRightsDecision();
  assert.throws(() => evaluate({
    rightsDecision: {
      ...allowed,
      assetVersionId: "other-version",
    },
  }));
});
