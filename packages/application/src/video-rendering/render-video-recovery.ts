import { DomainError } from "@mediapilot/domain";

export interface RecoverRenderVideoInput {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  expectedVersion: number;
  requestedBy: string;
  correlationId: string;
  reason: string;
  now: Date;
}

export interface RenderVideoRecoveryResult {
  schemaVersion: "render-video-recovery.v1";
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  evidenceHash: string;
  nextAttemptNumber: 3;
  nextReconciledReplayCount: 1;
  approvedAt: string;
}

export interface RenderVideoRecoveryRepository {
  recover(input: RecoverRenderVideoInput): Promise<Readonly<RenderVideoRecoveryResult>>;
}

export const s10bis019RenderVideoRecoveryAuthorityV1 = Object.freeze({
  workflowRunId: "6fa931fd-3f7d-5d94-a535-4f18153fe2be",
  productionRunId: "959326a4-a9bc-5ec4-ab8d-2c23e24e870f",
  stepRunId: "e21a7372-000f-53b0-865a-ef96051c2ae4",
});
const uuidPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

function invalid(message: string): never {
  throw new DomainError("RENDER_VIDEO_RECOVERY_INVALID", message);
}

export function assertRenderVideoRecoveryRequestV1(input: RecoverRenderVideoInput): void {
  for (const value of [input.workspaceId,input.workflowRunId,input.stepRunId,input.requestedBy,input.correlationId]) {
    if (typeof value !== "string" || !uuidPattern.test(value)) invalid("Recovery IDs must be canonical UUIDs.");
  }
  if (
    input.workflowRunId !== s10bis019RenderVideoRecoveryAuthorityV1.workflowRunId ||
    input.stepRunId !== s10bis019RenderVideoRecoveryAuthorityV1.stepRunId
  ) {
    invalid("Recovery is restricted to the exact S10BIS-019 acceptance run.");
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) invalid("expectedVersion must be a positive integer.");
  if (typeof input.reason !== "string" || input.reason.trim() !== input.reason || input.reason.length < 1 || input.reason.length > 1024) {
    invalid("reason must be a non-blank canonical string.");
  }
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) invalid("now must be a valid Date.");
}