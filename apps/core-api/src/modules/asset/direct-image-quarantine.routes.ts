import { DirectImageQuarantineError, QuarantineDirectImage, type AuthenticatedApiActor } from "@mediapilot/application";
import { directImageMaximumBytesV1 } from "@mediapilot/domain";
import type { FastifyInstance, FastifyReply } from "fastify";

import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

interface Dependencies { readonly access: ApiAccess; readonly quarantine: QuarantineDirectImage; }
interface Params { workspaceId: string; ingestionId: string }
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const forbiddenAuthorityHeaders = Object.freeze([
  "x-asset-sha256", "x-asset-size", "x-detected-mime-type", "x-image-width", "x-image-height",
  "x-malware-status", "x-parser-status", "x-inspection-status", "x-rights-decision", "x-asset-status",
] as const);
export const directImageConcurrentUploadLimitV1 = 2;

interface PreAuthorizedUpload {
  readonly actor: AuthenticatedApiActor;
  readonly workspaceId: string;
  readonly ingestionId: string;
  readonly correlationId: string;
  readonly acquisitionKind: "USER_UPLOAD" | "PROVIDER_QUARANTINE";
}

function responseError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
  if (error instanceof DirectImageQuarantineError) return reply.status(error.code === "DIRECT_IMAGE_REPLAY_CONFLICT" ? 409 : error.code === "DIRECT_IMAGE_TOO_LARGE" ? 413 : 422).send({ error: { code: error.code, message: error.message } });
  throw error;
}

export function registerDirectImageQuarantineRoutes(app: FastifyInstance, dependencies: Dependencies): void {
  if (!app.hasContentTypeParser("application/octet-stream")) app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
  const authorized = new WeakMap<object, PreAuthorizedUpload>();
  const releaseAdmission = new WeakMap<object, () => void>();
  let activeUploads = 0;
  const release = (request: object): void => releaseAdmission.get(request)?.();
  app.post<{ Params: Params; Body: Buffer }>("/api/v1/workspaces/:workspaceId/direct-image-quarantine/:ingestionId", {
    bodyLimit: directImageMaximumBytesV1 + 1,
    async onRequest(request, reply) {
      try {
        const { workspaceId, ingestionId } = request.params as Params;
        if (!uuidPattern.test(workspaceId) || !uuidPattern.test(ingestionId)) throw new DirectImageQuarantineError("DIRECT_IMAGE_INPUT_INVALID", "Workspace and ingestion identities must be UUIDs.");
        const actor = await dependencies.access.authenticate(request.headers.authorization);
        await dependencies.access.requireWorkspaceRole({ actor, workspaceId, allowedRoles: ["OWNER", "EDITOR"] });
        const correlationId = dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]);
        if (forbiddenAuthorityHeaders.some(header => request.headers[header] !== undefined)) throw new DirectImageQuarantineError("DIRECT_IMAGE_INPUT_INVALID", "Caller-supplied content, inspection, Rights, or approval authority is forbidden.");
        const acquisitionKind = request.headers["x-acquisition-kind"] ?? "USER_UPLOAD";
        if (acquisitionKind !== "USER_UPLOAD" && acquisitionKind !== "PROVIDER_QUARANTINE") throw new DirectImageQuarantineError("DIRECT_IMAGE_INPUT_INVALID", "X-Acquisition-Kind is invalid.");
        if (activeUploads >= directImageConcurrentUploadLimitV1) {
          return reply.status(429).send({ error: { code: "DIRECT_IMAGE_UPLOAD_CAPACITY_EXCEEDED", message: "Direct IMAGE upload capacity is temporarily exhausted." } });
        }
        activeUploads += 1;
        let released = false;
        releaseAdmission.set(request, () => {
          if (released) return;
          released = true;
          releaseAdmission.delete(request);
          if (activeUploads > 0) activeUploads -= 1;
        });
        authorized.set(request, Object.freeze({ actor, workspaceId, ingestionId, correlationId, acquisitionKind }));
      } catch (error) { return responseError(reply, error); }
    },
    async onResponse(request) {
      release(request);
    },
    async onRequestAbort(request) {
      release(request);
    },
    async onTimeout(request) {
      release(request);
    },
  },
    async (request, reply) => {
      try {
        const authority = authorized.get(request);
        if (authority === undefined) throw new Error("Direct IMAGE route reached business processing without pre-authorization.");
        if (!Buffer.isBuffer(request.body)) throw new DirectImageQuarantineError("DIRECT_IMAGE_INPUT_INVALID", "Content-Type application/octet-stream and a binary body are required.");
        const result = await dependencies.quarantine.execute({ workspaceId: authority.workspaceId, ingestionId: authority.ingestionId,
          acquisitionKind: authority.acquisitionKind, actor: { type: "USER", id: authority.actor.userId },
          correlationId: authority.correlationId, bytes: request.body });
        return reply.status(result.outcome === "RECORDED" ? 201 : 200).send(result);
      } catch (error) { return responseError(reply, error); }
    });
}
