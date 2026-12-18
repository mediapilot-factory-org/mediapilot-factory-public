import { createHash } from "node:crypto";

import { officialNarrationAudioQualityPolicyV1 } from "../audio-quality/audio-quality.js";
import { DomainError } from "../errors.js";
import { evaluatePolicyV1, publishPolicyVersionV1, type CanonicalJsonValue, type PolicyEvaluationReportV1, type PolicyRuleEvaluationV1, type PolicyRuleEvaluatorV1 } from "../policy-engine/policy-engine.js";
import { officialSubtitleRenderPolicyV1 } from "../video-rendering/subtitle-policy.js";
import { rehydrateTemplateVersionV1, type TemplateVersionV1 } from "../template/template-version.js";

export const technicalGateKeysV1 = Object.freeze(["AUDIO_EVIDENCE", "AUDIO_QUALITY", "VIDEO", "DURATION_EVIDENCE", "DURATION_RANGE", "FILE"] as const);
export type TechnicalGateKeyV1 = (typeof technicalGateKeysV1)[number];
export type TechnicalGateEvidenceStatusV1 = "VALID" | "MISSING" | "INVALID";
export interface TechnicalGateObservationsV1 {
  readonly schemaVersion: "technical-gate-observations.v1";
  readonly workspaceId: string;
  readonly audio: Readonly<{ readonly evidenceStatus: TechnicalGateEvidenceStatusV1; readonly entirelySilent: boolean | null; readonly decision: "PASS" | "WARNING" | "FAIL" | null; readonly assessmentHash: string | null }>;
  readonly video: Readonly<{ readonly evidenceStatus: TechnicalGateEvidenceStatusV1; readonly verdict: "PASS" | "FAIL" | null; readonly qualityReportHash: string | null }>;
  readonly duration: Readonly<{ readonly evidenceStatus: TechnicalGateEvidenceStatusV1; readonly durationMs: number | null }>;
  readonly file: Readonly<{ readonly evidenceStatus: TechnicalGateEvidenceStatusV1; readonly declaredSha256: string | null; readonly declaredBytes: number | null; readonly observedSha256: string | null; readonly observedBytes: number | null }>;
  readonly contentHash: string;
}
export interface CreateTechnicalGateObservationsV1Input extends Omit<TechnicalGateObservationsV1, "contentHash"> {}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type RecordValue = Record<string, unknown>;
const shaPattern = /^[0-9a-f]{64}$/u;
const compareCanonicalText = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
const fail = (message: string): never => { throw new DomainError("TECHNICAL_GATE_EVIDENCE_INVALID", message); };

function canonical(value: Json): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : fail("Evidence contains a non-finite number.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const objectValue = value as { readonly [key: string]: Json };
  return `{${Object.keys(objectValue).sort(compareCanonicalText).map((key) => `${JSON.stringify(key)}:${canonical(objectValue[key]!)}`).join(",")}}`;
}
const hash = (value: Json): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");
function freeze<T>(value: T): T { if (value !== null && typeof value === "object" && !Object.isFrozen(value)) { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }

/** Copies only canonical JSON data properties, so validation never invokes a caller getter. */
function normalizeSafeJson(value: unknown, field: string, ancestors = new WeakSet<object>()): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : fail(`${field} numbers must be finite.`);
  if (typeof value !== "object") return fail(`${field} must contain JSON values only.`);
  if (ancestors.has(value)) return fail(`${field} must not contain circular references.`);
  ancestors.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string")) return fail(`${field} must not contain symbol properties.`);
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) return fail(`${field} must be a canonical array.`);
      const names = keys as string[];
      if (names.length !== value.length + 1 || !names.includes("length") || Array.from({ length: value.length }, (_, index) => String(index)).some((key) => !names.includes(key))) return fail(`${field} must be a dense canonical array.`);
      const result: Json[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return fail(`${field}[${index}] must be an enumerable data item.`);
        result.push(normalizeSafeJson(descriptor.value, `${field}[${index}]`, ancestors));
      }
      return freeze(result);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return fail(`${field} must be a plain object.`);
    const result: Record<string, Json> = Object.create(null) as Record<string, Json>;
    for (const key of (keys as string[]).sort(compareCanonicalText)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return fail(`${field}.${key} must be an enumerable data property.`);
      Object.defineProperty(result, key, { value: normalizeSafeJson(descriptor.value, `${field}.${key}`, ancestors), enumerable: true, configurable: true, writable: true });
    }
    return freeze(result);
  } finally { ancestors.delete(value); }
}
function record(value: unknown, keys: readonly string[], field: string): RecordValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail(`${field} has a foreign shape.`);
  const actual = Reflect.ownKeys(value);
  const wanted = [...keys].sort(compareCanonicalText);
  if (actual.some((key) => typeof key !== "string") || actual.length !== wanted.length || (actual as string[]).sort(compareCanonicalText).some((key, index) => key !== wanted[index])) return fail(`${field} properties are invalid.`);
  for (const key of actual as string[]) { const descriptor = Object.getOwnPropertyDescriptor(value, key); if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return fail(`${field} must contain enumerable data properties only.`); }
  return value as RecordValue;
}
const text = (value: unknown, field: string): string => typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value) ? value : fail(`${field} is not bounded canonical text.`);
const sha = (value: unknown, field: string): string => typeof value === "string" && shaPattern.test(value) ? value : fail(`${field} is not a SHA-256.`);
const durationMs = (value: unknown, field: string): number => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fail(`${field} must be a strictly positive safe integer.`);
const fileBytes = (value: unknown, field: string): number => typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= officialSubtitleRenderPolicyV1.bounds.maximumOutputBytes ? value : fail(`${field} is outside officialSubtitleRenderPolicyV1.bounds.maximumOutputBytes.`);
const status = (value: unknown, field: string): TechnicalGateEvidenceStatusV1 => value === "VALID" || value === "MISSING" || value === "INVALID" ? value : fail(`${field} is invalid.`);
const optional = <T>(value: unknown, normalize: (entry: unknown, field: string) => T, field: string): T | null => value === null ? null : normalize(value, field);

function normalizeInput(value: unknown): Omit<TechnicalGateObservationsV1, "contentHash"> {
  const root = record(normalizeSafeJson(value, "Technical gate observations"), ["schemaVersion", "workspaceId", "audio", "video", "duration", "file"], "Technical gate observations");
  if (root.schemaVersion !== "technical-gate-observations.v1") fail("Technical gate observations schemaVersion is invalid.");
  const audio = record(root.audio, ["evidenceStatus", "entirelySilent", "decision", "assessmentHash"], "Audio observations");
  const video = record(root.video, ["evidenceStatus", "verdict", "qualityReportHash"], "Video observations");
  const duration = record(root.duration, ["evidenceStatus", "durationMs"], "Duration observations");
  const file = record(root.file, ["evidenceStatus", "declaredSha256", "declaredBytes", "observedSha256", "observedBytes"], "File observations");
  const normalized = freeze({
    schemaVersion: "technical-gate-observations.v1" as const, workspaceId: text(root.workspaceId, "workspaceId"),
    audio: freeze({ evidenceStatus: status(audio.evidenceStatus, "audio.evidenceStatus"), entirelySilent: optional(audio.entirelySilent, (entry, name) => typeof entry === "boolean" ? entry : fail(`${name} is invalid.`), "audio.entirelySilent"), decision: optional(audio.decision, (entry, name): "PASS" | "WARNING" | "FAIL" => entry === "PASS" || entry === "WARNING" || entry === "FAIL" ? entry : fail(`${name} is invalid.`), "audio.decision"), assessmentHash: optional(audio.assessmentHash, sha, "audio.assessmentHash") }),
    video: freeze({ evidenceStatus: status(video.evidenceStatus, "video.evidenceStatus"), verdict: optional(video.verdict, (entry, name): "PASS" | "FAIL" => entry === "PASS" || entry === "FAIL" ? entry : fail(`${name} is invalid.`), "video.verdict"), qualityReportHash: optional(video.qualityReportHash, sha, "video.qualityReportHash") }),
    duration: freeze({ evidenceStatus: status(duration.evidenceStatus, "duration.evidenceStatus"), durationMs: optional(duration.durationMs, durationMs, "duration.durationMs") }),
    file: freeze({ evidenceStatus: status(file.evidenceStatus, "file.evidenceStatus"), declaredSha256: optional(file.declaredSha256, sha, "file.declaredSha256"), declaredBytes: optional(file.declaredBytes, fileBytes, "file.declaredBytes"), observedSha256: optional(file.observedSha256, sha, "file.observedSha256"), observedBytes: optional(file.observedBytes, fileBytes, "file.observedBytes") }),
  });
  for (const [field, entry] of [["audio", normalized.audio], ["video", normalized.video], ["duration", normalized.duration], ["file", normalized.file]] as const) {
    const values = Object.entries(entry).filter(([key]) => key !== "evidenceStatus").map(([, child]) => child);
    if (entry.evidenceStatus === "VALID" && values.some((child) => child === null)) fail(`${field} observations are incomplete.`);
    if (entry.evidenceStatus !== "VALID" && values.some((child) => child !== null)) fail(`${field} observations must not carry unverifiable values.`);
  }
  return normalized;
}

export function createTechnicalGateObservationsV1(input: CreateTechnicalGateObservationsV1Input): TechnicalGateObservationsV1 { const payload = normalizeInput(input); return freeze({ ...payload, contentHash: hash(payload as Json) }); }
export function rehydrateTechnicalGateObservationsV1(value: unknown): TechnicalGateObservationsV1 {
  const root = record(normalizeSafeJson(value, "Technical gate observations"), ["schemaVersion", "workspaceId", "audio", "video", "duration", "file", "contentHash"], "Technical gate observations");
  const payload = normalizeInput({ schemaVersion: root.schemaVersion, workspaceId: root.workspaceId, audio: root.audio, video: root.video, duration: root.duration, file: root.file });
  const contentHash = sha(root.contentHash, "contentHash");
  if (contentHash !== hash(payload as Json) || canonical(root as Json) !== canonical({ ...payload, contentHash } as Json)) fail("Technical gate observations contentHash or canonical content diverges.");
  return freeze({ ...payload, contentHash });
}

const duration = officialNarrationAudioQualityPolicyV1.duration;
const policyConfig = freeze({ observationsSchemaVersion: "technical-gate-observations.v1", audioQualityPolicy: { policyId: officialNarrationAudioQualityPolicyV1.policyId, policyVersion: officialNarrationAudioQualityPolicyV1.policyVersion, contentHash: officialNarrationAudioQualityPolicyV1.contentHash }, duration: { minimumMs: duration.minimumDesiredMs, maximumMs: duration.maximumDesiredMs }, subtitlePolicy: { contentHash: officialSubtitleRenderPolicyV1.contentHash, maximumOutputBytes: officialSubtitleRenderPolicyV1.bounds.maximumOutputBytes }, ffprobeReportSchemaVersion: "ffprobe-quality-report.v1" });
const impact = (gateKey: TechnicalGateKeyV1) => gateKey === "AUDIO_QUALITY" || gateKey === "DURATION_RANGE" ? "WARNING" as const : "BLOCKING" as const;
export const technicalGatePolicyV1 = publishPolicyVersionV1({ schemaVersion: "policy-version.v1", policyId: "mediapilot.technical-master-gates", policyVersion: "1.0.0", status: "PUBLISHED", rules: technicalGateKeysV1.map((gateKey) => ({ ruleId: `technical.${gateKey.toLowerCase().replaceAll("_", "-")}`, ruleVersion: "1.0.0", impact: impact(gateKey), config: { gateKey, ...policyConfig } })) });

const observations = (value: TechnicalGateObservationsV1): TechnicalGateObservationsV1 => rehydrateTechnicalGateObservationsV1(value);
const result = (outcome: "PASS" | "FAIL", explanationCode: string, explanation: string, correctiveAction: string | null, evidence: CanonicalJsonValue): PolicyRuleEvaluationV1 => ({ outcome, explanationCode, explanation, correctiveAction, evidence });
const documentaryPolicyVersion = "1.1.0";
const durationRuleId = "technical.duration-range";

interface DocumentaryDurationGate {
  readonly config: Omit<typeof policyConfig, "duration"> & {
    readonly duration: { readonly minimumMs: number; readonly maximumMs: number };
  };
  readonly frozenTemplate: { readonly templateVersionId: string; readonly contentHash: string };
}

function gateEvidence(
  input: TechnicalGateObservationsV1,
  gateKey: TechnicalGateKeyV1,
  documentary?: DocumentaryDurationGate,
): CanonicalJsonValue {
  const historical = {
    observationsHash: input.contentHash,
    gateKey,
    observations: input as unknown as CanonicalJsonValue,
    policy: policyConfig as unknown as CanonicalJsonValue,
  };
  return documentary === undefined ? historical : {
    ...historical,
    policy: documentary.config as unknown as CanonicalJsonValue,
    frozenTemplate: documentary.frozenTemplate,
  };
}

function evaluator(
  gateKey: TechnicalGateKeyV1,
  documentary?: DocumentaryDurationGate,
): PolicyRuleEvaluatorV1<TechnicalGateObservationsV1> {
  return { ruleId: `technical.${gateKey.toLowerCase().replaceAll("_", "-")}`, ruleVersion: documentary === undefined ? "1.0.0" : documentaryPolicyVersion, evaluate: ({ input }) => {
    const source = observations(input); const evidence = gateEvidence(source, gateKey, documentary);
    if (gateKey === "AUDIO_EVIDENCE") { const pass = source.audio.evidenceStatus === "VALID" && source.audio.entirelySilent === false && source.audio.decision !== "FAIL"; return pass ? result("PASS", "TECHNICAL_AUDIO_EVIDENCE_PASS", "Audio Quality evidence is valid and non-silent.", null, evidence) : result("FAIL", source.audio.evidenceStatus === "VALID" && source.audio.entirelySilent ? "TECHNICAL_AUDIO_SILENT" : source.audio.evidenceStatus === "VALID" ? "TECHNICAL_AUDIO_QUALITY_FAIL" : "TECHNICAL_AUDIO_EVIDENCE_INVALID", "Audio evidence is missing, invalid, silent, or carries an authoritative FAIL.", "Obtain a valid non-silent Audio Quality assessment; do not repair the master in place.", evidence); }
    if (gateKey === "AUDIO_QUALITY") return source.audio.evidenceStatus === "VALID" && source.audio.entirelySilent === false && source.audio.decision === "WARNING" ? result("FAIL", "TECHNICAL_AUDIO_REVIEW_REQUIRED", "Authoritative Audio Quality requires review.", "Review the Audio Quality warning; do not rewrite it as a blocking failure.", evidence) : result("PASS", "TECHNICAL_AUDIO_REVIEW_NOT_REQUIRED", "Audio Quality does not require review.", null, evidence);
    if (gateKey === "VIDEO") { const pass = source.video.evidenceStatus === "VALID" && source.video.verdict === "PASS"; return pass ? result("PASS", "TECHNICAL_VIDEO_PASS", "ffprobe QC evidence is PASS.", null, evidence) : result("FAIL", source.video.evidenceStatus === "VALID" ? "TECHNICAL_VIDEO_QC_FAIL" : "TECHNICAL_VIDEO_EVIDENCE_INVALID", "Video QC evidence is missing, invalid, or FAIL.", "Produce a new master with valid ffprobe QC evidence.", evidence); }
    if (gateKey === "DURATION_EVIDENCE") return source.duration.evidenceStatus === "VALID" ? result("PASS", "TECHNICAL_DURATION_EVIDENCE_PASS", "Duration evidence is present.", null, evidence) : result("FAIL", "TECHNICAL_DURATION_EVIDENCE_INVALID", "Duration evidence is missing or invalid.", "Produce a new measured master; do not stretch or truncate the media.", evidence);
    if (gateKey === "DURATION_RANGE") {
      const value = source.duration.durationMs;
      const minimumMs = documentary?.config.duration.minimumMs ?? duration.minimumDesiredMs;
      const maximumMs = documentary?.config.duration.maximumMs ?? duration.maximumDesiredMs;
      const review = source.duration.evidenceStatus === "VALID" && value !== null && (value < minimumMs || value > maximumMs);
      if (documentary !== undefined) {
        return review
          ? result("FAIL", "TECHNICAL_DURATION_REVIEW_REQUIRED", "Master duration is outside the frozen documentary template's range and requires review.", "Review the measured duration; do not stretch or truncate the media.", evidence)
          : result("PASS", "TECHNICAL_DURATION_REVIEW_NOT_REQUIRED", "Master duration does not require documentary duration review.", null, evidence);
      }
      return review ? result("FAIL", "TECHNICAL_DURATION_REVIEW_REQUIRED", "Master duration is outside S6's desired range and requires review.", "Review the duration under S6; do not stretch or truncate the media.", evidence) : result("PASS", "TECHNICAL_DURATION_REVIEW_NOT_REQUIRED", "Master duration does not require S6 duration review.", null, evidence);
    }
    const pass = source.file.evidenceStatus === "VALID" && source.file.declaredSha256 === source.file.observedSha256 && source.file.declaredBytes === source.file.observedBytes;
    return pass ? result("PASS", "TECHNICAL_FILE_PASS", "Master bytes match their declared immutable evidence.", null, evidence) : result("FAIL", source.file.evidenceStatus === "VALID" ? "TECHNICAL_FILE_CORRUPT" : "TECHNICAL_FILE_EVIDENCE_INVALID", "File evidence is missing, invalid, or diverges from observed master bytes.", "Regenerate and remeasure the master; do not publish an unverified file.", evidence);
  } };
}
function frozenDocumentaryDuration(
  input: TechnicalGateObservationsV1,
  suppliedTemplate: TemplateVersionV1 | undefined,
): DocumentaryDurationGate | undefined {
  if (suppliedTemplate === undefined) return undefined;
  let template: TemplateVersionV1;
  try {
    template = rehydrateTemplateVersionV1(suppliedTemplate);
  } catch {
    return fail("Technical gate requires a canonical frozen TemplateVersion.");
  }
  if (template.status === "DRAFT" || template.workspaceId !== observations(input).workspaceId) {
    return fail("The frozen technical gate TemplateVersion must have publication evidence in the observations Workspace.");
  }
  if (template.duration.formatClass === "STANDARD") return undefined;
  return {
    config: {
      ...policyConfig,
      duration: {
        minimumMs: template.duration.minimumDesiredMs,
        maximumMs: template.duration.maximumDesiredMs,
      },
    },
    frozenTemplate: { templateVersionId: template.templateVersionId, contentHash: template.contentHash },
  };
}

export function evaluateTechnicalGatesV1(
  input: TechnicalGateObservationsV1,
  frozenTemplate?: TemplateVersionV1,
): PolicyEvaluationReportV1 {
  const documentary = frozenDocumentaryDuration(input, frozenTemplate);
  if (documentary === undefined) {
    return evaluatePolicyV1({ policy: technicalGatePolicyV1, input, evaluators: technicalGateKeysV1.map((key) => evaluator(key)) });
  }
  const policy = publishPolicyVersionV1({
    schemaVersion: "policy-version.v1",
    policyId: technicalGatePolicyV1.policyId,
    policyVersion: documentaryPolicyVersion,
    status: "PUBLISHED",
    rules: technicalGatePolicyV1.rules.map((rule) => rule.ruleId === durationRuleId ? {
      ...rule,
      ruleVersion: documentaryPolicyVersion,
      config: { gateKey: "DURATION_RANGE", ...documentary.config },
    } : rule),
  });
  return evaluatePolicyV1({
    policy,
    input,
    evaluators: technicalGateKeysV1.map((key) => evaluator(key, key === "DURATION_RANGE" ? documentary : undefined)),
  });
}

/** The repository verifies the hash against the exact, immutable template before storing this report. */
export function technicalGateEvaluationMatchesTemplateV1(report: PolicyEvaluationReportV1, templateVersionId: string): boolean {
  if (report.policyVersion === technicalGatePolicyV1.policyVersion) return true;
  if (report.policyVersion !== documentaryPolicyVersion) return false;
  const evidence = report.ruleResults.find((result) => result.ruleId === durationRuleId)?.evidence;
  if (evidence === null || typeof evidence !== "object" || Array.isArray(evidence)) return false;
  const binding = (evidence as Readonly<Record<string, CanonicalJsonValue>>).frozenTemplate;
  if (binding === null || typeof binding !== "object" || Array.isArray(binding)) return false;
  const reference = binding as Readonly<Record<string, CanonicalJsonValue>>;
  return reference.templateVersionId === templateVersionId && typeof reference.contentHash === "string" && shaPattern.test(reference.contentHash);
}

export function rehydrateTechnicalGateEvaluationV1(
  value: unknown,
  observationsInput: unknown,
  frozenTemplate?: TemplateVersionV1,
): PolicyEvaluationReportV1 {
  const source = rehydrateTechnicalGateObservationsV1(observationsInput);
  const expected = evaluateTechnicalGatesV1(source, frozenTemplate);
  const root = record(normalizeSafeJson(value, "Technical gate evaluation"), ["schemaVersion", "policyId", "policyVersion", "policyContentHash", "verdict", "ruleResults", "reportHash"], "Technical gate evaluation");
  if (canonical(root as Json) !== canonical(expected as unknown as Json)) fail("Technical gate evaluation is not the canonical deterministic evaluation of its observations.");
  return expected;
}
