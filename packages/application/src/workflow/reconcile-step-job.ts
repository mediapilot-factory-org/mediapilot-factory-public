import { DomainError } from "@mediapilot/domain";

export interface ExternalTtsReconciliationEvidence {
  source: "GOOGLE_CLOUD_MONITORING";
  service: "texttospeech.googleapis.com";
  method: "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech";
  providerRunId: string;
  windowStart: string;
  windowEnd: string;
  observedRequestCount: 1;
  successfulRequestCount: 1;
}

export interface IrrecoverableSuccessfulProviderResponseApproval {
  kind: "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE";
  scope: "S10BIS_019_ATTEMPT4_VOICE_RECOVERY";
  providerRunId: string;
  expectedNextAttempt: 4;
  exactlyOneProviderCall: true;
}

export interface ReconcileStepJobInput {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  jobAttemptId: string;
  reconciledBy: string;
  correlationId: string;
  reason: string;
  now: Date;
  externalEvidence?: ExternalTtsReconciliationEvidence;
  approval?: IrrecoverableSuccessfulProviderResponseApproval;
}

export interface ReconciledStepJob {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  jobAttemptId: string;
  replayAuthorizedAt: Date;
  evidenceHash: string;
  outcome: "NO_PROVIDER_CALL" | "REUSABLE_SUCCESS" | "PARTIAL_PROVIDER_EFFECT_NON_REUSABLE" | "PROVIDER_SUCCESS_BYTES_IRRECOVERABLE";
}

export type ReconcileStepJobResult =
  | { outcome: "AUTHORIZED"; value: ReconciledStepJob }
  | { outcome: "NOT_FOUND" }
  | { outcome: "NOT_ALLOWED" }
  | { outcome: "EXTERNAL_RECONCILIATION_REQUIRED" };

export interface StepJobReconciliationRepository {
  reconcile(
    input: ReconcileStepJobInput,
  ): Promise<ReconcileStepJobResult>;
}

function nonBlank(name: string, value: string): void {
  if (value.trim() === "") {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      `${name} must not be blank.`,
      { field: name },
    );
  }
}

export class ReconcileStepJob {
  public constructor(
    private readonly repository: StepJobReconciliationRepository,
  ) {}

  public async execute(
    input: ReconcileStepJobInput,
  ): Promise<ReconciledStepJob> {
    nonBlank("workspaceId", input.workspaceId);
    nonBlank("workflowRunId", input.workflowRunId);
    nonBlank("stepRunId", input.stepRunId);
    nonBlank("jobAttemptId", input.jobAttemptId);
    nonBlank("reconciledBy", input.reconciledBy);
    nonBlank("correlationId", input.correlationId);
    nonBlank("reason", input.reason);
    if (input.approval !== undefined && (
      input.approval.kind !== "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE" ||
      input.approval.scope !== "S10BIS_019_ATTEMPT4_VOICE_RECOVERY" ||
      input.approval.providerRunId.trim() === "" ||
      input.approval.expectedNextAttempt !== 4 ||
      input.approval.exactlyOneProviderCall !== true
    )) {
      throw new DomainError(
        "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
        "Irrecoverable provider-response approval is invalid.",
      );
    }
    if (!(input.now instanceof Date) || Number.isNaN(input.now.getTime())) {
      throw new DomainError(
        "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
        "now must be a valid Date.",
      );
    }

    const result = await this.repository.reconcile(input);
    switch (result.outcome) {
      case "AUTHORIZED":
        return result.value;
      case "NOT_FOUND":
        throw new DomainError(
          "STEP_JOB_NOT_FOUND",
          "The durable JobAttempt was not found.",
        );
      case "NOT_ALLOWED":
        throw new DomainError(
          "STEP_JOB_RECONCILIATION_NOT_ALLOWED",
          "This actor or JobAttempt cannot authorize replay.",
        );
      case "EXTERNAL_RECONCILIATION_REQUIRED":
        throw new DomainError(
          "STEP_JOB_EXTERNAL_RECONCILIATION_REQUIRED",
          "Durable provider evidence cannot prove replay is safe.",
        );
    }
  }
}
