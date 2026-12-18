import {
  DomainError,
  operableStepRunStatuses,
  type OperableStepRunStatus,
} from "@mediapilot/domain";

import type {
  WorkflowDeadLetterCursor,
  WorkflowDeadLetterEntry,
  WorkflowDeadLetterRepository,
} from "./workflow-dead-letter.repository.js";

export interface ListWorkflowDeadLettersInput {
  workspaceId: string;
  workflowRunId?: string;
  status?: OperableStepRunStatus;
  cursor?: string;
  limit?: number;
}

export interface ListWorkflowDeadLettersResult {
  items: readonly WorkflowDeadLetterEntry[];
  nextCursor: string | null;
}

function invalidQuery(message: string): never {
  throw new DomainError(
    "STEP_RUN_INVALID_RETRY_REQUEST",
    message,
  );
}

function isNonBlankString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== ""
  );
}

function decodeCursor(value: string): WorkflowDeadLetterCursor {
  try {
    const decoded = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as unknown;

    if (
      !Array.isArray(decoded) ||
      decoded.length !== 2 ||
      typeof decoded[0] !== "string" ||
      typeof decoded[1] !== "string"
    ) {
      return invalidQuery("The dead-letter cursor is invalid.");
    }

    const finishedAt = new Date(decoded[0]);

    if (Number.isNaN(finishedAt.getTime()) || decoded[1].trim() === "") {
      return invalidQuery("The dead-letter cursor is invalid.");
    }

    return {
      finishedAt,
      stepRunId: decoded[1],
    };
  } catch {
    return invalidQuery("The dead-letter cursor is invalid.");
  }
}

function encodeCursor(cursor: WorkflowDeadLetterCursor): string {
  return Buffer.from(JSON.stringify([
    cursor.finishedAt.toISOString(),
    cursor.stepRunId,
  ])).toString("base64url");
}

export class ListWorkflowDeadLetters {
  public constructor(
    private readonly repository: WorkflowDeadLetterRepository,
  ) {}

  public async execute(
    input: ListWorkflowDeadLettersInput,
  ): Promise<ListWorkflowDeadLettersResult> {
    if (!isNonBlankString(input.workspaceId)) {
      invalidQuery("workspaceId must not be blank.");
    }

    if (
      input.workflowRunId !== undefined &&
      !isNonBlankString(input.workflowRunId)
    ) {
      invalidQuery("workflowRunId must not be blank.");
    }

    if (
      input.status !== undefined &&
      !operableStepRunStatuses.includes(input.status)
    ) {
      invalidQuery("status must be FAILED or BLOCKED.");
    }

    const limit = input.limit ?? 50;

    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      invalidQuery("limit must be an integer between 1 and 100.");
    }

    const page = await this.repository.list({
      workspaceId: input.workspaceId,
      ...(input.workflowRunId !== undefined
        ? { workflowRunId: input.workflowRunId }
        : {}),
      ...(input.status !== undefined
        ? { status: input.status }
        : {}),
      limit,
      ...(input.cursor !== undefined
        ? { cursor: decodeCursor(input.cursor) }
        : {}),
    });

    return {
      items: page.items,
      nextCursor:
        page.nextCursor === null
          ? null
          : encodeCursor(page.nextCursor),
    };
  }
}
