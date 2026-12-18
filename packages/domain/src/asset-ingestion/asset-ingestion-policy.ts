import { createHash } from "node:crypto";
import { BlockList, isIP } from "node:net";

import type { AssetType } from "../asset/asset.js";
import { DomainError } from "../errors.js";
import {
  assertRightsDecisionAllowsUse,
  type RightsDecisionV1,
  type RightsUseContextV1,
} from "../rights/rights-policy.js";

export const assetIngestionDecisionStatuses = Object.freeze([
  "APPROVED",
  "REVIEW",
  "QUARANTINED",
  "REJECTED",
] as const);

export type AssetIngestionDecisionStatus =
  (typeof assetIngestionDecisionStatuses)[number];

export const assetIngestionReasonCodes = Object.freeze([
  "ASSET_INGEST_ALLOWED",
  "ASSET_INGEST_SOURCE_NOT_ALLOWED",
  "ASSET_INGEST_URL_INVALID",
  "ASSET_INGEST_SSRF_BLOCKED",
  "ASSET_INGEST_REDIRECT_BLOCKED",
  "ASSET_INGEST_REDIRECT_LIMIT_EXCEEDED",
  "ASSET_INGEST_SIZE_LIMIT_EXCEEDED",
  "ASSET_INGEST_CONTENT_LENGTH_INVALID",
  "ASSET_INGEST_TYPE_UNSUPPORTED",
  "ASSET_INGEST_MIME_MISMATCH",
  "ASSET_INGEST_EMPTY_FILE",
  "ASSET_INGEST_TRUNCATED",
  "ASSET_INGEST_POLYGLOT_SUSPECTED",
  "ASSET_INGEST_ACTIVE_CONTENT_BLOCKED",
  "ASSET_INGEST_ARCHIVE_BLOCKED",
  "ASSET_INGEST_ENCRYPTED_FILE_BLOCKED",
  "ASSET_INGEST_MALWARE_SUSPECTED",
  "ASSET_INGEST_MALWARE_SCAN_UNAVAILABLE",
  "ASSET_INGEST_CHECKSUM_MISMATCH",
  "ASSET_INGEST_PROVENANCE_REQUIRED",
  "ASSET_INGEST_RIGHTS_NOT_ELIGIBLE",
] as const);

export type AssetIngestionReasonCode =
  (typeof assetIngestionReasonCodes)[number];

export interface AssetIngestionReason {
  readonly code: AssetIngestionReasonCode;
  readonly explanation: string;
}

const secureFetchAssetTypesV1 = ["IMAGE", "LOGO", "SCREENSHOT", "MUSIC"] as const satisfies readonly AssetType[];
export type SecureFetchAssetTypeV1 = (typeof secureFetchAssetTypesV1)[number];

export interface AssetIngestionPolicyV1 {
  readonly schemaVersion: "asset-ingestion-policy.v1";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly status: "PUBLISHED";
  readonly maxUrlLength: 2_048;
  readonly maxRedirects: 3;
  readonly memoryBudgetBytes: 8_388_608;
  readonly signatureBudgetBytes: 65_536;
  readonly maxConcurrentPerWorker: 2;
  readonly maxConcurrentPerHost: 2;
  readonly maxConcurrentPerWorkspace: 4;
  readonly dnsTimeoutMs: 2_000;
  readonly connectTlsTimeoutMs: 5_000;
  readonly firstByteTimeoutMs: 10_000;
  readonly idleReadTimeoutMs: 15_000;
  readonly totalTimeoutMs: 120_000;
  readonly minimumBytesPerSecond: 65_536;
  readonly throughputGraceMs: 15_000;
  readonly maxAttempts: 3;
  readonly retryBaseDelayMs: 1_000;
  readonly retryMaxDelayMs: 60_000;
  readonly retryJitterRatio: 0.2;
  readonly maxBytesByAssetType: Readonly<Record<SecureFetchAssetTypeV1, number>>;
  readonly allowedMimeTypesByAssetType:
    Readonly<Record<SecureFetchAssetTypeV1, readonly string[]>>;
  readonly publishedBy: string;
  readonly publishedAt: string;
  readonly contentHash: string;
}

export interface AssetFetchSourceProfileV1 {
  readonly schemaVersion: "asset-fetch-source-profile.v1";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly workspaceId: string;
  readonly status: "VALIDATED";
  readonly exactHosts: readonly string[];
  readonly allowQuery: boolean;
  readonly validatedBy: string;
  readonly validatedAt: string;
  readonly contentHash: string;
}

export type CreateAssetFetchSourceProfileV1Input = Omit<
  AssetFetchSourceProfileV1,
  "contentHash"
>;

export interface AssetFetchRequestV1 {
  readonly schemaVersion: "asset-fetch-request.v1";
  readonly ingestionId: string;
  readonly assetVersionId: string;
  readonly workspaceId: string;
  readonly assetType: SecureFetchAssetTypeV1;
  /** Transient network value. It must never be logged or persisted. */
  readonly sourceUrl: string;
  readonly sourceProfileId: string;
  readonly sourceProfileVersion: string;
  readonly sourceProfileHash: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly maximumBytes: number;
  readonly expectedSha256: string | null;
  readonly auditLocation: AssetFetchLocationEvidenceV1;
}

export interface AssetFetchLocationEvidenceV1 {
  readonly scheme: "https";
  readonly host: string;
  readonly port: 443;
  readonly pathHash: string;
}

export interface AssetFetchRedirectV1 {
  readonly statusCode: 301 | 302 | 303 | 307 | 308;
  /** Transient network value. It must never be logged or persisted. */
  readonly targetUrl: string;
  readonly peerAddress: string;
}

export interface AssetFetchedCandidateV1 {
  readonly finalUrl: string;
  readonly peerAddress: string;
  readonly redirects: readonly AssetFetchRedirectV1[];
  readonly declaredMimeType: string | null;
  readonly declaredContentLength: number | null;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly quarantineObjectKey: string;
  readonly completedAt: string;
}

export const assetContentParserStatuses = Object.freeze([
  "VALID",
  "AMBIGUOUS",
  "INVALID",
] as const);

export type AssetContentParserStatus =
  (typeof assetContentParserStatuses)[number];

export const assetMalwareScanStatuses = Object.freeze([
  "CLEAN",
  "SUSPECTED",
  "UNAVAILABLE",
] as const);

export type AssetMalwareScanStatus =
  (typeof assetMalwareScanStatuses)[number];

export interface AssetContentInspectionV1 {
  readonly detectedMimeType: string | null;
  readonly extension: string | null;
  readonly parserStatus: AssetContentParserStatus;
  readonly malwareScanStatus: AssetMalwareScanStatus;
  readonly activeContentDetected: boolean;
  readonly archiveDetected: boolean;
  readonly encryptedContentDetected: boolean;
  readonly polyglotDetected: boolean;
  readonly inspectorVersion: string;
}

export interface EvaluateAssetIngestionV1Input {
  readonly policy: AssetIngestionPolicyV1;
  readonly sourceProfile: AssetFetchSourceProfileV1;
  readonly request: AssetFetchRequestV1;
  readonly fetched: AssetFetchedCandidateV1;
  readonly inspection: AssetContentInspectionV1;
  readonly provenanceComplete: boolean;
  readonly rightsDecision: RightsDecisionV1 | null;
  readonly rightsContext: Readonly<{
    channelProfileId: string | null;
    useContext: RightsUseContextV1;
    evaluatedAt: string;
  }>;
}

export interface AssetIngestionDecisionV1 {
  readonly schemaVersion: "asset-ingestion-decision.v1";
  readonly ingestionId: string;
  readonly assetVersionId: string;
  readonly workspaceId: string;
  readonly assetType: SecureFetchAssetTypeV1;
  readonly status: AssetIngestionDecisionStatus;
  readonly usable: boolean;
  readonly reasons: readonly AssetIngestionReason[];
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly detectedMimeType: string | null;
  readonly quarantineObjectKey: string;
  readonly destinationObjectKey: string | null;
  readonly binaryIdentity: string;
  readonly policyRef: Readonly<{
    policyId: string;
    policyVersion: string;
    policyHash: string;
  }>;
  readonly sourceProfileRef: Readonly<{
    profileId: string;
    profileVersion: string;
    profileHash: string;
  }>;
  readonly sourceEvidence: AssetFetchLocationEvidenceV1;
  readonly redirectEvidence: readonly Readonly<{
    statusCode: number;
    location: AssetFetchLocationEvidenceV1;
  }>[];
  readonly inspectorVersion: string;
  readonly rightsDecisionId: string | null;
  readonly evaluatedAt: string;
  readonly decisionHash: string;
}

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

const MiB = 1_048_576;
const sha256Pattern = /^[0-9a-f]{64}$/u;
const semanticVersionPattern = /^\d+\.\d+\.\d+$/u;
const mimeTypePattern =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u;
const extensionPattern = /^\.[a-z0-9]{1,10}$/u;

const explanationByCode: Readonly<
  Record<AssetIngestionReasonCode, string>
> = Object.freeze({
  ASSET_INGEST_ALLOWED:
    "The bounded fetch, content inspection, provenance and exact rights gate all passed.",
  ASSET_INGEST_SOURCE_NOT_ALLOWED:
    "The source is not covered by the validated Workspace source profile.",
  ASSET_INGEST_URL_INVALID:
    "The source URL is not a canonical bounded HTTPS URL.",
  ASSET_INGEST_SSRF_BLOCKED:
    "A resolved or connected address is not publicly routable.",
  ASSET_INGEST_REDIRECT_BLOCKED:
    "A redirect target is not independently authorized.",
  ASSET_INGEST_REDIRECT_LIMIT_EXCEEDED:
    "The fetch exceeded the maximum of three manually validated redirects.",
  ASSET_INGEST_SIZE_LIMIT_EXCEEDED:
    "The received bytes exceed the validated limit for this Asset type.",
  ASSET_INGEST_CONTENT_LENGTH_INVALID:
    "The declared Content-Length does not match the bounded received bytes.",
  ASSET_INGEST_TYPE_UNSUPPORTED:
    "The detected content type is not in the validated MVP allowlist.",
  ASSET_INGEST_MIME_MISMATCH:
    "Declared MIME, detected MIME or extension signals disagree.",
  ASSET_INGEST_EMPTY_FILE:
    "An empty file cannot enter the Asset library.",
  ASSET_INGEST_TRUNCATED:
    "The content is truncated or cannot be parsed completely.",
  ASSET_INGEST_POLYGLOT_SUSPECTED:
    "The content has multiple conflicting format interpretations.",
  ASSET_INGEST_ACTIVE_CONTENT_BLOCKED:
    "Active SVG, HTML, script or executable content is denied at MVP.",
  ASSET_INGEST_ARCHIVE_BLOCKED:
    "Archives and nested archives are denied at MVP.",
  ASSET_INGEST_ENCRYPTED_FILE_BLOCKED:
    "Encrypted or password-protected content is denied at MVP.",
  ASSET_INGEST_MALWARE_SUSPECTED:
    "The isolated scanner reported suspicious content.",
  ASSET_INGEST_MALWARE_SCAN_UNAVAILABLE:
    "The malware scanner did not produce a clean result.",
  ASSET_INGEST_CHECKSUM_MISMATCH:
    "The expected checksum does not match the received bytes.",
  ASSET_INGEST_PROVENANCE_REQUIRED:
    "Complete provenance is required before an Asset becomes usable.",
  ASSET_INGEST_RIGHTS_NOT_ELIGIBLE:
    "A current exact RightsDecision ALLOW is required before use.",
});

function invalid(message: string): never {
  throw new DomainError("ASSET_INGESTION_INVALID", message);
}

function canonical(value: CanonicalValue): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    typeof value === "number"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(",")}]`;
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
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

function text(value: unknown, field: string, maximum = 256): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum
  ) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") {
    return invalid(`${field} must be canonical UTC.`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    return invalid(`${field} must be canonical UTC.`);
  }
  return value;
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && sha256Pattern.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function mimeType(value: unknown, field: string): string {
  if (typeof value !== "string") {
    return invalid(`${field} must be a canonical MIME type.`);
  }
  const normalized = value.toLowerCase();
  return normalized === value && mimeTypePattern.test(value)
    ? value
    : invalid(`${field} must be a canonical MIME type.`);
}

const forbiddenAddresses = new BlockList();

for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  forbiddenAddresses.addSubnet(network, prefix, "ipv4");
}

for (const [network, prefix] of [
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:10::", 28],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  forbiddenAddresses.addSubnet(network, prefix, "ipv6");
}
forbiddenAddresses.addAddress("::", "ipv6");
forbiddenAddresses.addAddress("::1", "ipv6");

export function assertPublicAssetFetchAddress(value: unknown): string {
  const address = text(value, "Asset fetch peer address", 64);
  const family = isIP(address);
  if (family === 0) {
    return invalid("Asset fetch peer address must be an IP literal.");
  }
  if (
    /^::ffff:/iu.test(address) ||
    forbiddenAddresses.check(
      address,
      family === 4 ? "ipv4" : "ipv6",
    )
  ) {
    return invalid(explanationByCode.ASSET_INGEST_SSRF_BLOCKED);
  }
  return address;
}

function profilePayload(
  profile: Omit<AssetFetchSourceProfileV1, "contentHash">,
): CanonicalValue {
  return profile as unknown as CanonicalValue;
}

export function createAssetFetchSourceProfileV1(
  input: CreateAssetFetchSourceProfileV1Input,
): AssetFetchSourceProfileV1 {
  if (input.schemaVersion !== "asset-fetch-source-profile.v1") {
    return invalid("Asset fetch SourceProfile schemaVersion is invalid.");
  }
  if (input.status !== "VALIDATED") {
    return invalid("Asset fetch SourceProfile must be VALIDATED.");
  }
  const profileVersion = text(input.profileVersion, "profileVersion", 64);
  if (!semanticVersionPattern.test(profileVersion)) {
    return invalid("Asset fetch SourceProfile version must be semantic.");
  }
  if (!Array.isArray(input.exactHosts) || input.exactHosts.length < 1 || input.exactHosts.length > 64) {
    return invalid("Asset fetch SourceProfile exactHosts must be bounded and non-empty.");
  }
  const exactHosts = input.exactHosts.map((candidate) => {
    const host = text(candidate, "Asset fetch SourceProfile host", 253).toLowerCase();
    let normalized: string;
    try {
      normalized = new URL(`https://${host}/`).hostname;
    } catch {
      return invalid("Asset fetch SourceProfile host must be a canonical FQDN.");
    }
    if (
      normalized !== host ||
      !host.includes(".") ||
      host.endsWith(".") ||
      host.includes("*") ||
      isIP(host) !== 0 ||
      host === "localhost"
    ) {
      return invalid("Asset fetch SourceProfile hosts must be exact canonical FQDNs.");
    }
    return host;
  }).sort((left, right) => left.localeCompare(right));
  if (new Set(exactHosts).size !== exactHosts.length) {
    return invalid("Asset fetch SourceProfile hosts must be unique.");
  }
  const normalized = {
    schemaVersion: "asset-fetch-source-profile.v1" as const,
    profileId: text(input.profileId, "profileId"),
    profileVersion,
    workspaceId: text(input.workspaceId, "workspaceId"),
    status: "VALIDATED" as const,
    exactHosts: Object.freeze(exactHosts),
    allowQuery: input.allowQuery,
    validatedBy: text(input.validatedBy, "validatedBy"),
    validatedAt: instant(input.validatedAt, "validatedAt"),
  };
  if (typeof input.allowQuery !== "boolean") {
    return invalid("Asset fetch SourceProfile allowQuery must be boolean.");
  }
  return deepFreeze({
    ...normalized,
    contentHash: hash(profilePayload(normalized)),
  });
}

function assertSourceProfile(
  profile: AssetFetchSourceProfileV1,
): void {
  const expectedHash = hash(profilePayload({
    schemaVersion: profile.schemaVersion,
    profileId: profile.profileId,
    profileVersion: profile.profileVersion,
    workspaceId: profile.workspaceId,
    status: profile.status,
    exactHosts: profile.exactHosts,
    allowQuery: profile.allowQuery,
    validatedBy: profile.validatedBy,
    validatedAt: profile.validatedAt,
  }));
  if (
    profile.schemaVersion !== "asset-fetch-source-profile.v1" ||
    profile.status !== "VALIDATED" ||
    profile.contentHash !== expectedHash
  ) {
    return invalid(
      "Asset fetch SourceProfile is not the validated immutable profile.",
    );
  }
}

const policyPayload = {
  schemaVersion: "asset-ingestion-policy.v1" as const,
  policyId: "secure-asset-ingestion-mvp",
  policyVersion: "1.0.0",
  status: "PUBLISHED" as const,
  maxUrlLength: 2_048 as const,
  maxRedirects: 3 as const,
  memoryBudgetBytes: 8_388_608 as const,
  signatureBudgetBytes: 65_536 as const,
  maxConcurrentPerWorker: 2 as const,
  maxConcurrentPerHost: 2 as const,
  maxConcurrentPerWorkspace: 4 as const,
  dnsTimeoutMs: 2_000 as const,
  connectTlsTimeoutMs: 5_000 as const,
  firstByteTimeoutMs: 10_000 as const,
  idleReadTimeoutMs: 15_000 as const,
  totalTimeoutMs: 120_000 as const,
  minimumBytesPerSecond: 65_536 as const,
  throughputGraceMs: 15_000 as const,
  maxAttempts: 3 as const,
  retryBaseDelayMs: 1_000 as const,
  retryMaxDelayMs: 60_000 as const,
  retryJitterRatio: 0.2 as const,
  maxBytesByAssetType: {
    IMAGE: 25 * MiB,
    LOGO: 25 * MiB,
    SCREENSHOT: 25 * MiB,
    MUSIC: 250 * MiB,
  },
  allowedMimeTypesByAssetType: {
    IMAGE: ["image/jpeg", "image/png", "image/webp"],
    LOGO: ["image/jpeg", "image/png", "image/webp"],
    SCREENSHOT: ["image/jpeg", "image/png", "image/webp"],
    MUSIC: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/wav"],
  },
  publishedBy: "public-project-maintainer",
  publishedAt: "2026-08-02T20:20:00.000Z",
};

export const secureAssetIngestionPolicyV1: AssetIngestionPolicyV1 =
  deepFreeze({
    ...policyPayload,
    contentHash: hash(policyPayload as unknown as CanonicalValue),
  });

function assertPolicy(policy: AssetIngestionPolicyV1): void {
  if (
    policy.schemaVersion !== "asset-ingestion-policy.v1" ||
    policy.status !== "PUBLISHED" ||
    policy.contentHash !== hash({
      schemaVersion: policy.schemaVersion,
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      status: policy.status,
      maxUrlLength: policy.maxUrlLength,
      maxRedirects: policy.maxRedirects,
      memoryBudgetBytes: policy.memoryBudgetBytes,
      signatureBudgetBytes: policy.signatureBudgetBytes,
      maxConcurrentPerWorker: policy.maxConcurrentPerWorker,
      maxConcurrentPerHost: policy.maxConcurrentPerHost,
      maxConcurrentPerWorkspace: policy.maxConcurrentPerWorkspace,
      dnsTimeoutMs: policy.dnsTimeoutMs,
      connectTlsTimeoutMs: policy.connectTlsTimeoutMs,
      firstByteTimeoutMs: policy.firstByteTimeoutMs,
      idleReadTimeoutMs: policy.idleReadTimeoutMs,
      totalTimeoutMs: policy.totalTimeoutMs,
      minimumBytesPerSecond: policy.minimumBytesPerSecond,
      throughputGraceMs: policy.throughputGraceMs,
      maxAttempts: policy.maxAttempts,
      retryBaseDelayMs: policy.retryBaseDelayMs,
      retryMaxDelayMs: policy.retryMaxDelayMs,
      retryJitterRatio: policy.retryJitterRatio,
      maxBytesByAssetType: policy.maxBytesByAssetType,
      allowedMimeTypesByAssetType: policy.allowedMimeTypesByAssetType,
      publishedBy: policy.publishedBy,
      publishedAt: policy.publishedAt,
    })
  ) {
    return invalid("Asset ingestion policy is not the published immutable policy.");
  }
}

function parseAllowedUrl(
  value: unknown,
  profile: AssetFetchSourceProfileV1,
  policy: AssetIngestionPolicyV1,
): URL {
  assertSourceProfile(profile);
  if (typeof value !== "string" || value.length > policy.maxUrlLength) {
    return invalid(explanationByCode.ASSET_INGEST_URL_INVALID);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return invalid(explanationByCode.ASSET_INGEST_URL_INVALID);
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.hash !== "" ||
    parsed.port !== "" ||
    isIP(parsed.hostname) !== 0 ||
    !profile.exactHosts.includes(parsed.hostname) ||
    (!profile.allowQuery && parsed.search !== "")
  ) {
    return invalid(explanationByCode.ASSET_INGEST_SOURCE_NOT_ALLOWED);
  }
  return parsed;
}

function locationEvidence(parsed: URL): AssetFetchLocationEvidenceV1 {
  return Object.freeze({
    scheme: "https",
    host: parsed.hostname,
    port: 443,
    pathHash: createHash("sha256").update(parsed.pathname, "utf8").digest("hex"),
  });
}

export function prepareAssetFetchRequestV1(
  input: Readonly<{
    ingestionId: string;
    assetVersionId: string;
    workspaceId: string;
    assetType: SecureFetchAssetTypeV1;
    sourceUrl: string;
    sourceProfile: AssetFetchSourceProfileV1;
    policy?: AssetIngestionPolicyV1;
    expectedSha256?: string | null;
  }>,
): AssetFetchRequestV1 {
  const policy = input.policy ?? secureAssetIngestionPolicyV1;
  assertPolicy(policy);
  if (!secureFetchAssetTypesV1.includes(input.assetType)) {
    return invalid("Asset fetch request Asset type is invalid.");
  }
  if (input.workspaceId !== input.sourceProfile.workspaceId) {
    return invalid("Asset fetch SourceProfile must belong to the request Workspace.");
  }
  const parsed = parseAllowedUrl(input.sourceUrl, input.sourceProfile, policy);
  const expectedSha256 = input.expectedSha256 === undefined || input.expectedSha256 === null
    ? null
    : sha256(input.expectedSha256, "expectedSha256");
  return deepFreeze({
    schemaVersion: "asset-fetch-request.v1",
    ingestionId: text(input.ingestionId, "ingestionId"),
    assetVersionId: text(input.assetVersionId, "assetVersionId"),
    workspaceId: text(input.workspaceId, "workspaceId"),
    assetType: input.assetType,
    sourceUrl: parsed.toString(),
    sourceProfileId: input.sourceProfile.profileId,
    sourceProfileVersion: input.sourceProfile.profileVersion,
    sourceProfileHash: input.sourceProfile.contentHash,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    policyHash: policy.contentHash,
    maximumBytes: policy.maxBytesByAssetType[input.assetType],
    expectedSha256,
    auditLocation: locationEvidence(parsed),
  });
}

export function assertAssetFetchRedirectV1(
  input: Readonly<{
    redirectNumber: number;
    redirect: AssetFetchRedirectV1;
    sourceProfile: AssetFetchSourceProfileV1;
    policy?: AssetIngestionPolicyV1;
  }>,
): AssetFetchLocationEvidenceV1 {
  const policy = input.policy ?? secureAssetIngestionPolicyV1;
  assertPolicy(policy);
  if (!Number.isInteger(input.redirectNumber) || input.redirectNumber < 1 || input.redirectNumber > policy.maxRedirects) {
    return invalid(explanationByCode.ASSET_INGEST_REDIRECT_LIMIT_EXCEEDED);
  }
  if (![301, 302, 303, 307, 308].includes(input.redirect.statusCode)) {
    return invalid("Asset fetch redirect status is not supported.");
  }
  assertPublicAssetFetchAddress(input.redirect.peerAddress);
  return locationEvidence(parseAllowedUrl(input.redirect.targetUrl, input.sourceProfile, policy));
}

export function createAssetBinaryIdentityV1(
  workspaceId: string,
  digest: string,
): string {
  return `asset-binary-v1:${hash({
    workspaceId: text(workspaceId, "workspaceId"),
    sha256: sha256(digest, "sha256"),
  })}`;
}

function reason(code: AssetIngestionReasonCode): AssetIngestionReason {
  return Object.freeze({ code, explanation: explanationByCode[code] });
}

function dangerousMimeReason(value: string | null): AssetIngestionReasonCode | null {
  if (value === null) return null;
  if (value === "image/svg+xml" || value === "text/html" || value === "application/xhtml+xml" || value === "application/javascript" || value === "text/javascript") {
    return "ASSET_INGEST_ACTIVE_CONTENT_BLOCKED";
  }
  if (value === "application/zip" || value === "application/x-tar" || value === "application/gzip" || value === "application/x-7z-compressed" || value === "application/x-rar-compressed") {
    return "ASSET_INGEST_ARCHIVE_BLOCKED";
  }
  return null;
}

const extensionsByMimeType: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "image/jpeg": [".jpeg", ".jpg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "audio/aac": [".aac"],
  "audio/flac": [".flac"],
  "audio/mp4": [".m4a", ".mp4"],
  "audio/mpeg": [".mp3"],
  "audio/wav": [".wav"],
});

function decisionPayload(
  decision: Omit<AssetIngestionDecisionV1, "decisionHash">,
): CanonicalValue {
  return decision as unknown as CanonicalValue;
}

function assertQuarantineObjectKey(
  value: unknown,
  workspaceId: string,
): string {
  const objectKey = text(value, "quarantineObjectKey", 1_024);
  const prefix = `workspaces/${workspaceId}/quarantine/`;
  if (
    !objectKey.startsWith(prefix) ||
    objectKey.length === prefix.length ||
    objectKey.includes("://") ||
    objectKey.includes("?") ||
    objectKey.includes("#") ||
    objectKey.includes("\\") ||
    objectKey.split("/").some(
      (segment) =>
        segment === "" || segment === "." || segment === "..",
    )
  ) {
    return invalid(
      "quarantineObjectKey must be a private canonical Workspace quarantine key.",
    );
  }
  return objectKey;
}

export function evaluateAssetIngestionV1(
  input: EvaluateAssetIngestionV1Input,
): AssetIngestionDecisionV1 {
  assertPolicy(input.policy);
  if (
    input.request.policyHash !== input.policy.contentHash ||
    input.request.sourceProfileHash !== input.sourceProfile.contentHash ||
    input.request.workspaceId !== input.sourceProfile.workspaceId ||
    input.request.maximumBytes !== input.policy.maxBytesByAssetType[input.request.assetType]
  ) {
    return invalid("Asset ingestion request does not match its immutable policy and SourceProfile.");
  }
  assertPublicAssetFetchAddress(input.fetched.peerAddress);
  if (input.fetched.redirects.length > input.policy.maxRedirects) {
    return invalid(explanationByCode.ASSET_INGEST_REDIRECT_LIMIT_EXCEEDED);
  }
  const seenRedirectUrls = new Set([input.request.sourceUrl]);
  const redirectEvidence = input.fetched.redirects.map((redirect, index) => {
    const parsedTarget = parseAllowedUrl(
      redirect.targetUrl,
      input.sourceProfile,
      input.policy,
    ).toString();
    if (seenRedirectUrls.has(parsedTarget)) {
      return invalid("Asset fetch redirect chain must not contain a loop.");
    }
    seenRedirectUrls.add(parsedTarget);
    return Object.freeze({
      statusCode: redirect.statusCode,
      location: assertAssetFetchRedirectV1({
        redirectNumber: index + 1,
        redirect,
        sourceProfile: input.sourceProfile,
        policy: input.policy,
      }),
    });
  });
  const finalUrl = parseAllowedUrl(input.fetched.finalUrl, input.sourceProfile, input.policy);
  const expectedFinalUrl = input.fetched.redirects.at(-1)?.targetUrl ?? input.request.sourceUrl;
  if (finalUrl.toString() !== new URL(expectedFinalUrl).toString()) {
    return invalid(
      "Asset fetch final URL must equal the last independently validated hop.",
    );
  }
  const fetchedSha256 = sha256(input.fetched.sha256, "fetched sha256");
  const quarantineObjectKey = assertQuarantineObjectKey(
    input.fetched.quarantineObjectKey,
    input.request.workspaceId,
  );
  instant(input.fetched.completedAt, "completedAt");
  if (!assetContentParserStatuses.includes(input.inspection.parserStatus)) {
    return invalid("Asset inspection parserStatus is invalid.");
  }
  if (!assetMalwareScanStatuses.includes(input.inspection.malwareScanStatus)) {
    return invalid("Asset inspection malwareScanStatus is invalid.");
  }
  for (const [field, value] of [
    ["activeContentDetected", input.inspection.activeContentDetected],
    ["archiveDetected", input.inspection.archiveDetected],
    ["encryptedContentDetected", input.inspection.encryptedContentDetected],
    ["polyglotDetected", input.inspection.polyglotDetected],
  ] as const) {
    if (typeof value !== "boolean") {
      return invalid(`Asset inspection ${field} must be boolean.`);
    }
  }
  const detectedMimeType = input.inspection.detectedMimeType === null
    ? null
    : mimeType(input.inspection.detectedMimeType, "detectedMimeType");
  const declaredMimeType = input.fetched.declaredMimeType === null
    ? null
    : mimeType(input.fetched.declaredMimeType, "declaredMimeType");
  const normalizedExtension = input.inspection.extension === null
    ? null
    : input.inspection.extension.toLowerCase();
  if (normalizedExtension !== null && !extensionPattern.test(normalizedExtension)) {
    return invalid("Asset inspection extension must be canonical and bounded.");
  }
  const reasons: AssetIngestionReason[] = [];
  let status: AssetIngestionDecisionStatus = "APPROVED";
  const reject = (code: AssetIngestionReasonCode): void => {
    if (!reasons.some((item) => item.code === code)) reasons.push(reason(code));
    status = "REJECTED";
  };
  const quarantine = (code: AssetIngestionReasonCode): void => {
    if (!reasons.some((item) => item.code === code)) reasons.push(reason(code));
    if (status !== "REJECTED") status = "QUARANTINED";
  };
  const review = (code: AssetIngestionReasonCode): void => {
    if (!reasons.some((item) => item.code === code)) reasons.push(reason(code));
    if (status === "APPROVED") status = "REVIEW";
  };

  if (!Number.isSafeInteger(input.fetched.sizeBytes) || input.fetched.sizeBytes < 0) {
    return invalid("Fetched sizeBytes must be a non-negative safe integer.");
  }
  if (input.fetched.sizeBytes === 0) reject("ASSET_INGEST_EMPTY_FILE");
  if (input.fetched.sizeBytes > input.request.maximumBytes) reject("ASSET_INGEST_SIZE_LIMIT_EXCEEDED");
  if (
    input.fetched.declaredContentLength !== null &&
    input.fetched.declaredContentLength > input.request.maximumBytes
  ) {
    reject("ASSET_INGEST_SIZE_LIMIT_EXCEEDED");
  }
  if (
    input.fetched.declaredContentLength !== null &&
    (!Number.isSafeInteger(input.fetched.declaredContentLength) ||
      input.fetched.declaredContentLength < 0 ||
      input.fetched.declaredContentLength !== input.fetched.sizeBytes)
  ) {
    quarantine("ASSET_INGEST_CONTENT_LENGTH_INVALID");
  }
  if (input.request.expectedSha256 !== null && input.request.expectedSha256 !== fetchedSha256) {
    quarantine("ASSET_INGEST_CHECKSUM_MISMATCH");
  }
  if (input.inspection.activeContentDetected) reject("ASSET_INGEST_ACTIVE_CONTENT_BLOCKED");
  if (input.inspection.archiveDetected) reject("ASSET_INGEST_ARCHIVE_BLOCKED");
  if (input.inspection.encryptedContentDetected) reject("ASSET_INGEST_ENCRYPTED_FILE_BLOCKED");
  if (input.inspection.polyglotDetected) quarantine("ASSET_INGEST_POLYGLOT_SUSPECTED");
  if (input.inspection.parserStatus === "INVALID") quarantine("ASSET_INGEST_TRUNCATED");
  if (input.inspection.parserStatus === "AMBIGUOUS") quarantine("ASSET_INGEST_POLYGLOT_SUSPECTED");
  if (input.inspection.malwareScanStatus === "SUSPECTED") quarantine("ASSET_INGEST_MALWARE_SUSPECTED");
  if (input.inspection.malwareScanStatus === "UNAVAILABLE") quarantine("ASSET_INGEST_MALWARE_SCAN_UNAVAILABLE");

  const dangerous = dangerousMimeReason(detectedMimeType ?? declaredMimeType);
  if (dangerous !== null) reject(dangerous);
  const allowedMimeTypes = input.policy.allowedMimeTypesByAssetType[input.request.assetType];
  if (detectedMimeType === null || !allowedMimeTypes.includes(detectedMimeType)) {
    quarantine("ASSET_INGEST_TYPE_UNSUPPORTED");
  }
  if (declaredMimeType !== null && detectedMimeType !== null && declaredMimeType !== detectedMimeType) {
    quarantine("ASSET_INGEST_MIME_MISMATCH");
  }
  if (
    detectedMimeType !== null &&
    normalizedExtension !== null &&
    !(extensionsByMimeType[detectedMimeType] ?? []).includes(normalizedExtension)
  ) {
    quarantine("ASSET_INGEST_MIME_MISMATCH");
  }
  if (!input.provenanceComplete) review("ASSET_INGEST_PROVENANCE_REQUIRED");

  if (input.rightsDecision === null) {
    review("ASSET_INGEST_RIGHTS_NOT_ELIGIBLE");
  } else if (
    input.rightsDecision.assetVersionId !== input.request.assetVersionId ||
    input.rightsDecision.assetSha256 !== fetchedSha256
  ) {
    return invalid("RightsDecision must cover the fetched AssetVersion and checksum exactly.");
  } else if (input.rightsDecision.decision === "BLOCK") {
    reject("ASSET_INGEST_RIGHTS_NOT_ELIGIBLE");
  } else {
    try {
      assertRightsDecisionAllowsUse({
        decision: input.rightsDecision,
        assetVersionId: input.request.assetVersionId,
        workspaceId: input.request.workspaceId,
        channelProfileId: input.rightsContext.channelProfileId,
        usePurpose: "SEARCH",
        useContext: input.rightsContext.useContext,
        at: input.rightsContext.evaluatedAt,
      });
    } catch (error) {
      if (error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE") {
        review("ASSET_INGEST_RIGHTS_NOT_ELIGIBLE");
      } else {
        throw error;
      }
    }
  }

  if (status === "APPROVED") reasons.push(reason("ASSET_INGEST_ALLOWED"));
  const binaryIdentity = createAssetBinaryIdentityV1(input.request.workspaceId, fetchedSha256);
  const destinationObjectKey = status === "APPROVED"
    ? `workspaces/${input.request.workspaceId}/assets/${fetchedSha256}`
    : null;
  const evaluatedAt = instant(input.rightsContext.evaluatedAt, "evaluatedAt");
  const decisionWithoutHash: Omit<AssetIngestionDecisionV1, "decisionHash"> = {
    schemaVersion: "asset-ingestion-decision.v1",
    ingestionId: input.request.ingestionId,
    assetVersionId: input.request.assetVersionId,
    workspaceId: input.request.workspaceId,
    assetType: input.request.assetType,
    status,
    usable: status === "APPROVED",
    reasons: Object.freeze(reasons),
    sha256: fetchedSha256,
    sizeBytes: input.fetched.sizeBytes,
    detectedMimeType,
    quarantineObjectKey,
    destinationObjectKey,
    binaryIdentity,
    policyRef: Object.freeze({
      policyId: input.policy.policyId,
      policyVersion: input.policy.policyVersion,
      policyHash: input.policy.contentHash,
    }),
    sourceProfileRef: Object.freeze({
      profileId: input.sourceProfile.profileId,
      profileVersion: input.sourceProfile.profileVersion,
      profileHash: input.sourceProfile.contentHash,
    }),
    sourceEvidence: locationEvidence(finalUrl),
    redirectEvidence: Object.freeze(redirectEvidence),
    inspectorVersion: text(input.inspection.inspectorVersion, "inspectorVersion", 128),
    rightsDecisionId: input.rightsDecision?.decisionId ?? null,
    evaluatedAt,
  };
  return deepFreeze({
    ...decisionWithoutHash,
    decisionHash: hash(decisionPayload(decisionWithoutHash)),
  });
}

function safeDecisionClone(value: unknown, field: string): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    if (Object.keys(value).length !== value.length) {
      return invalid(`${field} must not be sparse.`);
    }
    return value.map((child, index) =>
      safeDecisionClone(child, `${field}[${index}]`),
    );
  }
  if (
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return invalid(`${field} must be a plain JSON value.`);
  }
  const clone: Record<string, unknown> = {};
  for (const [key, descriptor] of Object.entries(
    Object.getOwnPropertyDescriptors(value),
  )) {
    if (!("value" in descriptor)) {
      return invalid(`${field}.${key} must not be an accessor.`);
    }
    clone[key] = safeDecisionClone(
      descriptor.value,
      `${field}.${key}`,
    );
  }
  return clone;
}

function exactDecisionObject(
  value: unknown,
  field: string,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return invalid(`${field} must be a plain object.`);
  }
  const input = value as Record<string, unknown>;
  const actual = Object.keys(input).sort();
  const expected = [...keys].sort();
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    return invalid(`${field} contains unknown or missing properties.`);
  }
  return input;
}

function rehydrateLocationEvidence(
  value: unknown,
  field: string,
): AssetFetchLocationEvidenceV1 {
  const input = exactDecisionObject(value, field, [
    "scheme",
    "host",
    "port",
    "pathHash",
  ]);
  if (input.scheme !== "https" || input.port !== 443) {
    return invalid(`${field} must identify a canonical HTTPS location.`);
  }
  return Object.freeze({
    scheme: "https",
    host: text(input.host, `${field} host`, 253),
    port: 443,
    pathHash: sha256(input.pathHash, `${field} pathHash`),
  });
}

/** Strict immutable parser for persisted ingestion authority evidence. */
export function rehydrateAssetIngestionDecisionV1(
  value: unknown,
): AssetIngestionDecisionV1 {
  const cloned = safeDecisionClone(
    value,
    "Asset ingestion decision",
  );
  const root = exactDecisionObject(
    cloned,
    "Asset ingestion decision",
    [
      "schemaVersion",
      "ingestionId",
      "assetVersionId",
      "workspaceId",
      "assetType",
      "status",
      "usable",
      "reasons",
      "sha256",
      "sizeBytes",
      "detectedMimeType",
      "quarantineObjectKey",
      "destinationObjectKey",
      "binaryIdentity",
      "policyRef",
      "sourceProfileRef",
      "sourceEvidence",
      "redirectEvidence",
      "inspectorVersion",
      "rightsDecisionId",
      "evaluatedAt",
      "decisionHash",
    ],
  );
  if (
    root.schemaVersion !== "asset-ingestion-decision.v1" ||
    !secureFetchAssetTypesV1.includes(root.assetType as SecureFetchAssetTypeV1) ||
    !assetIngestionDecisionStatuses.includes(
      root.status as AssetIngestionDecisionStatus,
    )
  ) {
    return invalid("Asset ingestion decision enums are invalid.");
  }

  const workspaceId = text(root.workspaceId, "workspaceId");
  const assetVersionId = text(
    root.assetVersionId,
    "assetVersionId",
  );
  const status = root.status as AssetIngestionDecisionStatus;
  const usable = root.usable;
  if (
    typeof usable !== "boolean" ||
    usable !== (status === "APPROVED")
  ) {
    return invalid(
      "Asset ingestion decision usability does not match its status.",
    );
  }

  if (
    !Array.isArray(root.reasons) ||
    root.reasons.length < 1 ||
    root.reasons.length > assetIngestionReasonCodes.length
  ) {
    return invalid("Asset ingestion decision reasons are invalid.");
  }
  const seenReasons = new Set<AssetIngestionReasonCode>();
  const reasons = root.reasons.map((candidate, index) => {
    const item = exactDecisionObject(
      candidate,
      `Asset ingestion decision reasons[${index}]`,
      ["code", "explanation"],
    );
    const code = item.code as AssetIngestionReasonCode;
    if (
      !assetIngestionReasonCodes.includes(code) ||
      seenReasons.has(code) ||
      item.explanation !== explanationByCode[code]
    ) {
      return invalid("Asset ingestion decision reason is invalid.");
    }
    seenReasons.add(code);
    return Object.freeze({
      code,
      explanation: explanationByCode[code],
    });
  });
  if (
    (status === "APPROVED") !==
      (
        reasons.length === 1 &&
        reasons[0]?.code === "ASSET_INGEST_ALLOWED"
      )
  ) {
    return invalid(
      "Asset ingestion decision reasons do not match its status.",
    );
  }

  const digest = sha256(root.sha256, "sha256");
  if (
    !Number.isSafeInteger(root.sizeBytes) ||
    (root.sizeBytes as number) < 0
  ) {
    return invalid("sizeBytes must be a non-negative safe integer.");
  }
  const detectedMimeType = root.detectedMimeType === null
    ? null
    : mimeType(root.detectedMimeType, "detectedMimeType");
  const quarantineObjectKey = assertQuarantineObjectKey(
    root.quarantineObjectKey,
    workspaceId,
  );
  const expectedDestination =
    `workspaces/${workspaceId}/assets/${digest}`;
  const destinationObjectKey = root.destinationObjectKey === null
    ? null
    : text(root.destinationObjectKey, "destinationObjectKey", 1_024);
  if (
    usable
      ? destinationObjectKey !== expectedDestination
      : destinationObjectKey !== null
  ) {
    return invalid(
      "Asset ingestion destination does not match its approval state.",
    );
  }
  const binaryIdentity = text(
    root.binaryIdentity,
    "binaryIdentity",
    1_024,
  );
  if (
    binaryIdentity !==
      createAssetBinaryIdentityV1(workspaceId, digest)
  ) {
    return invalid("Asset ingestion binary identity is invalid.");
  }

  const policy = exactDecisionObject(
    root.policyRef,
    "Asset ingestion policyRef",
    ["policyId", "policyVersion", "policyHash"],
  );
  const sourceProfile = exactDecisionObject(
    root.sourceProfileRef,
    "Asset ingestion sourceProfileRef",
    ["profileId", "profileVersion", "profileHash"],
  );
  const policyRef = Object.freeze({
    policyId: text(policy.policyId, "policyRef policyId"),
    policyVersion: text(
      policy.policyVersion,
      "policyRef policyVersion",
      64,
    ),
    policyHash: sha256(policy.policyHash, "policyRef policyHash"),
  });
  const sourceProfileRef = Object.freeze({
    profileId: text(
      sourceProfile.profileId,
      "sourceProfileRef profileId",
    ),
    profileVersion: text(
      sourceProfile.profileVersion,
      "sourceProfileRef profileVersion",
      64,
    ),
    profileHash: sha256(
      sourceProfile.profileHash,
      "sourceProfileRef profileHash",
    ),
  });
  const sourceEvidence = rehydrateLocationEvidence(
    root.sourceEvidence,
    "Asset ingestion sourceEvidence",
  );
  if (!Array.isArray(root.redirectEvidence) || root.redirectEvidence.length > 3) {
    return invalid("Asset ingestion redirect evidence is invalid.");
  }
  const redirectEvidence = root.redirectEvidence.map(
    (candidate, index) => {
      const item = exactDecisionObject(
        candidate,
        `Asset ingestion redirectEvidence[${index}]`,
        ["statusCode", "location"],
      );
      if (![301, 302, 303, 307, 308].includes(item.statusCode as number)) {
        return invalid("Asset ingestion redirect status is invalid.");
      }
      return Object.freeze({
        statusCode: item.statusCode as number,
        location: rehydrateLocationEvidence(
          item.location,
          `Asset ingestion redirectEvidence[${index}] location`,
        ),
      });
    },
  );

  const decisionWithoutHash: Omit<
    AssetIngestionDecisionV1,
    "decisionHash"
  > = {
    schemaVersion: "asset-ingestion-decision.v1",
    ingestionId: text(root.ingestionId, "ingestionId"),
    assetVersionId,
    workspaceId,
    assetType: root.assetType as SecureFetchAssetTypeV1,
    status,
    usable,
    reasons: Object.freeze(reasons),
    sha256: digest,
    sizeBytes: root.sizeBytes as number,
    detectedMimeType,
    quarantineObjectKey,
    destinationObjectKey,
    binaryIdentity,
    policyRef,
    sourceProfileRef,
    sourceEvidence,
    redirectEvidence: Object.freeze(redirectEvidence),
    inspectorVersion: text(
      root.inspectorVersion,
      "inspectorVersion",
      128,
    ),
    rightsDecisionId: root.rightsDecisionId === null
      ? null
      : text(root.rightsDecisionId, "rightsDecisionId"),
    evaluatedAt: instant(root.evaluatedAt, "evaluatedAt"),
  };
  const decisionHash = sha256(root.decisionHash, "decisionHash");
  if (decisionHash !== hash(decisionPayload(decisionWithoutHash))) {
    return invalid(
      "Asset ingestion decision hash does not match its immutable content.",
    );
  }
  return deepFreeze({ ...decisionWithoutHash, decisionHash });
}
