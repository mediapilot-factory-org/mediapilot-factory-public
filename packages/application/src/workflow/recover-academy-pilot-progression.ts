import type { AcademyPilotAdmissionRequest } from "./academy-pilot-admission.js";
import type { AcademyPilotProgressionDecision } from "./academy-pilot-progression.js";
import type {
  RecoverPreS11DagProgressionInput,
  RecoverPreS11DagProgressionResult,
  PreS11DagProgressionRecoveryFailure,
} from "../dag-progression/recover-pre-s11-dag-progression.js";

/** Discovery gives candidates only. Each progress call is the existing
 * locked Core transaction and must revalidate all authority and receipts. */
export interface AcademyPilotProgressionRecoveryRepository {
  listProgressable(batchSize: number): Promise<readonly AcademyPilotAdmissionRequest[]>;
  progress(request: AcademyPilotAdmissionRequest): Promise<AcademyPilotProgressionDecision>;
}

/** One bounded recovery iteration, not a second Scheduler or publisher.
 * QUEUE_NEXT means the database transaction committed a durable job;
 * the existing StepJob recovery transports it independently. */
export class RecoverAcademyPilotProgression {
  constructor(private readonly repository: AcademyPilotProgressionRecoveryRepository) {}

  async execute(input: RecoverPreS11DagProgressionInput): Promise<RecoverPreS11DagProgressionResult> {
    if (!Number.isSafeInteger(input.batchSize) || input.batchSize < 1 || input.batchSize > 100) {
      throw new Error("ACADEMY_M0_RECOVERY_BATCH_SIZE_INVALID");
    }
    const candidates = await this.repository.listProgressable(input.batchSize);
    if (candidates.length > input.batchSize ||
        new Set(candidates.map(candidate => candidate.requestId)).size !== candidates.length) {
      throw new Error("ACADEMY_M0_RECOVERY_CANDIDATES_INVALID");
    }
    const failures: PreS11DagProgressionRecoveryFailure[] = [];
    let queuedJobCount = 0, terminalizedCount = 0;
    for (const candidate of candidates) {
      try {
        const decision = await this.repository.progress(candidate);
        if (decision.outcome === "QUEUE_NEXT") queuedJobCount++;
        else if (decision.outcome === "FINISH") terminalizedCount++;
        else throw new Error("ACADEMY_M0_RECOVERY_DECISION_INVALID");
      } catch (error) {
        failures.push({workflowRunId: candidate.requestId, error});
      }
    }
    return {
      selectedCount: candidates.length,
      progressedCount: queuedJobCount + terminalizedCount,
      queuedJobCount, terminalizedCount, failures,
    };
  }
}
