import type {
  ListWorkflowDeadLetters,
  ListWorkflowDeadLettersInput,
  RetryWorkflowStep,
  WorkflowDeadLetterEntry,
  WorkspaceBrowserScope,
} from "@mediapilot/application";
import type {
  ListWorkflowDeadLettersQuery,
  RetriedWorkflowStepResponse,
  RetryWorkflowStepRequest,
  WorkflowDeadLetterEntryResponse,
  WorkflowDeadLetterListResponse,
} from "@mediapilot/contracts";
import {
  DomainError,
  operableStepRunStatuses,
  type OperableStepRunStatus,
} from "@mediapilot/domain";
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { ApiAccessError, type ApiAccess } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";

interface WorkflowDeadLetterRouteDependencies {
  access: ApiAccess;
  listDeadLetters: ListWorkflowDeadLetters;
  retryWorkflowStep: RetryWorkflowStep;
  cockpitAuth?: EditorialBrowserAuth<WorkspaceBrowserScope>;
}

interface RetryParams {
  workflowRunId: string;
  stepRunId: string;
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidRequest(
  field: string,
  message: string,
): never {
  throw new DomainError(
    "STEP_RUN_INVALID_RETRY_REQUEST",
    message,
    { field },
  );
}

function isObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function requireObject(
  field: string,
  value: unknown,
): Record<string, unknown> {
  if (!isObject(value)) {
    return invalidRequest(field, `${field} must be an object.`);
  }

  return value;
}

function requireNonBlankString(
  field: string,
  value: unknown,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    return invalidRequest(
      field,
      `${field} must be a non-blank string.`,
    );
  }

  return value;
}

function requireUuid(
  field: string,
  value: unknown,
): string {
  const parsed = requireNonBlankString(field, value);

  if (!uuidPattern.test(parsed)) {
    return invalidRequest(field, `${field} must be a UUID.`);
  }

  return parsed;
}

function optionalString(
  field: string,
  value: unknown,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  return requireNonBlankString(field, value);
}

function parseListInput(
  value: unknown,
): ListWorkflowDeadLettersInput {
  const query = requireObject("query", value);
  const workflowRunId =
    query["workflowRunId"] === undefined
      ? undefined
      : requireUuid(
          "workflowRunId",
          query["workflowRunId"],
        );
  const status = optionalString("status", query["status"]);
  const cursor = optionalString("cursor", query["cursor"]);

  if (
    status !== undefined &&
    !operableStepRunStatuses.includes(
      status as OperableStepRunStatus,
    )
  ) {
    return invalidRequest(
      "status",
      "status must be FAILED or BLOCKED.",
    );
  }

  let limit: number | undefined;

  if (query["limit"] !== undefined) {
    const rawLimit = requireNonBlankString(
      "limit",
      query["limit"],
    );

    if (!/^\d+$/.test(rawLimit)) {
      return invalidRequest(
        "limit",
        "limit must be an integer between 1 and 100.",
      );
    }

    limit = Number(rawLimit);
  }

  return {
    workspaceId: requireUuid(
      "workspaceId",
      query["workspaceId"],
    ),
    ...(workflowRunId !== undefined
      ? { workflowRunId }
      : {}),
    ...(status !== undefined
      ? { status: status as OperableStepRunStatus }
      : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

function parseRetryRequest(
  bodyValue: unknown,
  paramsValue: unknown,
): RetryWorkflowStepRequest & RetryParams {
  const body = requireObject("body", bodyValue);
  const allowedBodyKeys = new Set([
    "workspaceId",
    "expectedVersion",
    "reason",
  ]);
  if (Object.keys(body).some((key) => !allowedBodyKeys.has(key))) {
    return invalidRequest(
      "body",
      "body contains unsupported fields.",
    );
  }
  const params = requireObject("params", paramsValue);
  const expectedVersion = body["expectedVersion"];

  if (
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return invalidRequest(
      "expectedVersion",
      "expectedVersion must be a positive integer.",
    );
  }

  return {
    workspaceId: requireUuid(
      "workspaceId",
      body["workspaceId"],
    ),
    workflowRunId: requireUuid(
      "workflowRunId",
      params["workflowRunId"],
    ),
    stepRunId: requireUuid(
      "stepRunId",
      params["stepRunId"],
    ),
    expectedVersion,
    reason: requireNonBlankString(
      "reason",
      body["reason"],
    ),
  };
}

function sendDomainError(
  reply: FastifyReply,
  error: DomainError,
): FastifyReply {
  const statusCode =
    error.code === "STEP_RUN_NOT_FOUND"
      ? 404
      : [
          "STEP_RUN_NOT_OPERABLE",
          "STEP_RUN_VERSION_CONFLICT",
          "STEP_RUN_RETRY_NOT_ALLOWED",
        ].includes(error.code)
        ? 409
        : 422;

  return reply.status(statusCode).send({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    },
  });
}

function toResponse(
  entry: WorkflowDeadLetterEntry,
): WorkflowDeadLetterEntryResponse {
  return {
    ...entry,
    errorMessage:
      entry.errorMessage === null
        ? null
        : entry.errorClassification === "PERMANENT"
          ? "The step requires operator intervention."
          : entry.errorClassification === "TRANSIENT"
            ? "The step exhausted its automatic retries."
            : "The step execution failed.",
    retryAt: entry.retryAt?.toISOString() ?? null,
    startedAt: entry.startedAt?.toISOString() ?? null,
    finishedAt: entry.finishedAt.toISOString(),
  };
}

export function registerWorkflowDeadLetterRoutes(
  app: FastifyInstance,
  dependencies: WorkflowDeadLetterRouteDependencies,
): void {
  app.get(
    "/api/v1/workflows/dlq",
    async (
      request: FastifyRequest<{
        Querystring: ListWorkflowDeadLettersQuery;
      }>,
      reply,
    ) => {
      try {
        const actor = await dependencies.access.authenticate(
          request.headers.authorization,
        );
        const input = parseListInput(request.query);
        await dependencies.access.requireWorkspaceRole({
          actor,
          workspaceId: input.workspaceId,
          allowedRoles: ["OWNER", "OPERATOR"],
        });
        const result = await dependencies.listDeadLetters.execute(
          input,
        );

        const response: WorkflowDeadLetterListResponse = {
          items: result.items.map(toResponse),
          nextCursor: result.nextCursor,
        };

        return reply.send(response);
      } catch (error) {
        if (error instanceof ApiAccessError) {
          return sendApiAccessError(reply, error);
        }
        if (error instanceof DomainError) {
          return sendDomainError(reply, error);
        }

        throw error;
      }
    },
  );

  app.post(
    "/api/v1/workflows/:workflowRunId/steps/:stepRunId/retry",
    async (
      request: FastifyRequest<{
        Params: RetryParams;
        Body: RetryWorkflowStepRequest;
      }>,
      reply,
    ) => {
      try {
        const {actor,cockpitWorkspaceId} = await authenticateCockpitAction(request,dependencies.access,dependencies.cockpitAuth);
        const body = parseRetryRequest(
          request.body,
          request.params,
        );
        assertCockpitActionWorkspace(cockpitWorkspaceId,body.workspaceId);
        await dependencies.access.requireWorkspaceRole({
          actor,
          workspaceId: body.workspaceId,
          allowedRoles: cockpitWorkspaceId === undefined ? ["OWNER", "OPERATOR"] : ["OWNER"],
        });
        const correlationId = dependencies.access.requireCorrelationId(
          request.headers["x-correlation-id"],
        );
        const retried = await dependencies.retryWorkflowStep.execute({
          workspaceId: body.workspaceId,
          workflowRunId: body.workflowRunId,
          stepRunId: body.stepRunId,
          expectedVersion: body.expectedVersion,
          requestedBy: actor.userId,
          correlationId,
          reason: body.reason,
        });

        const response: RetriedWorkflowStepResponse = retried;
        return reply.send(response);
      } catch (error) {
        if (error instanceof ApiAccessError) {
          return sendApiAccessError(reply, error);
        }
        if (error instanceof DomainError) {
          return sendDomainError(reply, error);
        }

        throw error;
      }
    },
  );
}
