import type {
  ReconstructibleStepJob,
} from "./step-job-recovery.repository.js";

export type StepJobRecoveryPublicationResult =
  | "PUBLISHED"
  | "DEFERRED";

export interface StepJobRecoveryPublisher {
  publish(
    job: ReconstructibleStepJob,
  ): Promise<
    void |
    StepJobRecoveryPublicationResult
  >;
}
