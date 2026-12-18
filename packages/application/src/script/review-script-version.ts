import { DomainError } from "@mediapilot/domain";

export type ScriptReviewDecision = "APPROVE" | "REJECT";

export interface ScriptReviewDecisionV1 {
  schemaVersion: "script-review-decision.v1";
  decisionId: string;
  workspaceId: string;
  scriptVersionId: string;
  reviewerId: string;
  decision: ScriptReviewDecision;
  reason: string;
  correlationId: string;
}

export interface ScriptReviewDecisionRepository {
  record(
    decision: ScriptReviewDecisionV1,
  ): Promise<ScriptReviewDecisionV1>;
}

export interface SubmitScriptReviewInput {
  workspaceId: string;
  scriptVersionId: string;
  reviewerId: string;
  decision: ScriptReviewDecision;
  reason: string;
  correlationId: string;
  createId: () => string;
}

function text(name: string, value: string, maximum = 1_024): string {
  if (value.trim() === "" || value !== value.trim() || value.length > maximum) {
    throw new DomainError(
      "SCRIPT_REVIEW_INVALID",
      `${name} must be canonical bounded text.`,
      { field: name },
    );
  }
  return value;
}

export class SubmitScriptReview {
  public constructor(private readonly decisions: ScriptReviewDecisionRepository) {}

  public async execute(
    input: SubmitScriptReviewInput,
  ): Promise<ScriptReviewDecisionV1> {
    if (input.decision !== "APPROVE" && input.decision !== "REJECT") {
      throw new DomainError("SCRIPT_REVIEW_INVALID", "decision is invalid.");
    }
    const decision: ScriptReviewDecisionV1 = Object.freeze({
      schemaVersion: "script-review-decision.v1",
      decisionId: text("decisionId", input.createId()),
      workspaceId: text("workspaceId", input.workspaceId),
      scriptVersionId: text("scriptVersionId", input.scriptVersionId),
      reviewerId: text("reviewerId", input.reviewerId),
      decision: input.decision,
      reason: text("reason", input.reason),
      correlationId: text("correlationId", input.correlationId),
    });
    return this.decisions.record(decision);
  }
}
