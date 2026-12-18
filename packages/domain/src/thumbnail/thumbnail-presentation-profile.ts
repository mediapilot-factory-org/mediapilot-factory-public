import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import type { RightsUseContextV1 } from "../rights/rights-policy.js";

export interface ThumbnailPresentationProfileV1 {
  readonly schemaVersion: "thumbnail-presentation-profile.v1";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly status: "PUBLISHED";
  readonly foreground: string;
  readonly background: string;
  readonly rightsUseContext: RightsUseContextV1;
  readonly titleSource: "APPROVED_STORY_TITLE";
  readonly publishedAt: string;
  readonly contentHash: string;
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const compare = (a: string, b: string): -1 | 0 | 1 => a < b ? -1 : a > b ? 1 : 0;
const canonical = (value: Json): string => value === null || typeof value === "boolean" || typeof value === "string" ? JSON.stringify(value) : typeof value === "number" ? Number.isFinite(value) ? JSON.stringify(value) : invalid("Numbers must be finite.") : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.keys(value as { readonly [key: string]: Json }).sort(compare).map((key) => `${JSON.stringify(key)}:${canonical((value as { readonly [key: string]: Json })[key]!)}`).join(",")}}`;
const hash = (value: Json): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");
const invalid = (message: string): never => { throw new DomainError("THUMBNAIL_TEMPLATE_INVALID", message); };
const text = (value: unknown, field: string, maximum = 256): string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value) ? value : invalid(`${field} must be canonical bounded text.`);
const colour = (value: unknown, field: string): string => typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value) ? value.toLowerCase() : invalid(`${field} must be #rrggbb.`);

function context(value: unknown): RightsUseContextV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("rightsUseContext must be an object.");
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).sort(compare).join("|") !== "attributionApplied|platform|territory|transformations") invalid("rightsUseContext keys are invalid.");
  if (!Array.isArray(raw.transformations) || raw.transformations.length > 32 || !raw.transformations.every((item) => typeof item === "string")) invalid("rightsUseContext transformations are invalid.");
  const transformations = (raw.transformations as unknown[]).map((item: unknown) => text(item, "rightsUseContext transformation")).sort(compare);
  if (new Set(transformations).size !== transformations.length || typeof raw.attributionApplied !== "boolean") invalid("rightsUseContext is invalid.");
  return Object.freeze({ platform: text(raw.platform, "rightsUseContext platform"), territory: text(raw.territory, "rightsUseContext territory"), transformations: Object.freeze(transformations), attributionApplied: raw.attributionApplied as boolean });
}

function instant(value: unknown): string {
  const result = text(value, "publishedAt", 64);
  if (new Date(result).toISOString() !== result) invalid("publishedAt must be canonical UTC.");
  return result;
}

export function createThumbnailPresentationProfileV1(input: Omit<ThumbnailPresentationProfileV1, "schemaVersion" | "contentHash">): ThumbnailPresentationProfileV1 {
  const normalized = {
    schemaVersion: "thumbnail-presentation-profile.v1" as const,
    profileId: text(input.profileId, "profileId"),
    profileVersion: text(input.profileVersion, "profileVersion", 64),
    workspaceId: text(input.workspaceId, "workspaceId"),
    channelProfileId: text(input.channelProfileId, "channelProfileId"),
    status: input.status === "PUBLISHED" ? "PUBLISHED" as const : invalid("status must be PUBLISHED."),
    foreground: colour(input.foreground, "foreground"),
    background: colour(input.background, "background"),
    rightsUseContext: context(input.rightsUseContext),
    titleSource: input.titleSource === "APPROVED_STORY_TITLE" ? "APPROVED_STORY_TITLE" as const : invalid("titleSource is invalid."),
    publishedAt: instant(input.publishedAt),
  };
  return Object.freeze({ ...normalized, contentHash: hash(normalized as unknown as Json) });
}

export function rehydrateThumbnailPresentationProfileV1(value: unknown): ThumbnailPresentationProfileV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid("Profile must be an object.");
  const raw = value as Record<string, unknown>;
  const keys = ["background", "channelProfileId", "contentHash", "foreground", "profileId", "profileVersion", "publishedAt", "rightsUseContext", "schemaVersion", "status", "titleSource", "workspaceId"];
  if (Object.keys(raw).sort(compare).join("|") !== keys.sort(compare).join("|")) invalid("Profile keys are invalid.");
  if (raw.schemaVersion !== "thumbnail-presentation-profile.v1") invalid("Profile schemaVersion is invalid.");
  const profile = createThumbnailPresentationProfileV1({
    profileId: raw.profileId as string, profileVersion: raw.profileVersion as string,
    workspaceId: raw.workspaceId as string, channelProfileId: raw.channelProfileId as string,
    status: raw.status as "PUBLISHED", foreground: raw.foreground as string, background: raw.background as string,
    rightsUseContext: raw.rightsUseContext as RightsUseContextV1, titleSource: raw.titleSource as "APPROVED_STORY_TITLE", publishedAt: raw.publishedAt as string,
  });
  if (raw.contentHash !== profile.contentHash) invalid("Profile contentHash is invalid.");
  return profile;
}
