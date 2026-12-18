import {
  DirectImageProvisioningError,
  type AdmitDirectImagePublicationV1,
  ProvisionDirectImageRightsCatalogV1,
  type AuthenticatedApiActor,
} from "@mediapilot/application";
import type {
  AdmitDirectImagePublicationRequestV1,
  ProvisionDirectImageRightsRequestV1,
  ProvisionDirectImageRightsResponseV1,
} from "@mediapilot/contracts";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance, FastifyReply } from "fastify";

import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

interface Dependencies {
  readonly access: ApiAccess;
  readonly provision: Pick<ProvisionDirectImageRightsCatalogV1, "execute">;
}

interface Params {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly ingestionId: string;
  readonly provisioningId: string;
}

interface AuthorizedProvisioning {
  readonly actor: AuthenticatedApiActor;
  readonly params: Params;
  readonly correlationId: string;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const maximumProvisioningBodyBytesV1 = 65_536;
export const directImageConcurrentProvisioningLimitV1 = 2;
const forbiddenAuthorityHeaders = Object.freeze([
  "x-asset-id", "x-asset-version-id", "x-asset-sha256", "x-asset-size",
  "x-detected-mime-type", "x-image-width", "x-image-height", "x-malware-status",
  "x-parser-status", "x-inspection-status", "x-rights-decision", "x-asset-status",
  "x-rights-policy-id", "x-rights-evidence-sha256",
] as const);

function exactObject(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (
    value === null || typeof value !== "object" || Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).sort().join("|") !== [...keys].sort().join("|")
  ) throw new DirectImageProvisioningError("DIRECT_IMAGE_PROVISIONING_INVALID", `${field} properties are invalid.`);
  return value as Record<string, unknown>;
}

function validateBody(value: unknown): ProvisionDirectImageRightsRequestV1 {
  const hasVideo = value !== null && typeof value === "object" && Object.hasOwn(value, "authorizedVideoInterval");
  const body = exactObject(value, ["title", "tags", "entities", "author", "rightsDeclaration", "useContext",
    ...(hasVideo ? ["authorizedVideoInterval"] : [])], "Provisioning body");
  if (hasVideo) exactObject(body.authorizedVideoInterval, ["startMs", "endMs"], "authorizedVideoInterval");
  exactObject(body.rightsDeclaration, [
    "basis", "rightsHolder", "authorizationReference", "accepted", "perpetual", "validUntil", "restrictions",
  ], "rightsDeclaration");
  exactObject(body.useContext, ["platform", "territory", "transformations", "attributionApplied"], "useContext");
  return body as unknown as ProvisionDirectImageRightsRequestV1;
}

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
  if (error instanceof DomainError) {
    return reply.status(422).send({
      error: { code: error.code, message: "Direct IMAGE provisioning authority or declaration is invalid." },
    });
  }
  if (error instanceof DirectImageProvisioningError) {
    const status = error.code === "DIRECT_IMAGE_PROVISIONING_AUTHORITY_ABSENT"
      ? 404
      : error.code === "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT"
        ? 409
        : error.code === "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED"
          ? 503
          : 422;
    return reply.status(status).send({ error: { code: error.code, message: error.message } });
  }
  return reply.status(503).send({
    error: {
      code: "DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED",
      message: "Direct IMAGE provisioning could not complete with certainty.",
    },
  });
}

export function registerDirectImageProvisioningRoutes(
  app: FastifyInstance,
  dependencies: Dependencies,
): void {
  const authorized = new WeakMap<object, AuthorizedProvisioning>();
  const releaseAdmission = new WeakMap<object, () => void>();
  let active = 0;
  const release = (request: object): void => releaseAdmission.get(request)?.();
  app.put<{ Params: Params; Body: ProvisionDirectImageRightsRequestV1 }>(
    "/api/v1/workspaces/:workspaceId/channels/:channelProfileId/direct-image-quarantine/:ingestionId/provisions/:provisioningId",
    {
      bodyLimit: maximumProvisioningBodyBytesV1,
      async onRequest(request, reply) {
        try {
          const params = request.params as Params;
          if (Object.values(params).some((value) => !uuidPattern.test(value))) {
            throw new DirectImageProvisioningError("DIRECT_IMAGE_PROVISIONING_INVALID", "Provisioning path identities must be UUIDs.");
          }
          const actor = await dependencies.access.authenticate(request.headers.authorization);
          await dependencies.access.requireWorkspaceRole({ actor, workspaceId: params.workspaceId, allowedRoles: ["OWNER"] });
          await dependencies.access.requireChannelRole({
            actor, workspaceId: params.workspaceId, channelProfileId: params.channelProfileId, allowedRoles: ["OWNER"],
          });
          const correlationId = dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]);
          if (forbiddenAuthorityHeaders.some((header) => request.headers[header] !== undefined)) {
            throw new DirectImageProvisioningError("DIRECT_IMAGE_PROVISIONING_INVALID", "Caller-supplied physical, inspection, policy, or approval authority is forbidden.");
          }
          if (active >= directImageConcurrentProvisioningLimitV1) {
            return reply.status(429).send({
              error: { code: "DIRECT_IMAGE_PROVISIONING_CAPACITY_EXCEEDED", message: "Direct IMAGE provisioning capacity is temporarily exhausted." },
            });
          }
          active += 1;
          let released = false;
          releaseAdmission.set(request, () => {
            if (released) return;
            released = true;
            releaseAdmission.delete(request);
            active -= 1;
          });
          authorized.set(request, Object.freeze({ actor, params: Object.freeze({ ...params }), correlationId }));
        } catch (error) { return sendError(reply, error); }
      },
      async onResponse(request) { release(request); },
      async onRequestAbort(request) { release(request); },
      async onTimeout(request) { release(request); },
    },
    async (request, reply) => {
      try {
        const authority = authorized.get(request);
        if (authority === undefined) throw new Error("Provisioning reached business work without pre-authorization.");
        const body = validateBody(request.body);
        const result: ProvisionDirectImageRightsResponseV1 = await dependencies.provision.execute({
          ...authority.params,
          actorId: authority.actor.userId,
          correlationId: authority.correlationId,
          title: body.title,
          tags: body.tags,
          entities: body.entities,
          author: body.author,
          rightsDeclaration: body.rightsDeclaration,
          useContext: body.useContext,
          ...(body.authorizedVideoInterval === undefined ? {} : { authorizedVideoInterval: body.authorizedVideoInterval }),
        });
        return reply.status(result.outcome === "RECORDED" ? 201 : 200).send(result);
      } catch (error) { return sendError(reply, error); }
    },
  );
}

/** A separate command: never upgrades SEARCH/freeze or admits an upload. */
export function registerDirectImagePublicationRoutes(
  app: FastifyInstance,
  dependencies: { readonly access: ApiAccess; readonly admit: Pick<AdmitDirectImagePublicationV1, "execute"> },
): void {
  type PublicationParams = Params & { readonly admissionId: string };
  const authorized = new WeakMap<object, { actor: AuthenticatedApiActor; params: PublicationParams; correlationId: string }>();
  const releases = new WeakMap<object, () => void>();
  let active = 0;
  const release = (request: object): void => releases.get(request)?.();
  app.put<{ Params: PublicationParams; Body: AdmitDirectImagePublicationRequestV1 }>(
    "/api/v1/workspaces/:workspaceId/channels/:channelProfileId/direct-image-quarantine/:ingestionId/provisions/:provisioningId/publication-admissions/:admissionId",
    {
      bodyLimit: maximumProvisioningBodyBytesV1,
      async onRequest(request, reply) {
        try {
          const params = request.params;
          if (Object.values(params).some(value => !uuidPattern.test(value))) throw new DirectImageProvisioningError("DIRECT_IMAGE_PROVISIONING_INVALID", "Publication identities must be UUIDs.");
          const actor = await dependencies.access.authenticate(request.headers.authorization);
          await dependencies.access.requireWorkspaceRole({ actor, workspaceId: params.workspaceId, allowedRoles: ["OWNER"] });
          await dependencies.access.requireChannelRole({ actor, workspaceId: params.workspaceId, channelProfileId: params.channelProfileId, allowedRoles: ["OWNER"] });
          const correlationId = dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]);
          if (forbiddenAuthorityHeaders.some(header => request.headers[header] !== undefined)) throw new DirectImageProvisioningError("DIRECT_IMAGE_PROVISIONING_INVALID", "Caller-supplied policy or approval authority is forbidden.");
          if (active >= directImageConcurrentProvisioningLimitV1) return reply.status(429).send({ error: { code: "DIRECT_IMAGE_PROVISIONING_CAPACITY_EXCEEDED", message: "Publication admission capacity is exhausted." } });
          active += 1;
          let released = false;
          releases.set(request, () => { if (released) return; released = true; active -= 1; releases.delete(request); });
          authorized.set(request, { actor, params: { ...params }, correlationId });
        } catch (error) { return sendError(reply, error); }
      },
      async onResponse(request) { release(request); },
      async onRequestAbort(request) { release(request); },
      async onTimeout(request) { release(request); },
    },
    async (request, reply) => {
      try {
        const authority = authorized.get(request);
        if (!authority) throw new Error("PUBLICATION reached business work without OWNER authorization.");
        const body = exactObject(request.body, ["assetVersionId", "assetSha256", "parentEvidenceSha256", "rightsDeclaration", "useContext"], "PUBLICATION body");
        exactObject(body.rightsDeclaration, ["basis", "rightsHolder", "authorizationReference", "accepted", "perpetual", "validUntil", "restrictions"], "PUBLICATION declaration");
        exactObject(body.useContext, ["platform", "territory", "transformations", "attributionApplied"], "PUBLICATION context");
        const result = await dependencies.admit.execute({
          ...(body as unknown as AdmitDirectImagePublicationRequestV1),
          ...authority.params, actorId: authority.actor.userId, correlationId: authority.correlationId,
        });
        return reply.status(result.outcome === "RECORDED" ? 201 : 200).send(result);
      } catch (error) { return sendError(reply, error); }
    },
  );
}
