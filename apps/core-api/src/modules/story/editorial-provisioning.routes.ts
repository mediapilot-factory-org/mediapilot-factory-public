import {
  editorialSourceTypes,
  storyFactTypes,
  storySourceRoles,
  type CreateEditorialSource,
  type CreateEditorialSourceItem,
  type CreateVerifiedStoryFact,
  type DecideSourceItemSafety,
  type MarkStoryReadyForReview,
  type StartStoryResearch,
  type VerifyStorySource,
  type StoryRepository,
  type WorkspaceBrowserScope,
} from "@mediapilot/application";
import type {
  CreateEditorialSourceItemRequest,
  CreateEditorialSourceRequest,
  CreateVerifiedStoryFactRequest,
  DecideSourceItemSafetyRequest,
  EditorialSourceItemResponse,
  EditorialSourceResponse,
  MarkStoryReadyForReviewRequest,
  StartStoryResearchRequest,
  VerifiedStoryFactResponse,
  VerifiedStorySourceResponse,
  VerifyStorySourceRequest,
} from "@mediapilot/contracts";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";

interface Dependencies {
  access: ApiAccess;
  createSource: CreateEditorialSource;
  createSourceItem: CreateEditorialSourceItem;
  decideSafety: DecideSourceItemSafety;
  verifyStorySource: VerifyStorySource;
  createVerifiedFact: CreateVerifiedStoryFact;
  markReady: MarkStoryReadyForReview;
  startResearch: StartStoryResearch;
  cockpit?: { auth: EditorialBrowserAuth<WorkspaceBrowserScope>; stories: Pick<StoryRepository, "findById"> };
}
interface IdParams { id: string }
interface SourceParams { sourceId: string }
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function exactBody(value: unknown, allowed: readonly string[]): void {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new DomainError(
      "EDITORIAL_PROVISIONING_INVALID",
      "The request body is invalid or contains unsupported fields.",
    );
  }
}
function uuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new DomainError(
      "EDITORIAL_PROVISIONING_INVALID",
      `${field} must be a UUID.`,
      { field },
    );
  }
  return value;
}
function date(value: string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString() !== value) {
    throw new DomainError(
      "EDITORIAL_PROVISIONING_INVALID",
      "publishedAt must be an ISO-8601 UTC instant.",
      { field: "publishedAt" },
    );
  }
  return parsed;
}
function sourceResponse(
  source: Awaited<ReturnType<CreateEditorialSource["execute"]>>,
): EditorialSourceResponse {
  return { ...source, createdAt: source.createdAt.toISOString() };
}
function itemResponse(
  item: Awaited<ReturnType<CreateEditorialSourceItem["execute"]>>,
): EditorialSourceItemResponse {
  return {
    ...item,
    publishedAt: item.publishedAt?.toISOString() ?? null,
    fetchedAt: item.fetchedAt.toISOString(),
  };
}
function errorResponse(reply: FastifyReply, error: DomainError): FastifyReply {
  const status = error.code === "EDITORIAL_PROVISIONING_NOT_FOUND"
    ? 404
    : error.code === "EDITORIAL_PROVISIONING_CONFLICT" ||
        error.code === "STORY_VERSION_CONFLICT"
      ? 409
      : 422;
  return reply.status(status).send({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    },
  });
}
async function authorized(
  request: FastifyRequest,
  { access, cockpit }: Dependencies,
  workspaceId: string,
  allowedRoles: readonly ("OWNER" | "EDITOR" | "REVIEWER")[],
  storyId?: string,
) {
  const { actor, cockpitWorkspaceId } = await authenticateCockpitAction(request, access, cockpit?.auth);
  if (cockpitWorkspaceId !== undefined) uuid(workspaceId,"workspaceId");
  assertCockpitActionWorkspace(cockpitWorkspaceId, workspaceId);
  await access.requireWorkspaceRole({ actor, workspaceId, allowedRoles: cockpitWorkspaceId === undefined ? allowedRoles : ["OWNER"] });
  if (storyId !== undefined && cockpitWorkspaceId !== undefined && cockpit) {
    const story = await cockpit.stories.findById(workspaceId,uuid(storyId,"storyId"));
    if (!story) throw new DomainError("EDITORIAL_PROVISIONING_NOT_FOUND","Story was not found.");
    await access.requireChannelRole({ actor, workspaceId, channelProfileId:story.channelProfileId, allowedRoles:["OWNER"] });
  }
  return {
    actor,
    correlationId: access.requireCorrelationId(request.headers["x-correlation-id"]),
  };
}
function wrap(handler: () => Promise<unknown>, reply: FastifyReply): Promise<unknown> {
  return handler().catch((error: unknown) => {
    if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
    if (error instanceof DomainError) return errorResponse(reply, error);
    throw error;
  });
}

export function registerEditorialProvisioningRoutes(
  app: FastifyInstance,
  deps: Dependencies,
): void {
  const prefixes=deps.cockpit?["/api/v1","/api/v1/cockpit"]:["/api/v1"];
  for (const prefix of prefixes) app.post(
    prefix + "/sources",
    (request: FastifyRequest<{ Body: CreateEditorialSourceRequest }>, reply) =>
      wrap(async () => {
        exactBody(request.body, [
          "id", "workspaceId", "name", "sourceType", "baseUrl", "language", "trustScore",
        ]);
        if (!editorialSourceTypes.includes(request.body.sourceType)) {
          throw new DomainError("EDITORIAL_PROVISIONING_INVALID", "sourceType is invalid.");
        }
        const authority = await authorized(
          request, deps, request.body.workspaceId, ["OWNER", "EDITOR"],
        );
        const source = await deps.createSource.execute({
          ...request.body,
          id: uuid(request.body.id, "id"),
          baseUrl: request.body.baseUrl ?? null,
          language: request.body.language ?? null,
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
        });
        return reply.status(201).send(sourceResponse(source));
      }, reply),
  );

  for (const prefix of prefixes) app.post(
    prefix + "/sources/:sourceId/items",
    (request: FastifyRequest<{ Params: SourceParams; Body: CreateEditorialSourceItemRequest }>, reply) =>
      wrap(async () => {
        exactBody(request.body, [
          "id", "workspaceId", "externalId", "canonicalUrl", "title", "publishedAt", "contentText",
        ]);
        const authority = await authorized(
          request, deps, request.body.workspaceId, ["OWNER", "EDITOR"],
        );
        const item = await deps.createSourceItem.execute({
          ...request.body,
          id: uuid(request.body.id, "id"),
          sourceId: uuid(request.params.sourceId, "sourceId"),
          externalId: request.body.externalId ?? null,
          publishedAt: date(request.body.publishedAt),
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
        });
        return reply.status(201).send(itemResponse(item));
      }, reply),
  );

  for (const prefix of prefixes) app.post(
    prefix + "/source-items/:id/safety",
    (request: FastifyRequest<{ Params: IdParams; Body: DecideSourceItemSafetyRequest }>, reply) =>
      wrap(async () => {
        exactBody(request.body, ["workspaceId", "decision"]);
        if (request.body.decision !== "SAFE" && request.body.decision !== "BLOCKED") {
          throw new DomainError("EDITORIAL_PROVISIONING_INVALID", "decision must be SAFE or BLOCKED.");
        }
        const authority = await authorized(
          request, deps, request.body.workspaceId, ["OWNER", "EDITOR", "REVIEWER"],
        );
        const item = await deps.decideSafety.execute({
          workspaceId: request.body.workspaceId,
          sourceItemId: uuid(request.params.id, "sourceItemId"),
          decision: request.body.decision,
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
        });
        return reply.send(itemResponse(item));
      }, reply),
  );

  for (const prefix of prefixes) app.post(
    prefix + "/stories/:id/start-research",
    (request: FastifyRequest<{ Params: IdParams; Body: StartStoryResearchRequest }>, reply) =>
      wrap(async () => {
        exactBody(request.body, ["workspaceId", "expectedStoryVersion"]);
        const authority = await authorized(
          request, deps, request.body.workspaceId, ["OWNER", "EDITOR"], request.params.id,
        );
        const story = await deps.startResearch.execute({
          storyId: uuid(request.params.id, "storyId"),
          workspaceId: request.body.workspaceId,
          expectedStoryVersion: request.body.expectedStoryVersion,
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
        });
        return reply.send({
          ...story,
          approvedAt: story.approvedAt?.toISOString() ?? null,
          createdAt: story.createdAt.toISOString(),
          updatedAt: story.updatedAt.toISOString(),
        });
      }, reply),
  );

  for (const prefix of prefixes) app.post(
    prefix + "/stories/:id/sources/verify",
    (request: FastifyRequest<{ Params: IdParams; Body: VerifyStorySourceRequest }>, reply) =>
      wrap(async () => {
        exactBody(request.body, [
          "workspaceId", "sourceItemId", "role", "claimNotes", "expectedStoryVersion",
        ]);
        if (!storySourceRoles.includes(request.body.role)) {
          throw new DomainError("EDITORIAL_PROVISIONING_INVALID", "role is invalid.");
        }
        const authority = await authorized(
          request, deps, request.body.workspaceId, ["OWNER", "EDITOR", "REVIEWER"], request.params.id,
        );
        const linked = await deps.verifyStorySource.execute({
          ...request.body,
          storyId: uuid(request.params.id, "storyId"),
          sourceItemId: uuid(request.body.sourceItemId, "sourceItemId"),
          claimNotes: request.body.claimNotes ?? null,
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
        });
        const response: VerifiedStorySourceResponse = {
          ...linked,
          verifiedAt: linked.verifiedAt.toISOString(),
        };
        return reply.status(201).send(response);
      }, reply),
  );

  for (const prefix of prefixes) app.post(
    prefix + "/stories/:id/facts/verify",
    (request: FastifyRequest<{ Params: IdParams; Body: CreateVerifiedStoryFactRequest }>, reply) =>
      wrap(async () => {
        exactBody(request.body, [
          "id", "workspaceId", "statement", "factType", "confidence", "sourceRefs", "expectedStoryVersion",
        ]);
        if (!Array.isArray(request.body.sourceRefs)) {
          throw new DomainError(
            "EDITORIAL_PROVISIONING_INVALID",
            "sourceRefs must be an array.",
            { field: "sourceRefs" },
          );
        }
        if (!storyFactTypes.includes(request.body.factType)) {
          throw new DomainError("EDITORIAL_PROVISIONING_INVALID", "factType is invalid.");
        }
        const authority = await authorized(
          request, deps, request.body.workspaceId, ["OWNER", "EDITOR", "REVIEWER"], request.params.id,
        );
        const fact = await deps.createVerifiedFact.execute({
          ...request.body,
          id: uuid(request.body.id, "id"),
          storyId: uuid(request.params.id, "storyId"),
          sourceRefs: request.body.sourceRefs.map((ref) => uuid(ref, "sourceRefs")),
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
        });
        const response: VerifiedStoryFactResponse = {
          ...fact,
          createdAt: fact.createdAt.toISOString(),
          verifiedAt: fact.verifiedAt.toISOString(),
        };
        return reply.status(201).send(response);
      }, reply),
  );

  for (const prefix of prefixes) app.post(
    prefix + "/stories/:id/ready-for-review",
    (request: FastifyRequest<{ Params: IdParams; Body: MarkStoryReadyForReviewRequest }>, reply) =>
      wrap(async () => {
        exactBody(request.body, ["workspaceId", "expectedStoryVersion"]);
        const authority = await authorized(
          request, deps, request.body.workspaceId, ["OWNER", "EDITOR", "REVIEWER"], request.params.id,
        );
        const story = await deps.markReady.execute({
          storyId: uuid(request.params.id, "storyId"),
          workspaceId: request.body.workspaceId,
          expectedStoryVersion: request.body.expectedStoryVersion,
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
        });
        return reply.send({
          ...story,
          approvedAt: story.approvedAt?.toISOString() ?? null,
          createdAt: story.createdAt.toISOString(),
          updatedAt: story.updatedAt.toISOString(),
        });
      }, reply),
  );
}
