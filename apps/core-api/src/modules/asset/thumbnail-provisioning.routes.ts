import { ThumbnailAuthorityError, type AuthenticatedApiActor, type ProvisionThumbnailAuthorityV1 } from "@mediapilot/application";
import type { ProvisionThumbnailRequestV1, ProvisionThumbnailResponseV1 } from "@mediapilot/contracts";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance, FastifyReply } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

export const thumbnailUuidPatternV1 = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
function invalid(): never { throw new ThumbnailAuthorityError("THUMBNAIL_INVALID", "Thumbnail request must match the exact versioned contract."); }
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join("|") !== [...keys].sort().join("|")) return invalid();
  return value as Record<string, unknown>;
}
function body(value: unknown): ProvisionThumbnailRequestV1 {
  const root = exact(value, ["schemaVersion", "parentDirectImageProvision", "presentation", "authorization"]);
  const parent = exact(root.parentDirectImageProvision, ["ingestionId", "provisioningId"]);
  const profile = exact(root.presentation, ["profileId", "profileVersion", "foreground", "background"]);
  const authorization = exact(root.authorization, ["usePurpose", "accepted", "justification"]);
  if (root.schemaVersion !== "thumbnail-provisioning-request.v1" || Object.values(parent).some((v) => typeof v !== "string" || !thumbnailUuidPatternV1.test(v)) || Object.values(profile).some((v) => typeof v !== "string" || v.trim() !== v || !v.length || v.length > 256) || authorization.usePurpose !== "THUMBNAIL_COMPOSITION" || authorization.accepted !== true || typeof authorization.justification !== "string" || !authorization.justification.length || authorization.justification.trim() !== authorization.justification || authorization.justification.length > 2000) return invalid();
  return root as unknown as ProvisionThumbnailRequestV1;
}
export function sendThumbnailApiErrorV1(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
  const code = error instanceof ThumbnailAuthorityError ? error.code : error instanceof DomainError ? "THUMBNAIL_INVALID" : "THUMBNAIL_RECONCILIATION_REQUIRED";
  const status = code === "THUMBNAIL_AUTHORITY_ABSENT" ? 404 : code === "THUMBNAIL_INTEGRITY_CONFLICT" ? 409 : code === "THUMBNAIL_INVALID" ? 422 : 503;
  return reply.status(status).send({ error: { code, message: status === 503 ? "Thumbnail authority requires reconciliation." : "Thumbnail authority is absent, invalid, or conflicting." } });
}
interface Params { workspaceId: string; channelProfileId: string; assetVersionId: string; provisioningId: string; }
export function registerThumbnailProvisioningRoutes(app: FastifyInstance, dependencies: Readonly<{ access: ApiAccess; provision: Pick<ProvisionThumbnailAuthorityV1, "execute"> }>): void {
  const authorized = new WeakMap<object, { actor: AuthenticatedApiActor; params: Params; correlationId: string }>();
  const admissions = new WeakMap<object, { started: boolean; release: () => void }>();
  let active = 0;
  const releaseIdle = (request: object) => { const entry = admissions.get(request); if (entry && !entry.started) entry.release(); };
  app.put<{ Params: Params; Body: ProvisionThumbnailRequestV1 }>("/api/v1/workspaces/:workspaceId/channels/:channelProfileId/assets/:assetVersionId/thumbnail-provisions/:provisioningId", {
    bodyLimit: 65536,
    async onRequest(request, reply) {
      try {
        if ([request.params.workspaceId, request.params.channelProfileId, request.params.provisioningId].some((v) => !thumbnailUuidPatternV1.test(v)) || !/^direct-image-v1-[0-9a-f]{32}$/u.test(request.params.assetVersionId)) return invalid();
        const params = Object.fromEntries(Object.entries(request.params).map(([k, v]) => [k, v.toLowerCase()])) as unknown as Params;
        const actor = await dependencies.access.authenticate(request.headers.authorization);
        await dependencies.access.requireWorkspaceRole({ actor, workspaceId: params.workspaceId, allowedRoles: ["OWNER"] });
        await dependencies.access.requireChannelRole({ actor, workspaceId: params.workspaceId, channelProfileId: params.channelProfileId, allowedRoles: ["OWNER"] });
        const correlationId = dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]);
        if (Object.keys(request.headers).some((name) => /^x-(asset|rights|human|actor|legal|s3|parser|malware|inspection|image|detected)-/u.test(name))) return invalid();
        if (active >= 2) return reply.status(429).send({ error: { code: "THUMBNAIL_CAPACITY_EXCEEDED", message: "Thumbnail provisioning capacity is exhausted." } });
        active += 1;
        let released = false;
        admissions.set(request, { started: false, release() { if (!released) { released = true; active -= 1; admissions.delete(request); } } });
        authorized.set(request, { actor, params, correlationId });
      } catch (error) { return sendThumbnailApiErrorV1(reply, error); }
    },
    async onResponse(request) { releaseIdle(request); },
    async onRequestAbort(request) { releaseIdle(request); },
    async onTimeout(request) { releaseIdle(request); },
  }, async (request, reply) => {
    const admission = admissions.get(request);
    if (admission) admission.started = true;
    try {
      const authority = authorized.get(request);
      if (!authority || !admission) throw new Error("Missing preauthorization.");
      const requestBody = body(request.body);
      const result: ProvisionThumbnailResponseV1 = await dependencies.provision.execute({ ...requestBody, ...authority.params, parentDirectImageProvision: { ingestionId: requestBody.parentDirectImageProvision.ingestionId.toLowerCase(), provisioningId: requestBody.parentDirectImageProvision.provisioningId.toLowerCase() }, actorId: authority.actor.userId, correlationId: authority.correlationId });
      return reply.status(result.outcome === "RECORDED" ? 201 : 200).send(result);
    } catch (error) { return sendThumbnailApiErrorV1(reply, error); }
    finally { admission?.release(); }
  });
}
