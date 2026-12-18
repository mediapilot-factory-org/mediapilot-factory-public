import { DomainError } from "@mediapilot/domain";

export interface ContinueRenderVideoInput {
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  expectedVersion: number;
  requestedBy: string;
  correlationId: string;
  reason: string;
  sourceRevision?: string;
  now: Date;
}

export interface RenderVideoContinuationResultV1 {
  schemaVersion: "render-video-continuation.v1";
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  evidenceHash: string;
  nextAttemptNumber: 4;
  nextReconciledReplayCount: 2;
  approvedAt: string;
}

export interface RenderVideoSubtitleContinuationResultV2 {
  schemaVersion: "render-video-continuation.v2";
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  evidenceHash: string;
  nextAttemptNumber: 5;
  nextReconciledReplayCount: 3;
  maxUses: 1;
  approvedAt: string;
  consumedAt: string;
}

export type RenderVideoContinuationResult =
  | RenderVideoContinuationResultV1
  | RenderVideoSubtitleContinuationResultV2;

export interface RenderVideoContinuationRepository {
  continueAfterFix(input: ContinueRenderVideoInput): Promise<Readonly<RenderVideoContinuationResult>>;
}

export const s10bis019RenderVideoContinuationAuthorityV1 = Object.freeze({
  workflowRunId: "6fa931fd-3f7d-5d94-a535-4f18153fe2be",
  productionRunId: "959326a4-a9bc-5ec4-ab8d-2c23e24e870f",
  stepRunId: "e21a7372-000f-53b0-865a-ef96051c2ae4",
});

export const s10bis019RenderVideoSubtitleContinuationAuthorityV2 = Object.freeze({
  ...s10bis019RenderVideoContinuationAuthorityV1,
  sourceRevision: "9b5b3c88aa67fc5a85226192779ddcf2873fe124",
  maxUses: 1 as const,
});

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

function invalid(message: string): never {
  throw new DomainError("RENDER_VIDEO_CONTINUATION_INVALID", message);
}

export function assertRenderVideoContinuationRequestV1(input: ContinueRenderVideoInput): void {
  for (const value of [input.workspaceId, input.workflowRunId, input.stepRunId, input.requestedBy, input.correlationId]) {
    if (typeof value !== "string" || !uuidPattern.test(value)) {
      invalid("Continuation IDs must be canonical UUIDs.");
    }
  }
  if (
    input.workflowRunId !== s10bis019RenderVideoContinuationAuthorityV1.workflowRunId ||
    input.stepRunId !== s10bis019RenderVideoContinuationAuthorityV1.stepRunId
  ) {
    invalid("Continuation is restricted to the exact S10BIS-019 acceptance run.");
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
    invalid("expectedVersion must be a positive integer.");
  }
  if (
    typeof input.reason !== "string" || input.reason.trim() !== input.reason ||
    input.reason.length < 1 || input.reason.length > 1024
  ) {
    invalid("reason must be a non-blank canonical string.");
  }
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) {
    invalid("now must be a valid Date.");
  }
  if (
    input.sourceRevision !== undefined &&
    input.sourceRevision !== s10bis019RenderVideoSubtitleContinuationAuthorityV2.sourceRevision
  ) {
    invalid("sourceRevision is not the exact approved S10BIS-019 render.video revision.");
  }
}
