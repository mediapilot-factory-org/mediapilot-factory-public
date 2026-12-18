import type { ReconcileStepJob } from "@mediapilot/application";
import type {
  ReconciledStepJobResponse,
  ReconcileStepJobRequest,
} from "@mediapilot/contracts";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";

import type { WorkspaceBrowserScope } from "@mediapilot/application";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { ApiAccess } from "../../security/api-access.js";
import { ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

interface Params {
  workflowRunId: string;
  stepRunId: string;
  jobAttemptId: string;
}

interface Dependencies {
  access: ApiAccess;
  cockpitBrowserAuth?: EditorialBrowserAuth<WorkspaceBrowserScope>;
  reconcile: ReconcileStepJob;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function requiredUuid(name: string, value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      `${name} must be a UUID.`,
      { field: name },
    );
  }
  return value;
}

function parseExternalEvidence(
  value: unknown,
): ReconcileStepJobRequest["externalEvidence"] {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "externalEvidence must be an object.",
      { field: "externalEvidence" },
    );
  }

  const record = value as Record<string, unknown>;
  const allowed = new Set([
    "source",
    "service",
    "method",
    "providerRunId",
    "windowStart",
    "windowEnd",
    "observedRequestCount",
    "successfulRequestCount",
  ]);
  const keys = Object.keys(record);
  if (keys.length !== allowed.size || keys.some((key) => !allowed.has(key))) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "externalEvidence fields are invalid.",
      { field: "externalEvidence" },
    );
  }

  if (
    record["source"] !== "GOOGLE_CLOUD_MONITORING" ||
    record["service"] !== "texttospeech.googleapis.com" ||
    record["method"] !==
      "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech" ||
    record["observedRequestCount"] !== 1 ||
    record["successfulRequestCount"] !== 1
  ) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "externalEvidence authority is invalid.",
      { field: "externalEvidence" },
    );
  }

  const windowStart = record["windowStart"];
  const windowEnd = record["windowEnd"];
  if (typeof windowStart !== "string" || typeof windowEnd !== "string") {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "externalEvidence window must use ISO timestamps.",
      { field: "externalEvidence" },
    );
  }

  const start = Date.parse(windowStart);
  const end = Date.parse(windowEnd);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start ||
    end - start > 300_000
  ) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "externalEvidence time window is invalid.",
      { field: "externalEvidence" },
    );
  }

  return {
    source: "GOOGLE_CLOUD_MONITORING",
    service: "texttospeech.googleapis.com",
    method: "google.cloud.texttospeech.v1beta1.TextToSpeech.SynthesizeSpeech",
    providerRunId: requiredUuid(
      "externalEvidence.providerRunId",
      record["providerRunId"],
    ),
    windowStart,
    windowEnd,
    observedRequestCount: 1,
    successfulRequestCount: 1,
  };
}

function parseApproval(value: unknown): ReconcileStepJobRequest["approval"] {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("STEP_JOB_INVALID_RECONCILIATION_REQUEST", "approval must be an object.", { field: "approval" });
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set(["kind", "scope", "providerRunId", "expectedNextAttempt", "exactlyOneProviderCall"]);
  if (Object.keys(record).length !== allowed.size || Object.keys(record).some((key) => !allowed.has(key)) ||
    record["kind"] !== "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE" ||
    record["scope"] !== "S10BIS_019_ATTEMPT4_VOICE_RECOVERY" ||
    record["expectedNextAttempt"] !== 4 || record["exactlyOneProviderCall"] !== true) {
    throw new DomainError("STEP_JOB_INVALID_RECONCILIATION_REQUEST", "approval authority is invalid.", { field: "approval" });
  }
  return {
    kind: "IRRECOVERABLE_SUCCESSFUL_PROVIDER_RESPONSE",
    scope: "S10BIS_019_ATTEMPT4_VOICE_RECOVERY",
    providerRunId: requiredUuid("approval.providerRunId", record["providerRunId"]),
    expectedNextAttempt: 4,
    exactlyOneProviderCall: true,
  };
}

function body(value: unknown): ReconcileStepJobRequest {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "body must be an object.",
    );
  }
  const record = value as Record<string, unknown>;
  const allowedBodyKeys = new Set(["workspaceId", "reason", "externalEvidence", "approval"]);
  if (Object.keys(record).some((key) => !allowedBodyKeys.has(key))) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "body contains unsupported fields.",
      { field: "body" },
    );
  }
  if (
    typeof record["reason"] !== "string" ||
    record["reason"].trim() === "" ||
    record["reason"] !== record["reason"].trim() ||
    record["reason"].length > 1_024
  ) {
    throw new DomainError(
      "STEP_JOB_INVALID_RECONCILIATION_REQUEST",
      "reason must be a non-blank string.",
      { field: "reason" },
    );
  }
  const externalEvidence = parseExternalEvidence(record["externalEvidence"]);
  const approval = parseApproval(record["approval"]);
  return {
    workspaceId: requiredUuid("workspaceId", record["workspaceId"]),
    reason: record["reason"],
    ...(externalEvidence === undefined ? {} : { externalEvidence }),
    ...(approval === undefined ? {} : { approval }),
  };
}

export function registerStepJobReconciliationRoutes(
  app: FastifyInstance,
  dependencies: Dependencies,
): void {
  const command = "/workflows/:workflowRunId/steps/:stepRunId/attempts/:jobAttemptId/reconcile";
  for (const prefix of ["/api/v1", "/api/v1/cockpit"]) app.post(
    prefix + command,
    async (
      request: FastifyRequest<{ Params: Params; Body: ReconcileStepJobRequest }>,
      reply,
    ) => {
      try {
        const {actor, cockpitWorkspaceId} = await authenticateCockpitAction(request, dependencies.access, dependencies.cockpitBrowserAuth);
        const input = body(request.body);
        assertCockpitActionWorkspace(cockpitWorkspaceId, input.workspaceId);
        await dependencies.access.requireWorkspaceRole({
          actor,
          workspaceId: input.workspaceId,
          allowedRoles: ["OWNER", "OPERATOR"],
        });
        const correlationId = dependencies.access.requireCorrelationId(
          request.headers["x-correlation-id"],
        );
        const value = await dependencies.reconcile.execute({
          workspaceId: input.workspaceId,
          workflowRunId: requiredUuid("workflowRunId", request.params.workflowRunId),
          stepRunId: requiredUuid("stepRunId", request.params.stepRunId),
          jobAttemptId: requiredUuid("jobAttemptId", request.params.jobAttemptId),
          reconciledBy: actor.userId,
          correlationId,
          reason: input.reason,
          now: new Date(),
          ...(input.externalEvidence === undefined ? {} : { externalEvidence: input.externalEvidence }),
          ...(input.approval === undefined ? {} : { approval: input.approval }),
        });
        const response: ReconciledStepJobResponse = {
          ...value,
          replayAuthorizedAt: value.replayAuthorizedAt.toISOString(),
        };
        return reply.send(response);
      } catch (error) {
        if (error instanceof ApiAccessError) {
          return sendApiAccessError(reply, error);
        }
        if (error instanceof DomainError) {
          const statusCode = error.code === "STEP_JOB_NOT_FOUND"
            ? 404
            : error.code === "STEP_JOB_EXTERNAL_RECONCILIATION_REQUIRED"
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
        throw error;
      }
    },
  );
}
