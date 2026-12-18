import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import { officialVideoRenderProfileV1 } from "./video-render-policy.js";

export interface VideoConcatPolicyV1 {
  readonly schemaVersion: "video-concat-policy.v1";
  readonly policyVersion: "mediapilot.video-concat.v1";
  readonly profileContentHash: string;
  readonly strategy: "CONCAT_DEMUXER_STREAM_COPY";
  readonly bounds: Readonly<{
    readonly maximumSegments: 1_000;
    readonly maximumSegmentBytes: 67_108_864;
    readonly maximumMasterBytes: 1_073_741_824;
    readonly processTimeoutMs: 120_000;
    readonly maximumCapturedOutputBytes: 65_536;
    readonly maximumTimelineProbeOutputBytes: 67_108_864;
    readonly durationToleranceFrames: 1;
    readonly globalConcurrency: 1;
  }>;
  readonly contentHash: string;
}

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
function compare(left: string, right: string): -1 | 0 | 1 { return left < right ? -1 : left > right ? 1 : 0; }
function canonical(value: Canonical): string { if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value); if (typeof value === "number") { if (!Number.isFinite(value)) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", "Concat policy numbers must be finite."); return JSON.stringify(value); } if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`; return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`; }
function freeze<T>(value: T): T { if (value !== null && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
function assertSafeJson(value: unknown, field: string): void { if (value === null || typeof value === "string" || typeof value === "boolean") return; if (typeof value === "number") { if (!Number.isFinite(value)) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", `${field} contains a non-finite number.`); return; } if (typeof value !== "object") throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", `${field} is not JSON data.`); const prototype = Object.getPrototypeOf(value); if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", `${field} has a foreign prototype.`); const keys = Reflect.ownKeys(value); const descriptors = Object.getOwnPropertyDescriptors(value); if (keys.some((key) => typeof key !== "string")) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", `${field} contains symbol properties.`); const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[]; for (const key of dataKeys) { const descriptor = descriptors[key]; if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", `${field} contains non-data properties.`); assertSafeJson(descriptor.value, `${field}.${key}`); } if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", `${field} arrays must be dense.`); }

const payload = freeze({
  schemaVersion: "video-concat-policy.v1" as const,
  policyVersion: "mediapilot.video-concat.v1" as const,
  profileContentHash: officialVideoRenderProfileV1.contentHash,
  strategy: "CONCAT_DEMUXER_STREAM_COPY" as const,
  bounds: { maximumSegments: 1_000 as const, maximumSegmentBytes: 67_108_864 as const, maximumMasterBytes: 1_073_741_824 as const, processTimeoutMs: 120_000 as const, maximumCapturedOutputBytes: 65_536 as const, maximumTimelineProbeOutputBytes: 67_108_864 as const, durationToleranceFrames: 1 as const, globalConcurrency: 1 as const },
});

export const officialVideoConcatPolicyV1: VideoConcatPolicyV1 = freeze({ ...payload, contentHash: createHash("sha256").update(canonical(payload), "utf8").digest("hex") });

export function rehydrateVideoConcatPolicyV1(value: unknown): VideoConcatPolicyV1 {
  assertSafeJson(value, "VideoConcatPolicyV1");
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", "VideoConcatPolicyV1 must be an object.");
  if (canonical(value as Canonical) !== canonical(officialVideoConcatPolicyV1 as unknown as Canonical)) throw new DomainError("VIDEO_CONCAT_POLICY_INVALID", "VideoConcatPolicyV1 is not the published canonical policy.");
  return officialVideoConcatPolicyV1;
}
