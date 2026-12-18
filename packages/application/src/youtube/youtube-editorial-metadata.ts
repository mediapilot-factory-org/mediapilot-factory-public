import { createHash } from "node:crypto";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";
import type { YoutubeEditorialMetadataV1, YoutubeMetadataApprovalV1 } from "./youtube-video-details.contracts.js";

function invalid(): never {
  throw new StepExecutionError({ code: "YOUTUBE_METADATA_INVALID", classification: "PERMANENT", message: "Explicit approved YouTube metadata is invalid or inconsistent." });
}
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join("|") !== [...keys].sort().join("|")) return invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number, multiline = false): string {
  if (typeof value !== "string" || value.trim() !== value || value.length < 1
    || Array.from(value).length > max || value !== value.normalize("NFC")
    || (multiline ? /[\u0000-\u0008\u000b-\u001f\u007f<>]/u : /[\u0000-\u001f\u007f<>]/u).test(value)) return invalid();
  return value;
}
function timestamp(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return seconds < 3600 ? `${minutes}:${String(seconds % 60).padStart(2, "0")}`
    : `${Math.floor(seconds / 3600)}:${String(minutes % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
/** The selected editorial contract is distinct from the titles[] proposal schema. */
export function validateYoutubeMetadataV1(value: unknown, durationSeconds: number): YoutubeEditorialMetadataV1 {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return invalid();
  const raw = record(value, ["title", "description", "tags", "chapters", "categoryId"]);
  const title = text(raw.title, 100);
  const description = text(raw.description, 5000, true);
  if (Buffer.byteLength(description, "utf8") > 5000 || !Array.isArray(raw.tags) || raw.tags.length > 100) return invalid();
  const tags = raw.tags.map(item => text(item, 500));
  const tagLength = tags.reduce((length, tag, index) => length + Array.from(tag).length + (tag.includes(" ") ? 2 : 0) + (index ? 1 : 0), 0);
  if (tagLength > 500 || new Set(tags.map(tag => tag.toLocaleLowerCase("fr-FR"))).size !== tags.length) return invalid();
  if (!Array.isArray(raw.chapters) || raw.chapters.length > 100 || (raw.chapters.length > 0 && raw.chapters.length < 3)) return invalid();
  const chapters = raw.chapters.map(item => {
    const chapter = record(item, ["startSeconds", "title"]);
    if (typeof chapter.startSeconds !== "number" || !Number.isSafeInteger(chapter.startSeconds) || chapter.startSeconds < 0) return invalid();
    return Object.freeze({ startSeconds: chapter.startSeconds, title: text(chapter.title, 100) });
  });
  for (let i = 0; i < chapters.length; i++) {
    const chapter = chapters[i]!;
    const end = chapters[i + 1]?.startSeconds ?? durationSeconds;
    if ((i === 0 && chapter.startSeconds !== 0) || end - chapter.startSeconds < 10) return invalid();
  }
  if (chapters.length && !description.endsWith(chapters.map(chapter => `${timestamp(chapter.startSeconds)} ${chapter.title}`).join("\n"))) return invalid();
  const categoryId = raw.categoryId === null ? null : typeof raw.categoryId === "string" && /^[1-9][0-9]{0,3}$/u.test(raw.categoryId) ? raw.categoryId : invalid();
  return Object.freeze({ title, description, tags: Object.freeze(tags), chapters: Object.freeze(chapters), categoryId });
}
export function youtubeMetadataApprovalHashV1(value: Omit<YoutubeMetadataApprovalV1, "contentHash">): string {
  return createHash("sha256").update(canonicalizeJsonValue(value)).digest("hex");
}
export function rehydrateYoutubeMetadataApprovalV1(value: unknown, durationSeconds: number): YoutubeMetadataApprovalV1 {
  const raw = record(value, ["schemaVersion", "id", "workspaceId", "productionRunId", "storyId", "scriptVersionId", "scriptOutputHash", "approvedBy", "approvedAt", "metadata", "contentHash"]);
  if (raw.schemaVersion !== "youtube-metadata-approval.v1" || typeof raw.scriptOutputHash !== "string" || !/^[0-9a-f]{64}$/u.test(raw.scriptOutputHash)) return invalid();
  const approvedAt = text(raw.approvedAt, 32);
  if (!Number.isFinite(Date.parse(approvedAt)) || new Date(approvedAt).toISOString() !== approvedAt) return invalid();
  const approval = { schemaVersion: "youtube-metadata-approval.v1" as const, id: text(raw.id, 128), workspaceId: text(raw.workspaceId, 128), productionRunId: text(raw.productionRunId, 128), storyId: text(raw.storyId, 128), scriptVersionId: text(raw.scriptVersionId, 128), scriptOutputHash: raw.scriptOutputHash, approvedBy: text(raw.approvedBy, 128), approvedAt, metadata: validateYoutubeMetadataV1(raw.metadata, durationSeconds) };
  const contentHash = youtubeMetadataApprovalHashV1(approval);
  if (contentHash !== raw.contentHash) return invalid();
  return Object.freeze({ ...approval, contentHash });
}
