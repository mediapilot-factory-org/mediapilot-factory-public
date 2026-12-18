import { randomUUID } from "node:crypto";

import {
  SubmitProductionReview,
  SubmitScriptReview,
} from "@mediapilot/application";
import type {
  ProductionReviewAcceptedResponse,
  ScriptReviewDecisionResponse,
  SubmitProductionReviewRequest,
  SubmitScriptReviewRequest,
} from "@mediapilot/contracts";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";

import type { WorkspaceBrowserScope } from "@mediapilot/application";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { ApiAccess } from "../../security/api-access.js";
import { ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

interface ScriptParams { scriptVersionId: string }
interface ProductionParams { productionRunId: string }
interface Dependencies {
  access: ApiAccess;
  cockpitBrowserAuth?: EditorialBrowserAuth<WorkspaceBrowserScope>;
  script: SubmitScriptReview;
  production: SubmitProductionReview;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("SCRIPT_REVIEW_INVALID", "body must be an object.");
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new DomainError(
      "SCRIPT_REVIEW_INVALID",
      "The review request contains unsupported fields.",
    );
  }
}

function requiredUuid(name: string, value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) {
    throw new DomainError("SCRIPT_REVIEW_INVALID", `${name} must be a UUID.`);
  }
  return value;
}

function requiredText(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
    throw new DomainError(
      "SCRIPT_REVIEW_INVALID",
      `${name} must be canonical non-blank text.`,
    );
  }
  return value;
}

function decision(value: unknown): "APPROVE" | "REJECT" {
  if (value !== "APPROVE" && value !== "REJECT") {
    throw new DomainError("SCRIPT_REVIEW_INVALID", "decision is invalid.");
  }
  return value;
}

export function registerReviewRoutes(
  app: FastifyInstance,
  dependencies: Dependencies,
): void {
  const scriptPaths=dependencies.cockpitBrowserAuth
    ? ["/api/v1/scripts/:scriptVersionId/review","/api/v1/cockpit/scripts/:scriptVersionId/review"]
    : ["/api/v1/scripts/:scriptVersionId/review"];
  for (const path of scriptPaths) app.post(
    path,
    async (
      request: FastifyRequest<{ Params: ScriptParams; Body: SubmitScriptReviewRequest }>,
      reply,
    ) => {
      try {
        const {actor, cockpitWorkspaceId} = await authenticateCockpitAction(request, dependencies.access, dependencies.cockpitBrowserAuth);
        const raw = object(request.body);
        exactKeys(raw, ["workspaceId", "decision", "reason"]);
        const workspaceId = requiredUuid("workspaceId", raw["workspaceId"]);
        assertCockpitActionWorkspace(cockpitWorkspaceId, workspaceId);
        await dependencies.access.requireWorkspaceRole({
          actor,
          workspaceId,
          allowedRoles: cockpitWorkspaceId === undefined ? ["OWNER", "EDITOR", "REVIEWER"] : ["OWNER"],
        });
        const value = await dependencies.script.execute({
          workspaceId,
          scriptVersionId: requiredUuid("scriptVersionId", request.params.scriptVersionId),
          reviewerId: actor.userId,
          decision: decision(raw["decision"]),
          reason: requiredText("reason", raw["reason"]),
          correlationId: dependencies.access.requireCorrelationId(
            request.headers["x-correlation-id"],
          ),
          createId: randomUUID,
        });
        const response: ScriptReviewDecisionResponse = value;
        return reply.send(response);
      } catch (error) {
        if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
        if (error instanceof DomainError) {
          return reply.status(422).send({
            error: { code: error.code, message: error.message },
          });
        }
        throw error;
      }
    },
  );

  app.post(
    "/api/v1/productions/:productionRunId/review",
    async (
      request: FastifyRequest<{ Params: ProductionParams; Body: SubmitProductionReviewRequest }>,
      reply,
    ) => {
      try {
        const {actor, cockpitWorkspaceId} = await authenticateCockpitAction(request, dependencies.access, dependencies.cockpitBrowserAuth);
        const raw = object(request.body);
        exactKeys(raw, [
          "workspaceId",
          "decision",
          "reason",
          "selectedVariantId",
          "selectionExplanation",
          "syntheticDisclosure",
        ]);
        const workspaceId = requiredUuid("workspaceId", raw["workspaceId"]);
        assertCockpitActionWorkspace(cockpitWorkspaceId, workspaceId);
        await dependencies.access.requireWorkspaceRole({
          actor,
          workspaceId,
          allowedRoles: cockpitWorkspaceId === undefined ? ["OWNER", "EDITOR", "REVIEWER"] : ["OWNER"],
        });
        const selectedVariantId = raw["selectedVariantId"];
        if (
          selectedVariantId !== undefined &&
          selectedVariantId !== "thumbnail-a" &&
          selectedVariantId !== "thumbnail-b" &&
          selectedVariantId !== "thumbnail-c"
        ) {
          throw new DomainError("SCRIPT_REVIEW_INVALID", "selectedVariantId is invalid.");
        }
        const correlationId = dependencies.access.requireCorrelationId(
          request.headers["x-correlation-id"],
        );
        const value = await dependencies.production.execute({
          workspaceId,
          productionRunId: requiredUuid("productionRunId", request.params.productionRunId),
          reviewerId: actor.userId,
          decision: decision(raw["decision"]),
          reason: requiredText("reason", raw["reason"]),
          correlationId,
          ...(selectedVariantId !== undefined ? { selectedVariantId } : {}),
          ...(Object.hasOwn(raw,"syntheticDisclosure")?{syntheticDisclosure:raw["syntheticDisclosure"]}:{}),
          ...(raw["selectionExplanation"] !== undefined
            ? { selectionExplanation: requiredText("selectionExplanation", raw["selectionExplanation"]) }
            : {}),
          createId: randomUUID,
        });
        const response: ProductionReviewAcceptedResponse = {
          decisionId: value.decision.decisionId,
          productionRunId: value.decision.productionRunId,
          workflowRunId: value.decision.workflowRunId,
          reviewerId: value.decision.reviewerId,
          decision: value.decision.decision,
          correlationId: value.decision.correlationId,
          jobId: value.job.jobId,
        };
        return reply.send(response);
      } catch (error) {
        if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
        if (error instanceof DomainError) {
          return reply.status(422).send({
            error: { code: error.code, message: error.message },
          });
        }
        throw error;
      }
    },
  );
}
