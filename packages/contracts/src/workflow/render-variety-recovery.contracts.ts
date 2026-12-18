export interface RenderVarietyRecoveryRequest {
  reviewSetId?: string;
  prepareReview?: {reviewSetId:string;dossierHash:string;storyboardHash:string};
  workspaceId: string;
  expectedVersion: number;
  sourceSnapshotHash: string;
  reason: string;
}

/** Creating this authority does not enqueue or execute a workflow step. */
export interface RenderVarietyRecoveryResponse {
  schemaVersion: "render-variety-recovery.v1";
  workspaceId: string;
  workflowRunId: string;
  stepRunId: string;
  sourceSnapshotHash: string;
  evidenceHash: string;
  downgradedSceneIds: readonly string[];
  expectedFreezeHash: string;
  nextAttemptNumber: number;
  approvedAt: string;
  retryTriggered: false;
}
