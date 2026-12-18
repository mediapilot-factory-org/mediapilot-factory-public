export interface SubmitScriptReviewRequest {
  workspaceId: string;
  decision: "APPROVE" | "REJECT";
  reason: string;
}

export interface ScriptReviewDecisionResponse {
  schemaVersion: "script-review-decision.v1";
  decisionId: string;
  workspaceId: string;
  scriptVersionId: string;
  reviewerId: string;
  decision: "APPROVE" | "REJECT";
  reason: string;
  correlationId: string;
}

export interface SubmitProductionReviewRequest {
  syntheticDisclosure?: {decision:"REQUIRED"|"NOT_REQUIRED"|"REVIEW";reasons:readonly string[];mediaTypes:readonly ("AUDIO"|"IMAGE"|"VIDEO")[];provider:string|null;model:string|null;validUntil:string|null};
  workspaceId: string;
  decision: "APPROVE" | "REJECT";
  reason: string;
  selectedVariantId?: "thumbnail-a" | "thumbnail-b" | "thumbnail-c";
  selectionExplanation?: string;
}

export interface ProductionReviewAcceptedResponse {
  decisionId: string;
  productionRunId: string;
  workflowRunId: string;
  reviewerId: string;
  decision: "APPROVE" | "REJECT";
  correlationId: string;
  jobId: string;
}
