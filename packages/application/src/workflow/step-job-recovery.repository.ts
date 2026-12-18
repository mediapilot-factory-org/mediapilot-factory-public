export type StepJobPayloadJson =
  Readonly<Record<string, unknown>>;

export type PersistedJobAttemptStatus =
  | "QUEUED"
  | "ACTIVE"
  | "COMPLETED"
  | "FAILED"
  | "STALLED";

export type StepJobRecoveryPolicy =
  | "AUTOMATIC"
  | "RECONCILE_BEFORE_REPLAY";

export type StepJobRecoveryReason =
  | "QUEUED_ATTEMPT"
  | "EXPIRED_ACTIVE_ATTEMPT"
  | "DUE_RETRY";

export interface PersistQueuedStepJobInput {
  stepRunId: string;
  jobId: string;
  queueName: string;
  attemptNumber: number;
  jobPayload: StepJobPayloadJson;
  recoveryPolicy?: StepJobRecoveryPolicy;
}

export interface PersistQueuedStepJobResult {
  jobAttemptId: string;
  status: PersistedJobAttemptStatus;
  created: boolean;
}

export interface ListReconstructibleStepJobsInput {
  batchSize: number;
  now: Date;
}

export interface ReconstructibleStepJob {
  jobAttemptId: string;
  jobId: string;
  queueName: string;
  jobPayload: StepJobPayloadJson;
  reason: StepJobRecoveryReason;
}

export interface StepJobRecoveryRepository {
  persistQueued(
    input: PersistQueuedStepJobInput,
  ): Promise<PersistQueuedStepJobResult>;

  listReconstructible(
    input: ListReconstructibleStepJobsInput,
  ): Promise<readonly ReconstructibleStepJob[]>;
}
