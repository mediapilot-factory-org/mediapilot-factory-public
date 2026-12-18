import type {
  ApproveStory,
  CreateStory,
  GetStory,
  WorkspaceBrowserScope,
} from "@mediapilot/application";
import type {
  ApproveStoryRequest,
  CreateStoryRequest,
  StoryResponse,
} from "@mediapilot/contracts";
import {
  DomainError,
  storyRiskLevels,
} from "@mediapilot/domain";
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";

interface StoryRouteDependencies {
  access: ApiAccess;
  createStory: CreateStory;
  getStory: GetStory;
  approveStory: ApproveStory;
}

interface StoryParams {
  id: string;
}

interface StoryQuery {
  workspaceId: string;
}

function exactBodyKeys(
  value: unknown,
  allowed: readonly string[],
): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("STORY_INVALID_INPUT", "body must be an object.");
  }
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new DomainError(
      "STORY_INVALID_INPUT",
      "body contains unsupported fields.",
      { field: "body" },
    );
  }
}

function toStoryResponse(
  story: Awaited<ReturnType<GetStory["execute"]>>,
): StoryResponse {
  return {
    id: story.id,
    workspaceId: story.workspaceId,
    channelProfileId: story.channelProfileId,
    topicCandidateId: story.topicCandidateId,
    title: story.title,
    angle: story.angle,
    promise: story.promise,
    whyNow: story.whyNow,
    viewerValue: story.viewerValue,
    editorialOpportunityRef:
      story.editorialOpportunityRef,
    differentiationStatement:
      story.differentiationStatement,
    audience: story.audience,
    summary: story.summary,
    status: story.status,
    riskLevel: story.riskLevel,
    factsVersion: story.factsVersion,
    frozenStrategyVersionId:
      story.frozenStrategyVersionId,
    frozenTemplateVersionId:
      story.frozenTemplateVersionId,
    approvedBy: story.approvedBy,
    approvedAt: story.approvedAt?.toISOString() ?? null,
    createdAt: story.createdAt.toISOString(),
    updatedAt: story.updatedAt.toISOString(),
    version: story.version,
  };
}

function sendDomainError(
  reply: FastifyReply,
  error: DomainError,
): FastifyReply {
  const statusCode =
    error.code === "STORY_NOT_FOUND"
      ? 404
      : ["STORY_VERSION_CONFLICT", "STORY_CREATE_CONFLICT"].includes(error.code)
        ? 409
        : 422;

  return reply.status(statusCode).send({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details
        ? { details: error.details }
        : {}),
    },
  });
}

function cockpitStoryId(workspaceId: string, operationId: string): string {
  const hash = createHash("sha256").update("mediapilot-factory/cockpit-story/v1\0")
    .update(workspaceId.toLowerCase()).update("\0").update(operationId).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function registerStoryRoutes(
  app: FastifyInstance,
  dependencies: StoryRouteDependencies,
  cockpitAuth?: EditorialBrowserAuth<WorkspaceBrowserScope>,
): void {
  const prefixes = cockpitAuth ? ["/api/v1", "/api/v1/cockpit"] : ["/api/v1"];
  for (const prefix of prefixes) app.post(
    prefix + "/stories",
    async (
      request: FastifyRequest<{
        Body: CreateStoryRequest;
      }>,
      reply,
    ) => {
      try {
        const { actor, cockpitWorkspaceId } = await authenticateCockpitAction(request, dependencies.access, cockpitAuth);
        exactBodyKeys(request.body, [
          "workspaceId", "channelProfileId", "topicCandidateId", "title",
          "angle", "promise", "whyNow", "viewerValue",
          "editorialOpportunityRef", "differentiationStatement", "audience",
          "summary", "riskLevel",
        ]);
        const body = request.body;
        if (typeof body.workspaceId !== "string" || typeof body.channelProfileId !== "string") {
          throw new DomainError("STORY_INVALID_INPUT", "Workspace and channel identities are required.");
        }
        assertCockpitActionWorkspace(cockpitWorkspaceId, body.workspaceId);
        await dependencies.access.requireChannelRole({
          actor,
          workspaceId: body.workspaceId,
          channelProfileId: body.channelProfileId,
          allowedRoles: cockpitWorkspaceId === undefined ? ["OWNER", "EDITOR"] : ["OWNER"],
        });

        if (!storyRiskLevels.includes(body.riskLevel)) {
          throw new DomainError(
            "STORY_INVALID_INPUT",
            "The risk level is invalid.",
            { field: "riskLevel" },
          );
        }

        const id = cockpitWorkspaceId === undefined ? randomUUID() : cockpitStoryId(
          cockpitWorkspaceId, dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]),
        );
        const story = await dependencies.createStory.execute({
          id,
          workspaceId: body.workspaceId,
          channelProfileId: body.channelProfileId,
          topicCandidateId:
            body.topicCandidateId ?? null,
          title: body.title,
          angle: body.angle,
          promise: body.promise,
          whyNow: body.whyNow,
          viewerValue: body.viewerValue,
          editorialOpportunityRef:
            body.editorialOpportunityRef ?? null,
          differentiationStatement:
            body.differentiationStatement ?? null,
          audience: body.audience,
          summary: body.summary,
          riskLevel: body.riskLevel,
        }, cockpitWorkspaceId !== undefined);

        return reply
          .status(201)
          .send(toStoryResponse(story));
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

  app.get(
    "/api/v1/stories/:id",
    async (
      request: FastifyRequest<{
        Params: StoryParams;
        Querystring: StoryQuery;
      }>,
      reply,
    ) => {
      try {
        const actor = await dependencies.access.authenticate(
          request.headers.authorization,
        );
        await dependencies.access.requireWorkspaceRole({
          actor,
          workspaceId: request.query.workspaceId,
          allowedRoles: ["OWNER", "EDITOR", "REVIEWER", "OPERATOR", "VIEWER"],
        });
        const story = await dependencies.getStory.execute({
          workspaceId: request.query.workspaceId,
          storyId: request.params.id,
        });

        return reply.send(toStoryResponse(story));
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

  for (const prefix of prefixes) app.post(
    prefix + "/stories/:id/approve",
    async (
      request: FastifyRequest<{
        Params: StoryParams;
        Body: ApproveStoryRequest;
      }>,
      reply,
    ) => {
      try {
        exactBodyKeys(request.body, ["workspaceId", "expectedVersion"]);
        const { actor, cockpitWorkspaceId } = await authenticateCockpitAction(request, dependencies.access, cockpitAuth);
        const { workspaceId } = request.body;
        if (typeof workspaceId !== "string") throw new DomainError("STORY_INVALID_INPUT", "Workspace identity is required.");
        assertCockpitActionWorkspace(cockpitWorkspaceId, workspaceId);
        await dependencies.access.requireWorkspaceRole({
          actor, workspaceId, allowedRoles: cockpitWorkspaceId === undefined ? ["OWNER", "EDITOR", "REVIEWER"] : ["OWNER"],
        });
        if (cockpitWorkspaceId !== undefined) {
          const story = await dependencies.getStory.execute({ workspaceId, storyId: request.params.id });
          await dependencies.access.requireChannelRole({ actor, workspaceId, channelProfileId: story.channelProfileId, allowedRoles: ["OWNER"] });
        }
        const correlationId = dependencies.access.requireCorrelationId(
          request.headers["x-correlation-id"],
        );
        const story =
          await dependencies.approveStory.execute({
            storyId: request.params.id,
            workspaceId: request.body.workspaceId,
            approvedBy: actor.userId,
            expectedVersion:
              request.body.expectedVersion,
            correlationId,
          });

        return reply.send(toStoryResponse(story));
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
