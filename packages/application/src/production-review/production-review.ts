import {S11_PRIVATE_WORKFLOW_DEFINITION_ID,S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2} from "../youtube/youtube-private-workflow.js";
import {
  DomainError, officialThumbnailSelectionPolicyV1,
  recordSyntheticDisclosureDecisionV1, rehydrateSyntheticDisclosureDecisionV1, type SyntheticDisclosureDecisionV1,
  type ThumbnailSelectionV1,
} from "@mediapilot/domain";

import { CreateQualityControlReport, type CreateQualityControlReportInputV1 } from "../quality-control/create-quality-control-report.js";
import type { PreThumbnailQualityEvidenceV1 } from "../quality-control/quality-run-step-handler.js";
import type { ThumbnailCandidateSetV1 } from "../thumbnail/production-thumbnail-step-handler.js";
import { ThumbnailAuthorityError } from "../thumbnail/thumbnail-evidence-storage.js";
import { SelectThumbnail } from "../thumbnail/select-thumbnail.js";
import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import type { StepHandler, StepHandlerInput, StepHandlerResult } from "../workflow/execute-step-job.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";
import type { DurableDagQueuedJobV1 } from "../dag-progression/dag-progression.repository.js";

export const reviewProductionStepKey = "review.production";
export type ProductionReviewDecisionValue = "APPROVE" | "REJECT";

export interface ProductionReviewDecisionV1 {
  readonly schemaVersion: "production-review-decision.v1";
  readonly decisionId: string;
  readonly workspaceId: string;
  readonly storyId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly finalMediaIdentity: string;
  readonly preThumbnailQualityEvidenceId: string;
  readonly preThumbnailQualityEvidenceHash: string;
  readonly qualityControlInputHash: string;
  readonly thumbnailCandidateSet: ThumbnailCandidateSetV1;
  readonly reviewerId: string;
  readonly reviewerRole: "OWNER" | "EDITOR" | "REVIEWER";
  readonly decision: ProductionReviewDecisionValue;
  readonly reason: string;
  readonly correlationId: string;
  readonly thumbnailSelection: ThumbnailSelectionV1 | null;
  readonly syntheticDisclosure?:SyntheticDisclosureDecisionV1;
}

export interface HumanProductionReviewAuthority {
  readonly workflowDefinitionId?:string;
  readonly workspaceId: string;
  readonly storyId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly finalMediaIdentity: string;
  readonly qualityEvidence: PreThumbnailQualityEvidenceV1;
  readonly candidates: ThumbnailCandidateSetV1;
  readonly qualityControlInput: Omit<CreateQualityControlReportInputV1, "thumbnailSelection">;
}

export interface ProductionReviewAuthorityReader {
  findForHumanDecision(input: Readonly<{ readonly workspaceId: string; readonly productionRunId: string }>): Promise<HumanProductionReviewAuthority | null>;
  findForStep(input: Readonly<{ readonly workflowRunId: string; readonly stepRunId: string }>): Promise<HumanProductionReviewAuthority | null>;
  findReviewerRole(input: Readonly<{ readonly workspaceId: string; readonly reviewerId: string }>): Promise<"OWNER" | "EDITOR" | "REVIEWER" | "OPERATOR" | "VIEWER" | null>;
}

/** Approval-only capability; its absence must never silently permit approval. */
export interface ProductionReviewThumbnailVerifier {
  verifyAuthority(authority: HumanProductionReviewAuthority): Promise<void>;
}

async function verifyApproval(authority: HumanProductionReviewAuthority, verifier: ProductionReviewThumbnailVerifier | undefined): Promise<void> {
  if (!verifier) throw new StepExecutionError({ classification: "PERMANENT", code: "THUMBNAIL_AUTHORITY_ABSENT", message: "Approval requires an explicit physical thumbnail verifier." });
  try { await verifier.verifyAuthority(authority); }
  catch (error) {
    if (error instanceof StepExecutionError) throw error;
    const permanent = error instanceof ThumbnailAuthorityError && !["THUMBNAIL_RECONCILIATION_REQUIRED", "THUMBNAIL_TRANSIENT"].includes(error.code);
    throw new StepExecutionError({ classification: permanent ? "PERMANENT" : "TRANSIENT", code: error instanceof ThumbnailAuthorityError ? error.code : "THUMBNAIL_RECONCILIATION_REQUIRED", message: "Approval requires verified immutable thumbnail evidence." });
  }
}

export interface ProductionReviewDecisionRepository {
  recordAndQueue(input: ProductionReviewDecisionV1): Promise<Readonly<{ readonly decision: ProductionReviewDecisionV1; readonly job: DurableDagQueuedJobV1 }>>;
  find(input: Readonly<{ readonly workspaceId: string; readonly productionRunId: string }>): Promise<ProductionReviewDecisionV1 | null>;
  terminalize(input: Readonly<{ readonly decision: ProductionReviewDecisionV1; readonly qcReport: unknown | null }>): Promise<"COMPLETED" | "REJECTED">;
}

export interface SubmitProductionReviewInput {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly reviewerId: string;
  readonly decision: ProductionReviewDecisionValue;
  readonly reason: string;
  readonly correlationId: string;
  readonly selectedVariantId?: "thumbnail-a" | "thumbnail-b" | "thumbnail-c";
  readonly selectionExplanation?: string;
  readonly syntheticDisclosure?:unknown;
  readonly createId: () => string;
}

function invalid(message: string): never { throw new Error(`Production review is invalid: ${message}`); }
function text(value: string, name: string, maximum = 512): string { const result = value.trim(); return result !== "" && result === value && result.length <= maximum ? result : invalid(`${name} must be canonical bounded text.`); }
function hash(value: unknown): string {
  return createHash("sha256").update(canonicalizeJsonValue(value), "utf8").digest("hex");
}
function matches(authority: HumanProductionReviewAuthority, decision: ProductionReviewDecisionV1): boolean {
  if((authority.workflowDefinitionId===S11_PRIVATE_WORKFLOW_DEFINITION_ID||authority.workflowDefinitionId===S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2)&&decision.decision==="APPROVE"&&decision.syntheticDisclosure===undefined)return false;
  if(decision.syntheticDisclosure!==undefined){try{rehydrateSyntheticDisclosureDecisionV1(decision.syntheticDisclosure);}catch{return false;}}
  return authority.workspaceId === decision.workspaceId
    && authority.storyId === decision.storyId
    && authority.productionRunId === decision.productionRunId
    && authority.workflowRunId === decision.workflowRunId
    && authority.finalMediaIdentity === decision.finalMediaIdentity
    && authority.qualityEvidence.evidenceId === decision.preThumbnailQualityEvidenceId
    && authority.qualityEvidence.evidenceHash === decision.preThumbnailQualityEvidenceHash
    && canonicalizeJsonValue(authority.candidates) === canonicalizeJsonValue(decision.thumbnailCandidateSet)
    && decision.qualityControlInputHash === hash(authority.qualityControlInput);
}

/** ADR-029 D11 command: decision first, then a transaction may queue StepJobV1. */
export class SubmitProductionReview {
  public constructor(private readonly authorities: ProductionReviewAuthorityReader, private readonly decisions: ProductionReviewDecisionRepository, private readonly thumbnails?: ProductionReviewThumbnailVerifier, private readonly now:()=>Date=()=>new Date()) {}

  public async execute(input: SubmitProductionReviewInput): Promise<Readonly<{ readonly decision: ProductionReviewDecisionV1; readonly job: DurableDagQueuedJobV1 }>> {
    const workspaceId = text(input.workspaceId, "workspaceId");
    const productionRunId = text(input.productionRunId, "productionRunId");
    const reviewerId = text(input.reviewerId, "reviewerId");
    const authority = await this.authorities.findForHumanDecision({ workspaceId, productionRunId });
    if (authority === null) invalid("Exact waiting production-review authority is unavailable.");
    if (authority.workspaceId !== workspaceId || authority.productionRunId !== productionRunId) invalid("Review authority belongs to another requested production.");
    const role = await this.authorities.findReviewerRole({ workspaceId, reviewerId });
    if (role !== "OWNER" && role !== "EDITOR" && role !== "REVIEWER") invalid("Reviewer lacks an admissible durable Workspace membership role.");
    const approve = input.decision === "APPROVE";
    if (!approve && input.decision !== "REJECT") invalid("decision is invalid.");
    if (approve && (input.selectedVariantId === undefined || input.selectionExplanation === undefined)) invalid("APPROVE requires an explicit thumbnail selection.");
    if (!approve && (input.selectedVariantId !== undefined || input.selectionExplanation !== undefined)) invalid("REJECT must not fabricate thumbnail approval evidence.");
    if(approve&&(authority.workflowDefinitionId===S11_PRIVATE_WORKFLOW_DEFINITION_ID||authority.workflowDefinitionId===S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2)&&input.syntheticDisclosure===undefined)
      throw new DomainError("SYNTHETIC_DISCLOSURE_INVALID","S11 APPROVE requires an explicit resolved synthetic disclosure decision before persistence.");
    const selection = approve ? new SelectThumbnail().execute({ schemaVersion: "thumbnail-selection-request.v1", workspaceId, channelProfileId: authority.candidates.channelProfileId, candidates: authority.candidates.variants, selectedVariantId: input.selectedVariantId!, reasonCode: "HUMAN_VALIDATED", explanation: text(input.selectionExplanation!, "selectionExplanation"), policy: officialThumbnailSelectionPolicyV1 }) : null;
    const decisionId=text(input.createId(),"decisionId");
    const syntheticDisclosure=input.syntheticDisclosure===undefined?undefined:recordSyntheticDisclosureDecisionV1(input.syntheticDisclosure,{
      workspaceId,channelProfileId:authority.candidates.channelProfileId,productionRunId,
      finalMediaIdentity:authority.finalMediaIdentity,finalMediaSha256:authority.qualityEvidence.finalMediaSha256,
      productionReviewDecisionId:decisionId,decidedBy:reviewerId,
    },this.now().toISOString());
    if(syntheticDisclosure!==undefined&&(!approve||syntheticDisclosure.decision==="REVIEW"))throw new DomainError("SYNTHETIC_DISCLOSURE_INVALID","APPROVE requires a resolved synthetic disclosure decision.");
    const candidate: ProductionReviewDecisionV1 = Object.freeze({ schemaVersion: "production-review-decision.v1", decisionId, ...(syntheticDisclosure===undefined?{}:{syntheticDisclosure}), workspaceId, storyId: authority.storyId, productionRunId, workflowRunId: authority.workflowRunId, finalMediaIdentity: authority.finalMediaIdentity, preThumbnailQualityEvidenceId: authority.qualityEvidence.evidenceId, preThumbnailQualityEvidenceHash: authority.qualityEvidence.evidenceHash, qualityControlInputHash: hash(authority.qualityControlInput), thumbnailCandidateSet: authority.candidates, reviewerId, reviewerRole: role, decision: input.decision, reason: text(input.reason, "reason"), correlationId: text(input.correlationId, "correlationId"), thumbnailSelection: selection });
    if (approve) await verifyApproval(authority, this.thumbnails);
    const queued = await this.decisions.recordAndQueue(candidate);
    if (canonicalizeJsonValue(queued.decision.syntheticDisclosure??null)!==canonicalizeJsonValue(candidate.syntheticDisclosure??null))invalid("Persisted synthetic disclosure decision diverges.");
    if (!matches(authority, queued.decision) || queued.decision.decision !== candidate.decision || queued.decision.thumbnailSelection?.selectionHash !== candidate.thumbnailSelection?.selectionHash || queued.decision.correlationId !== queued.job.correlationId || queued.job.stepKey !== reviewProductionStepKey || queued.job.jobType !== reviewProductionStepKey || queued.job.workflowRunId !== authority.workflowRunId) invalid("Persisted decision or queued review job is contradictory.");
    return queued;
  }
}

/** The worker executes only after the durable human command has queued it. */
export class ReviewProductionStepHandler implements StepHandler {
  public readonly stepKey = reviewProductionStepKey;

  public constructor(private readonly authorities: ProductionReviewAuthorityReader, private readonly decisions: ProductionReviewDecisionRepository, private readonly thumbnails?: ProductionReviewThumbnailVerifier) {}

  public async execute(input: StepHandlerInput): Promise<StepHandlerResult> {
    if (input.stepRun.stepKey !== reviewProductionStepKey) throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_REVIEW_STEP_KEY_MISMATCH", message: "review.production received an incompatible StepRun." });
    const authority = await this.authorities.findForStep({ workflowRunId: input.stepRun.workflowRunId, stepRunId: input.stepRun.id });
    if (authority === null) throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_REVIEW_AUTHORITY_UNAVAILABLE", message: "Exact final production-review authority is unavailable." });
    const decision = await this.decisions.find({ workspaceId: authority.workspaceId, productionRunId: authority.productionRunId });
    if (decision === null || !matches(authority, decision)) throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_REVIEW_DECISION_INVALID", message: "A matching durable human production-review decision is required." });
    let report: unknown | null = null;
    if (decision.decision === "APPROVE") {
      if (decision.thumbnailSelection === null) throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_REVIEW_SELECTION_REQUIRED", message: "Approval requires exact human ThumbnailSelection evidence." });
      await verifyApproval(authority, this.thumbnails);
      report = new CreateQualityControlReport().execute({ ...authority.qualityControlInput, thumbnailSelection: decision.thumbnailSelection });
      if ((report as { verdict: string }).verdict === "FAIL") throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_REVIEW_QC_FAILED", message: "The unchanged complete QualityControlReportV1 did not pass." });
    } else if (decision.decision !== "REJECT" || decision.thumbnailSelection !== null) {
      throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_REVIEW_REJECT_CONTRADICTORY", message: "Rejection cannot retain approval-only thumbnail selection evidence." });
    }
    const terminal = await this.decisions.terminalize({ decision, qcReport: report });
    if ((decision.decision === "APPROVE" && terminal !== "COMPLETED") || (decision.decision === "REJECT" && terminal !== "REJECTED")) throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_REVIEW_TERMINALIZATION_INVALID", message: "Production-review terminal state contradicts the durable decision." });
    return Object.freeze({ outputRef: Object.freeze({ schemaVersion: "production-review-step-result.v1", decisionId: decision.decisionId, decision: decision.decision, ...(report === null ? {} : { qualityControlReport: report }) }) });
  }
}
import { createHash } from "node:crypto";
