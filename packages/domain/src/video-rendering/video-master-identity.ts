import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import { officialVideoConcatPolicyV1 } from "./video-concat-policy.js";
import { officialVideoRenderProfileV1 } from "./video-render-policy.js";

export interface VideoMasterIdentityV1 {
  readonly schemaVersion: "video-master-identity.v1";
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly renderPlanId: string;
  readonly freezeIdentity: string;
  readonly freezeContentHash: string;
  readonly validationReportContentHash: string;
  readonly renderProfileContentHash: string;
  readonly concatPolicyContentHash: string;
  readonly runtimeReportHash: string;
  readonly segments: readonly Readonly<{ readonly sceneId: string; readonly position: number; readonly frameCount: number; readonly durationMs: number; readonly renderIdentity: string; readonly manifestContentHash: string; readonly outputSha256: string; readonly outputBytes: number }> [];
  readonly identity: string;
}

export type CreateVideoMasterIdentityV1Input = Omit<VideoMasterIdentityV1, "schemaVersion" | "identity">;
type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
function invalid(message: string): never { throw new DomainError("VIDEO_MASTER_IDENTITY_INVALID", message); }
function compare(left: string, right: string): -1 | 0 | 1 { return left < right ? -1 : left > right ? 1 : 0; }
function canonical(value: Canonical): string { if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value); if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : invalid("Master identity numbers must be finite."); if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`; }
function hash(value: Canonical): string { return createHash("sha256").update(canonical(value), "utf8").digest("hex"); }
function text(value: unknown, field: string): string { if (typeof value !== "string" || value.length === 0 || value !== value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) invalid(`${field} must be canonical bounded text.`); return value; }
function sha(value: unknown, field: string): string { return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value) ? value : invalid(`${field} must be a lowercase SHA-256.`); }
function freeze<T>(value: T): T { if (value !== null && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
function assertSafeJson(value: unknown, field: string): void { if (value === null || typeof value === "string" || typeof value === "boolean") return; if (typeof value === "number") { if (!Number.isFinite(value)) invalid(`${field} contains a non-finite number.`); return; } if (typeof value !== "object") invalid(`${field} is not JSON data.`); const prototype = Object.getPrototypeOf(value); if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) invalid(`${field} has a foreign prototype.`); const keys = Reflect.ownKeys(value); const descriptors = Object.getOwnPropertyDescriptors(value); if (keys.some((key) => typeof key !== "string")) invalid(`${field} contains symbol properties.`); const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[]; for (const key of dataKeys) { const descriptor = descriptors[key]; if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) invalid(`${field} contains non-data properties.`); assertSafeJson(descriptor.value, `${field}.${key}`); } if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) invalid(`${field} arrays must be dense.`); }
function exactKeys(value: unknown, expected: readonly string[], field: string): Record<string, unknown> { if (value === null || typeof value !== "object" || Array.isArray(value)) invalid(`${field} must be an object.`); const actual = Object.keys(value).sort(compare); const wanted = [...expected].sort(compare); if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) invalid(`${field} properties are invalid.`); return value as Record<string, unknown>; }

export function computeVideoMasterIdentityV1(value: Omit<VideoMasterIdentityV1, "identity">): string { return `video-master.v1:${hash(value as unknown as Canonical)}`; }

export function createVideoMasterIdentityV1(input: CreateVideoMasterIdentityV1Input): VideoMasterIdentityV1 {
  if (!Array.isArray(input.segments) || input.segments.length < 1 || input.segments.length > officialVideoConcatPolicyV1.bounds.maximumSegments) invalid("Master identity requires a bounded non-empty segment list.");
  const segments = input.segments.map((segment, index) => {
    if (segment === null || typeof segment !== "object" || !Number.isSafeInteger(segment.position) || segment.position !== index + 1 || !Number.isSafeInteger(segment.frameCount) || segment.frameCount < 1 || !Number.isSafeInteger(segment.durationMs) || segment.durationMs < 1 || !Number.isSafeInteger(segment.outputBytes) || segment.outputBytes < 1 || segment.outputBytes > officialVideoConcatPolicyV1.bounds.maximumSegmentBytes) invalid("Master identity segment order, duration, frame count, or size is invalid.");
    return freeze({ sceneId: text(segment.sceneId, "segment.sceneId"), position: segment.position, frameCount: segment.frameCount, durationMs: segment.durationMs, renderIdentity: text(segment.renderIdentity, "segment.renderIdentity"), manifestContentHash: sha(segment.manifestContentHash, "segment.manifestContentHash"), outputSha256: sha(segment.outputSha256, "segment.outputSha256"), outputBytes: segment.outputBytes });
  });
  if (new Set(segments.map((segment) => segment.sceneId)).size !== segments.length) invalid("Master identity segment scenes must be unique.");
  const payload = freeze({ schemaVersion: "video-master-identity.v1" as const, workspaceId: text(input.workspaceId, "workspaceId"), channelProfileId: text(input.channelProfileId, "channelProfileId"), renderPlanId: text(input.renderPlanId, "renderPlanId"), freezeIdentity: text(input.freezeIdentity, "freezeIdentity"), freezeContentHash: sha(input.freezeContentHash, "freezeContentHash"), validationReportContentHash: sha(input.validationReportContentHash, "validationReportContentHash"), renderProfileContentHash: input.renderProfileContentHash === officialVideoRenderProfileV1.contentHash ? officialVideoRenderProfileV1.contentHash : invalid("Master identity render profile is not published."), concatPolicyContentHash: input.concatPolicyContentHash === officialVideoConcatPolicyV1.contentHash ? officialVideoConcatPolicyV1.contentHash : invalid("Master identity concat policy is not published."), runtimeReportHash: sha(input.runtimeReportHash, "runtimeReportHash"), segments });
  return freeze({ ...payload, identity: computeVideoMasterIdentityV1(payload) });
}

export function rehydrateVideoMasterIdentityV1(value: unknown): VideoMasterIdentityV1 {
  assertSafeJson(value, "VideoMasterIdentityV1");
  const root = exactKeys(value, ["schemaVersion", "workspaceId", "channelProfileId", "renderPlanId", "freezeIdentity", "freezeContentHash", "validationReportContentHash", "renderProfileContentHash", "concatPolicyContentHash", "runtimeReportHash", "segments", "identity"], "VideoMasterIdentityV1");
  if (root.schemaVersion !== "video-master-identity.v1" || !Array.isArray(root.segments)) invalid("VideoMasterIdentityV1 schema or segments are invalid.");
  for (const segment of root.segments) exactKeys(segment, ["sceneId", "position", "frameCount", "durationMs", "renderIdentity", "manifestContentHash", "outputSha256", "outputBytes"], "VideoMasterIdentityV1 segment");
  const { schemaVersion: _schemaVersion, identity, ...input } = root;
  const normalized = createVideoMasterIdentityV1(input as unknown as CreateVideoMasterIdentityV1Input);
  if (identity !== normalized.identity || canonical(value as Canonical) !== canonical(normalized as unknown as Canonical)) invalid("VideoMasterIdentityV1 identity or canonical content is invalid.");
  return normalized;
}
