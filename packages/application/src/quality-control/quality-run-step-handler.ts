import { createHash } from "node:crypto";

import {
  type FfprobeQualityReportV1,
  rehydratePolicyEvaluationReportV1,
  technicalGateEvaluationMatchesTemplateV1,
  type PolicyEvaluationReportV1,
} from "@mediapilot/domain";

import { deriveFinalMediaQualityPolicyV1, type FinalMediaManifestV1 } from "../video-rendering/final-media.js";
import { InspectMediaQuality, type FfprobeQualityInspector } from "../video-rendering/ffprobe-quality-gates.js";
import type { VideoFfmpegRuntimeProofV1 } from "../video-rendering/segment-rendering.js";
import type { StepHandler, StepHandlerInput, StepHandlerResult } from "../workflow/execute-step-job.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";

export const qualityRunStepKey = "quality.run";

export interface PreThumbnailQualityEvidenceV1 {
  readonly schemaVersion: "pre-thumbnail-quality-evidence.v1";
  readonly evidenceId: string;
  readonly evidenceHash: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly finalMediaIdentity: string;
  readonly finalMediaObjectKey: string;
  readonly finalMediaSha256: string;
  readonly finalMediaBytes: number;
  readonly finalMediaManifestHash: string;
  readonly qualityReport: unknown;
  readonly qualityControlInput: QualityControlPolicyAuthorityV1;
  readonly qualityControlInputHash: string;
}

export interface QualityControlPolicyAuthorityV1 {
  readonly schemaVersion: "create-quality-control-report.v1";
  readonly productionRun: Readonly<{
    readonly productionRunId: string;
    readonly workspaceId: string;
    readonly channelProfileId: string;
    readonly storyId: string;
    readonly formatType: "YOUTUBE_LONG";
    readonly strategyVersionId: string;
    readonly templateVersionId: string;
  }>;
  readonly rights: readonly PolicyEvaluationReportV1[];
  readonly editorial: PolicyEvaluationReportV1;
  readonly technical: PolicyEvaluationReportV1;
}

export interface QualityRunAuthority {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly finalMediaIdentity: string;
  readonly finalMediaObjectKey: string;
  readonly finalMediaSha256: string;
  readonly finalMediaManifest: FinalMediaManifestV1;
  readonly finalMediaFile: Readonly<{
    readonly path: string;
    readonly sha256: string;
    readonly bytes: number;
    cleanup(): Promise<void>;
  }>;
  readonly runtime: VideoFfmpegRuntimeProofV1;
}

export interface QualityRunAuthorityReader {
  findForQualityRun(input: Readonly<{ readonly workflowRunId: string; readonly stepRunId: string }>): Promise<QualityRunAuthority | null>;
}

/** Runtime-readiness supplies this authority; S10BIS-014 never fabricates it. */
export interface QualityRunPolicyAuthorityReader {
  findForQualityRun(input: Readonly<{
    readonly workspaceId: string;
    readonly productionRunId: string;
    readonly workflowRunId: string;
  }>): Promise<QualityControlPolicyAuthorityV1 | null>;
}

export interface QualityRunPolicyAuthorityMaterializer {
  materializeForQualityRun(input: Readonly<{
    readonly workspaceId: string;
    readonly productionRunId: string;
    readonly workflowRunId: string;
    readonly stepRunId: string;
    readonly finalMediaIdentity: string;
    readonly finalMediaManifestHash: string;
    readonly finalMediaSha256: string;
    readonly finalMediaBytes: number;
    readonly finalMediaDurationMs: number;
    readonly physicalQualityReport: FfprobeQualityReportV1;
  }>): Promise<void>;
}

export interface PreThumbnailQualityEvidenceRepository {
  find(input: Readonly<{ readonly workspaceId: string; readonly productionRunId: string }>): Promise<PreThumbnailQualityEvidenceV1 | null>;
  persist(evidence: PreThumbnailQualityEvidenceV1): Promise<PreThumbnailQualityEvidenceV1>;
}

const canonical = (value: unknown): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const hash = (value: unknown): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");

function failure(code: string, message: string, classification: "PERMANENT" | "TRANSIENT" = "PERMANENT", cause?: unknown): never {
  throw new StepExecutionError({ classification, code, message, ...(cause === undefined ? {} : { details: { cause: cause instanceof Error ? cause.message : String(cause) } }) });
}

function output(evidence: PreThumbnailQualityEvidenceV1): StepHandlerResult {
  return Object.freeze({ outputRef: Object.freeze({ schemaVersion: "quality-run-step-result.v1", evidenceId: evidence.evidenceId, evidenceHash: evidence.evidenceHash, finalMediaIdentity: evidence.finalMediaIdentity, finalMediaObjectKey: evidence.finalMediaObjectKey, finalMediaSha256: evidence.finalMediaSha256, finalMediaBytes: evidence.finalMediaBytes }) });
}

function object(value: unknown, field: string): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", `${field} must be an object.`);
  return value as Readonly<Record<string, unknown>>;
}

function scopeMatches(report: PolicyEvaluationReportV1, gate: "RIGHTS" | "EDITORIAL" | "TECHNICAL", binding: QualityControlPolicyAuthorityV1["productionRun"]): boolean {
  if (gate === "TECHNICAL" && !technicalGateEvaluationMatchesTemplateV1(report, binding.templateVersionId)) return false;
  return report.ruleResults.every((result) => {
    const evidence = object(result.evidence, `${gate} report evidence`);
    if (gate === "RIGHTS") {
      const requestedUse = object(evidence.requestedUse, "RIGHTS requestedUse");
      return requestedUse.workspaceId === binding.workspaceId && requestedUse.channelProfileId === binding.channelProfileId;
    }
    if (gate === "EDITORIAL") return object(evidence.sourceReadiness, "EDITORIAL sourceReadiness").storyId === binding.storyId;
    return object(evidence.observations, "TECHNICAL observations").workspaceId === binding.workspaceId;
  });
}

function policyReport(value: unknown, gate: "RIGHTS" | "EDITORIAL" | "TECHNICAL", binding: QualityControlPolicyAuthorityV1["productionRun"]): PolicyEvaluationReportV1 {
  const result = rehydratePolicyEvaluationReportV1(value);
  const expected = gate === "RIGHTS" ? "mediapilot.rights-automation-eligibility" : gate === "EDITORIAL" ? "mediapilot.editorial-quality-gate" : "mediapilot.technical-master-gates";
  if (result.policyId !== expected || !scopeMatches(result, gate, binding)) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", `${gate} authority has a wrong policy or ProductionRun scope.`);
  return result;
}

export function rehydrateQualityControlPolicyAuthorityV1(value: unknown): QualityControlPolicyAuthorityV1 {
  const root = object(value, "Quality-control policy authority");
  const rawBinding = object(root.productionRun, "Quality-control ProductionRun binding");
  const expectedKeys = ["channelProfileId", "formatType", "productionRunId", "storyId", "strategyVersionId", "templateVersionId", "workspaceId"];
  if (root.schemaVersion !== "create-quality-control-report.v1" || Object.keys(rawBinding).sort().join("|") !== expectedKeys.join("|") || rawBinding.formatType !== "YOUTUBE_LONG" || Object.entries(rawBinding).some(([key, item]) => key !== "formatType" && (typeof item !== "string" || item.trim() === ""))) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", "Quality-control ProductionRun binding is invalid.");
  const binding = rawBinding as unknown as QualityControlPolicyAuthorityV1["productionRun"];
  if (!Array.isArray(root.rights) || root.rights.length < 1 || root.rights.length > 1_000) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", "RIGHTS authorities are missing or unbounded.");
  const rights = root.rights.map((item) => policyReport(item, "RIGHTS", binding));
  const hashes = rights.map((item) => item.reportHash);
  if (new Set(hashes).size !== hashes.length || hashes.some((item, index) => index > 0 && hashes[index - 1]! > item)) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", "RIGHTS authorities must be unique and ordered by reportHash.");
  return Object.freeze({ schemaVersion: "create-quality-control-report.v1", productionRun: Object.freeze({ ...binding }), rights: Object.freeze(rights), editorial: policyReport(root.editorial, "EDITORIAL", binding), technical: policyReport(root.technical, "TECHNICAL", binding) });
}

export function qualityControlPolicyAuthorityHash(value: QualityControlPolicyAuthorityV1): string {
  return hash(value);
}

export function rehydratePreThumbnailQualityEvidenceV1(value: unknown): PreThumbnailQualityEvidenceV1 {
  const root = object(value, "Pre-thumbnail quality evidence") as unknown as PreThumbnailQualityEvidenceV1;
  const qualityControlInput = rehydrateQualityControlPolicyAuthorityV1(root.qualityControlInput);
  if (root.schemaVersion !== "pre-thumbnail-quality-evidence.v1" || root.qualityControlInputHash !== hash(qualityControlInput)) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", "Frozen quality-control authority hash diverges.");
  const payload = { schemaVersion: root.schemaVersion, workspaceId: root.workspaceId, productionRunId: root.productionRunId, workflowRunId: root.workflowRunId, stepRunId: root.stepRunId, finalMediaIdentity: root.finalMediaIdentity, finalMediaObjectKey: root.finalMediaObjectKey, finalMediaSha256: root.finalMediaSha256, finalMediaBytes: root.finalMediaBytes, finalMediaManifestHash: root.finalMediaManifestHash, qualityReport: root.qualityReport, qualityControlInput, qualityControlInputHash: root.qualityControlInputHash };
  if (root.evidenceHash !== hash(payload) || root.evidenceId !== `pre-thumbnail-quality-evidence.v1:${root.evidenceHash}` || qualityControlInput.productionRun.workspaceId !== root.workspaceId || qualityControlInput.productionRun.productionRunId !== root.productionRunId) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", "Pre-thumbnail evidence hash or ProductionRun scope diverges.");
  return Object.freeze({ ...root, qualityControlInput });
}

function exact(existing: PreThumbnailQualityEvidenceV1, authority: QualityRunAuthority): boolean {
  return existing.workspaceId === authority.workspaceId && existing.productionRunId === authority.productionRunId && existing.workflowRunId === authority.workflowRunId && existing.stepRunId === authority.stepRunId && existing.finalMediaIdentity === authority.finalMediaIdentity && existing.finalMediaObjectKey === authority.finalMediaObjectKey && existing.finalMediaSha256 === authority.finalMediaSha256 && existing.finalMediaBytes === authority.finalMediaFile.bytes && existing.finalMediaManifestHash === authority.finalMediaManifest.contentHash;
}

/** ADR-029 D9: real physical FinalMedia QC, deliberately before thumbnail selection. */
export class QualityRunStepHandler implements StepHandler {
  public readonly stepKey = qualityRunStepKey;

  public constructor(
    private readonly authorities: QualityRunAuthorityReader,
    private readonly evidence: PreThumbnailQualityEvidenceRepository,
    private readonly inspector: FfprobeQualityInspector,
    private readonly policyAuthorities: QualityRunPolicyAuthorityReader,
    private readonly policyMaterializer?: QualityRunPolicyAuthorityMaterializer,
  ) {}

  public async execute(input: StepHandlerInput): Promise<StepHandlerResult> {
    if (input.stepRun.stepKey !== qualityRunStepKey) failure("QUALITY_RUN_STEP_KEY_MISMATCH", "quality.run received an incompatible StepRun.");
    if (input.signal.aborted) failure("QUALITY_RUN_ABORTED", "quality.run was aborted.", "TRANSIENT");
    const authority = await this.authorities.findForQualityRun({ workflowRunId: input.stepRun.workflowRunId, stepRunId: input.stepRun.id });
    if (authority === null) failure("QUALITY_RUN_FINAL_MEDIA_INVALID", "The exact durable FinalMedia authority is unavailable or diverges physically.");
    try {
      return await this.executeWithAuthority(input, authority);
    } finally {
      try { await authority.finalMediaFile.cleanup(); }
      catch (error) { failure("QUALITY_RUN_FINAL_MEDIA_CLEANUP_FAILED", "The controlled FinalMedia file could not be cleaned up.", "TRANSIENT", error); }
    }
  }

  private async executeWithAuthority(input: StepHandlerInput, authority: QualityRunAuthority): Promise<StepHandlerResult> {
    if (authority.workspaceId.trim() === "" || authority.finalMediaFile.path.trim() === "" || !Number.isSafeInteger(authority.finalMediaFile.bytes) || authority.finalMediaFile.bytes < 1 || authority.finalMediaFile.sha256 !== authority.finalMediaSha256) failure("QUALITY_RUN_FINAL_MEDIA_INVALID", "The exact durable FinalMedia authority is unavailable or diverges physically.");
    const previous = await this.evidence.find({ workspaceId: authority.workspaceId, productionRunId: authority.productionRunId });
    if (previous !== null) {
      const qualityControlInput = await this.readPolicyAuthority(authority);
      const rehydrated = rehydratePreThumbnailQualityEvidenceV1(previous);
      if (!exact(rehydrated, authority) || rehydrated.qualityControlInputHash !== hash(qualityControlInput)) failure("QUALITY_RUN_RECONCILIATION_REQUIRED", "Persisted pre-thumbnail QC evidence contradicts FinalMedia or policy authority.");
      return output(rehydrated);
    }
    try {
      const report = await new InspectMediaQuality(this.inspector).execute({ workspaceId: authority.workspaceId, filePath: authority.finalMediaFile.path, mediaBytes: authority.finalMediaFile.bytes, mediaSha256: authority.finalMediaSha256, runtime: authority.runtime, policy: deriveFinalMediaQualityPolicyV1(authority.finalMediaManifest), signal: input.signal });
      if (report.verdict !== "PASS") failure("QUALITY_RUN_MEDIA_QC_FAILED", "FinalMedia failed the durable physical quality gate.");
      await this.policyMaterializer?.materializeForQualityRun({
        workspaceId: authority.workspaceId,
        productionRunId: authority.productionRunId,
        workflowRunId: authority.workflowRunId,
        stepRunId: authority.stepRunId,
        finalMediaIdentity: authority.finalMediaIdentity,
        finalMediaManifestHash: authority.finalMediaManifest.contentHash,
        finalMediaSha256: authority.finalMediaSha256,
        finalMediaBytes: authority.finalMediaFile.bytes,
        finalMediaDurationMs: authority.finalMediaManifest.media.durationMs,
        physicalQualityReport: report,
      });
      const qualityControlInput = await this.readPolicyAuthority(authority);
      const qualityControlInputHash = hash(qualityControlInput);
      const payload = { schemaVersion: "pre-thumbnail-quality-evidence.v1" as const, workspaceId: authority.workspaceId, productionRunId: authority.productionRunId, workflowRunId: authority.workflowRunId, stepRunId: authority.stepRunId, finalMediaIdentity: authority.finalMediaIdentity, finalMediaObjectKey: authority.finalMediaObjectKey, finalMediaSha256: authority.finalMediaSha256, finalMediaBytes: authority.finalMediaFile.bytes, finalMediaManifestHash: authority.finalMediaManifest.contentHash, qualityReport: report, qualityControlInput, qualityControlInputHash };
      const evidenceHash = hash(payload);
      const candidate: PreThumbnailQualityEvidenceV1 = Object.freeze({ ...payload, evidenceId: `pre-thumbnail-quality-evidence.v1:${evidenceHash}`, evidenceHash });
      const persisted = rehydratePreThumbnailQualityEvidenceV1(await this.evidence.persist(candidate));
      if (!exact(persisted, authority) || persisted.evidenceHash !== candidate.evidenceHash || persisted.qualityControlInputHash !== qualityControlInputHash) failure("QUALITY_RUN_RECONCILIATION_REQUIRED", "Pre-thumbnail QC evidence persistence is ambiguous or contradictory.");
      return output(persisted);
    } catch (error) {
      if (error instanceof StepExecutionError) throw error;
      const classification = error instanceof Error && "classification" in error && (error as { classification?: string }).classification === "TRANSIENT" ? "TRANSIENT" : "PERMANENT";
      return failure("QUALITY_RUN_FAILED", "Physical FinalMedia quality validation could not complete safely.", classification, error);
    }
  }

  private async readPolicyAuthority(
    authority: QualityRunAuthority,
  ): Promise<QualityControlPolicyAuthorityV1> {
    const raw = await this.policyAuthorities.findForQualityRun({
      workspaceId: authority.workspaceId,
      productionRunId: authority.productionRunId,
      workflowRunId: authority.workflowRunId,
    });
    if (raw === null) failure("QUALITY_RUN_POLICY_AUTHORITY_UNAVAILABLE", "Exact upstream RIGHTS, EDITORIAL and TECHNICAL authorities are unavailable.");
    const qualityControlInput = rehydrateQualityControlPolicyAuthorityV1(raw);
    if (qualityControlInput.productionRun.workspaceId !== authority.workspaceId || qualityControlInput.productionRun.productionRunId !== authority.productionRunId) failure("QUALITY_RUN_POLICY_AUTHORITY_INVALID", "Upstream policy authority is outside the FinalMedia ProductionRun scope.");
    return qualityControlInput;
  }
}
