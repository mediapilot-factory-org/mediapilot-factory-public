import { createHash } from "node:crypto";
import { DomainError, type DomainErrorCode, type ScriptOutputV1 } from "@mediapilot/domain";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import { assertPreparedScriptPromptContextV1 } from "../story/build-story-prompt-context.js";
import type { PreparedStoryPromptContextV1 } from "../story/story-prompt-context.js";
import { createScriptOutputSchemaV1, createScriptOutputValidationContextV1 } from "../script/script-output-schema-v1.js";

export interface EditorialTarget {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly storyVersion: number;
  readonly factsVersion: number;
  readonly promptVersionId: string;
  readonly inputHash: string;
  readonly correlationId: string;
}
export interface EditorialDossier {
  readonly schemaVersion: "editorial-dossier.v1";
  readonly editorialId: string;
  readonly revision: number;
  readonly target: EditorialTarget;
  readonly subject: string;
  readonly angle: string;
  readonly audience: string;
  readonly language: string;
  readonly sources: readonly Readonly<{ sourceItemId: string; url: string; title: string; factIds: readonly string[] }>[];
  readonly script: ScriptOutputV1;
  readonly youtube: Readonly<{ titles: readonly string[]; description: string; thumbnailIdeas: readonly string[] }>;
  readonly provenance: Readonly<{ origin: "CHATGPT" | "CODEX" | "OPENAI_API"; model: string | null; reference: string }>;
  readonly validationStatus: "PENDING_REVIEW";
  readonly contentHash: string;
}
export function editorialInvalid(code: DomainErrorCode, field: string): never {
  throw new DomainError(code, "Editorial dossier authority is invalid.", { field });
}
function object(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== [...keys].sort().join(",")) {
    return editorialInvalid("EDITORIAL_DOSSIER_INVALID", field);
  }
  return value as Record<string, unknown>;
}
function text(value: unknown, field: string, maximum = 10_000): asserts value is string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > maximum) {
    editorialInvalid("EDITORIAL_DOSSIER_INVALID", field);
  }
}
function texts(value: unknown, field: string, maximum: number): asserts value is string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maximum) editorialInvalid("EDITORIAL_DOSSIER_INVALID", field);
  for (const item of value) text(item, field);
  if (new Set(value).size !== value.length) editorialInvalid("EDITORIAL_DOSSIER_INVALID", field);
}
export function dossierContentHash(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "content");
  const { contentHash: _excluded, ...payload } = value as Record<string, unknown>;
  return createHash("sha256").update(canonicalizeJsonValue(payload), "utf8").digest("hex");
}
export function editorialTarget(context: PreparedStoryPromptContextV1, correlationId: string): EditorialTarget {
  const prepared = assertPreparedScriptPromptContextV1(context);
  text(correlationId, "correlationId", 128);
  return Object.freeze({ workspaceId: prepared.snapshot.workspaceId,
    channelProfileId: prepared.snapshot.channelProfile.id, storyId: prepared.snapshot.story.id,
    storyVersion: prepared.storyVersion, factsVersion: prepared.factsVersion,
    promptVersionId: prepared.promptVersionId, inputHash: prepared.inputHash, correlationId });
}
// Correlation is checked separately: a new run cannot evade the single generation claim.
export function editorialTargetKey(target: EditorialTarget): string {
  const { correlationId: _correlation, ...identity } = target;
  return createHash("sha256").update(canonicalizeJsonValue(identity), "utf8").digest("hex");
}
export function parseEditorialDossier(value: unknown, context: PreparedStoryPromptContextV1, correlationId: string): EditorialDossier {
  const prepared = assertPreparedScriptPromptContextV1(context);
  const dossier = object(value, ["schemaVersion", "editorialId", "revision", "target", "subject", "angle", "audience", "language", "sources", "script", "youtube", "provenance", "validationStatus", "contentHash"], "dossier");
  if (dossier.schemaVersion !== "editorial-dossier.v1") return editorialInvalid("EDITORIAL_DOSSIER_VERSION_UNSUPPORTED", "schemaVersion");
  if (dossier.validationStatus !== "PENDING_REVIEW") return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "validationStatus");
  if (typeof dossier.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(dossier.contentHash) || dossier.contentHash !== dossierContentHash(dossier)) return editorialInvalid("EDITORIAL_DOSSIER_HASH_MISMATCH", "contentHash");
  const expected = editorialTarget(prepared, correlationId);
  const target = object(dossier.target, Object.keys(expected), "target");
  if (canonicalizeJsonValue(target) !== canonicalizeJsonValue(expected)) return editorialInvalid("EDITORIAL_DOSSIER_TARGET_MISMATCH", "target");
  text(dossier.editorialId, "editorialId", 128);
  if (!Number.isSafeInteger(dossier.revision) || (dossier.revision as number) < 1) editorialInvalid("EDITORIAL_DOSSIER_INVALID", "revision");
  text(dossier.subject, "subject", 500);
  if (dossier.angle !== prepared.payload.angle || dossier.audience !== prepared.payload.audience || dossier.language !== prepared.language) return editorialInvalid("EDITORIAL_DOSSIER_TARGET_MISMATCH", "editorial");
  if (!Array.isArray(dossier.sources) || dossier.sources.length < 1 || dossier.sources.length > 100) return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "sources");
  const sourceIds = new Set<string>();
  const coveredFacts = new Set<string>();
  for (const candidate of dossier.sources) {
    const source = object(candidate, ["sourceItemId", "url", "title", "factIds"], "source");
    text(source.sourceItemId, "sourceItemId", 128); text(source.title, "source.title", 500); text(source.url, "source.url", 2048);
    let url: URL;
    try { url = new URL(source.url); } catch { return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "source.url"); }
    if (url.protocol !== "https:" || url.username || url.password || url.hash || !prepared.snapshot.authorizedSources.includes(source.sourceItemId) || sourceIds.has(source.sourceItemId)) return editorialInvalid("EDITORIAL_DOSSIER_SOURCE_MISMATCH", "source");
    texts(source.factIds, "source.factIds", 100);
    for (const id of source.factIds) {
      if (!prepared.facts.some(fact => fact.id === id && fact.sourceIds.includes(source.sourceItemId as string))) return editorialInvalid("EDITORIAL_DOSSIER_SOURCE_MISMATCH", "source.factIds");
      coveredFacts.add(id);
    }
    sourceIds.add(source.sourceItemId);
  }
  const youtube = object(dossier.youtube, ["titles", "description", "thumbnailIdeas"], "youtube");
  texts(youtube.titles, "youtube.titles", 5); text(youtube.description, "youtube.description", 5000); texts(youtube.thumbnailIdeas, "youtube.thumbnailIdeas", 5);
  const provenance = object(dossier.provenance, ["origin", "model", "reference"], "provenance");
  if (!["CODEX", "CHATGPT", "OPENAI_API"].includes(provenance.origin as string)) return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "provenance.origin");
  if (provenance.model !== null) text(provenance.model, "provenance.model", 128);
  text(provenance.reference, "provenance.reference", 500);
  const validation = createScriptOutputValidationContextV1(prepared.payload.editorialRules?.forbiddenPatterns, [prepared.systemInstruction, prepared.developerInstruction]);
  const script = createScriptOutputSchemaV1({ outputSchema: prepared.outputSchema, modelPolicy: prepared.modelPolicy,
    allowedFactIds: prepared.facts.map(fact => fact.id), forbiddenPatterns: validation.forbiddenPatterns,
    documentary: prepared.documentaryDuration !== undefined }).parse(dossier.script);
  if (script.sections.some(section => section.factIds.some(id => !coveredFacts.has(id)))) return editorialInvalid("EDITORIAL_DOSSIER_SOURCE_MISMATCH", "script.factIds");
  // Canonical JSON copy prevents mutation of a caller-owned envelope after validation.
  return JSON.parse(canonicalizeJsonValue({ ...dossier, script })) as EditorialDossier;
}

/** Revision identity does not contain the output hash or replace the historical base key. */
export function editorialRevisionTargetKey(dossier: EditorialDossier): string {
  return createHash("sha256").update(canonicalizeJsonValue({
    targetKey: editorialTargetKey(dossier.target), editorialId: dossier.editorialId, revision: dossier.revision,
  }), "utf8").digest("hex");
}
