export type StepRunJson = Readonly<Record<string, unknown>>;

export interface ClaimedStepRun {
  id: string;
  workflowRunId: string;
  stepKey: string;
  status: "RUNNING";
  attemptCount: number;
  maxAttempts: number;
  manualRetryCount: number;
  reconciledReplayCount?: number;
  manualRetry: boolean;
  leaseOwner: string;
  leaseExpiresAt: Date;
  inputRef: StepRunJson | null;
  version: number;
  jobAttemptId: string;
}

export type StepRunClaimResult =
  | {
      outcome: "CLAIMED";
      stepRun: ClaimedStepRun;
    }
  | {
      outcome: "ALREADY_SUCCEEDED";
      outputRef: StepRunJson | null;
    }
  | {
      outcome: "NOT_CLAIMABLE";
    };

export interface ClaimStepRunInput {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  stepKey: string;
  jobId: string;
  queueName: string;
  attemptNumber: number;
  workerId: string;
  leaseDurationMs: number;
}

export interface HeartbeatStepRunInput {
  stepRunId: string;
  workerId: string;
  expectedVersion: number;
  leaseDurationMs: number;
}

export interface CompleteStepRunInput {
  stepRunId: string;
  jobAttemptId: string;
  workerId: string;
  expectedVersion: number;
  outputRef: StepRunJson;
  metrics?: StepRunJson;
}

export interface FailStepRunInput {
  stepRunId: string;
  jobAttemptId: string;
  workerId: string;
  expectedVersion: number;
  errorCode: string;
  errorDetails: StepRunJson;
  retryable: boolean;
  terminalStatus: "FAILED" | "BLOCKED";
  retryDelayMs?: number;
}

export interface FailedStepRun {
  status: "FAILED" | "BLOCKED";
  retryable: boolean;
  retryAt: Date | null;
}

export interface StepWorkerRepository {
  claim(
    input: ClaimStepRunInput,
  ): Promise<StepRunClaimResult>;

  heartbeat(
    input: HeartbeatStepRunInput,
  ): Promise<Date | null>;

  complete(
    input: CompleteStepRunInput,
  ): Promise<boolean>;

  fail(
    input: FailStepRunInput,
  ): Promise<FailedStepRun | null>;
}
