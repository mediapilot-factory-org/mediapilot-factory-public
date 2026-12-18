import type {
  OperableStepRunStatus,
} from "@mediapilot/domain";

export interface ListWorkflowDeadLettersQuery {
  workspaceId: string;
  workflowRunId?: string;
  status?: OperableStepRunStatus;
  cursor?: string;
  limit?: string;
}

export interface WorkflowDeadLetterEntryResponse {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  stepKey: string;
  status: OperableStepRunStatus;
  attemptCount: number;
  maxAttempts: number;
  manualRetryCount: number;
  maxManualRetries: number;
  version: number;
  errorCode: string;
  errorClassification: string | null;
  errorMessage: string | null;
  retryAt: string | null;
  inputRef: Readonly<Record<string, unknown>> | null;
  outputRef: Readonly<Record<string, unknown>> | null;
  startedAt: string | null;
  finishedAt: string;
  lastJobAttemptId: string | null;
  lastJobAttemptStatus: string | null;
}

export interface WorkflowDeadLetterListResponse {
  items: readonly WorkflowDeadLetterEntryResponse[];
  nextCursor: string | null;
}

export interface RetryWorkflowStepRequest {
  workspaceId: string;
  expectedVersion: number;
  reason: string;
}

export interface RetriedWorkflowStepResponse {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  status: "QUEUED";
  manualRetryCount: number;
  maxManualRetries: number;
  version: number;
  inputRef: Readonly<Record<string, unknown>> | null;
}

export interface ExternalTtsReconciliationEvidenceRequest {
  source: "GOOGLE_CLOUD_MONITORING";
  service: "texttospeech.googleapis.com";
  method: "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech";
  providerRunId: string;
  windowStart: string;
  windowEnd: string;
  observedRequestCount: 1;
  successfulRequestCount: 1;
}

export interface IrrecoverableSuccessfulProviderResponseApprovalRequest {
  kind: "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE";
  scope: "S10BIS_019_ATTEMPT4_VOICE_RECOVERY";
  providerRunId: string;
  expectedNextAttempt: 4;
  exactlyOneProviderCall: true;
}

export interface ReconcileStepJobRequest {
  workspaceId: string;
  reason: string;
  externalEvidence?: ExternalTtsReconciliationEvidenceRequest;
  approval?: IrrecoverableSuccessfulProviderResponseApprovalRequest;
}

export interface ReconciledStepJobResponse {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  jobAttemptId: string;
  replayAuthorizedAt: string;
  evidenceHash: string;
  outcome: "NO_PROVIDER_CALL" | "REUSABLE_SUCCESS" |
    "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE" |
    "PROVIDER_SUCCESS_BYTES_IRRECOVERABLE";
}
