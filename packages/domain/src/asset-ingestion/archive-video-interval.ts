import { DomainError } from "../errors.js";
import type { QuarantineVideoProbeV1 } from "./direct-image-acquisition.js";

export interface ArchiveVideoIntervalV1 {
  readonly startMs: number;
  readonly endMs: number;
}

export function normalizeArchiveVideoIntervalV1(value: unknown): ArchiveVideoIntervalV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 2 ||
    !Object.hasOwn(value, "startMs") || !Object.hasOwn(value, "endMs")) {
    throw new DomainError("RENDER_PLAN_INVALID", "Archive video interval requires exact start and end milliseconds.");
  }
  const { startMs, endMs } = value as Record<string, unknown>;
  if (typeof startMs !== "number" || typeof endMs !== "number" || !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs || endMs > 120_000) {
    throw new DomainError("RENDER_PLAN_INVALID", "Archive video interval is outside the bounded source timeline.");
  }
  return Object.freeze({ startMs, endMs });
}

export function archiveVideoProbeDurationMsV1(probe: QuarantineVideoProbeV1): number {
  const durationMs = BigInt(probe.durationTicks) * BigInt(probe.timeBaseNumerator) * 1_000n / BigInt(probe.timeBaseDenominator);
  if (durationMs <= 0n || durationMs > 120_000n) {
    throw new DomainError("ASSET_INGESTION_INVALID", "Archive video probe duration is outside the quarantine bounds.");
  }
  return Number(durationMs);
}

export function archiveVideoIntervalContainsV1(authority: ArchiveVideoIntervalV1, interval: ArchiveVideoIntervalV1): boolean {
  return authority.startMs <= interval.startMs && interval.endMs <= authority.endMs;
}
