import { StepExecutionError, type YoutubeMetadataApprovalRepository } from "@mediapilot/application";
import type { FastifyInstance } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const publicErrors = {
  YOUTUBE_METADATA_APPROVAL_INVALID: { status: 422, message: "YouTube metadata approval is invalid." },
  YOUTUBE_METADATA_APPROVAL_FORBIDDEN: { status: 403, message: "YouTube metadata approval is not authorized." },
  YOUTUBE_METADATA_APPROVAL_AUTHORITY_INVALID: { status: 409, message: "Exact approved production and script authority is unavailable." },
  YOUTUBE_METADATA_APPROVAL_CONFLICT: { status: 409, message: "YouTube metadata conflicts with an existing immutable approval." },
  YOUTUBE_METADATA_APPROVAL_UNAVAILABLE: { status: 503, message: "YouTube metadata approval is unavailable." },
} as const;

function invalid(): never {
  throw new StepExecutionError({ code: "YOUTUBE_METADATA_APPROVAL_INVALID", classification: "PERMANENT", message: publicErrors.YOUTUBE_METADATA_APPROVAL_INVALID.message });
}

function parse(value: unknown) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  const body = value as Record<string, unknown>;
  if (Object.keys(body).sort().join(",") !== "metadata,productionRunId,scriptVersionId,workspaceId") return invalid();
  const { workspaceId, productionRunId, scriptVersionId, metadata } = body;
  if (typeof workspaceId !== "string" || !uuid.test(workspaceId) || typeof productionRunId !== "string" || !uuid.test(productionRunId) || typeof scriptVersionId !== "string" || !uuid.test(scriptVersionId) || metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return invalid();
  return { workspaceId: workspaceId.toLowerCase(), productionRunId: productionRunId.toLowerCase(), scriptVersionId: scriptVersionId.toLowerCase(), metadata };
}

export function registerYoutubeMetadataApprovalRoutes(app: FastifyInstance, dependencies: Readonly<{ access: ApiAccess; repository: YoutubeMetadataApprovalRepository }>): void {
  app.post("/api/v1/youtube/metadata-approvals", {
    logLevel: "silent",
    bodyLimit: 65_536,
    errorHandler(_error, _request, reply) {
      return reply.header("cache-control", "no-store").status(422).send({ error: { code: "YOUTUBE_METADATA_APPROVAL_INVALID", message: publicErrors.YOUTUBE_METADATA_APPROVAL_INVALID.message } });
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const actor = await dependencies.access.authenticate(request.headers.authorization);
      const body = parse(request.body);
      // Production/channel/script bindings and editorial membership are checked
      // together by the repository transaction; a supplied actor is never trusted.
      const approval = await dependencies.repository.approve({ ...body, actorId: actor.userId, occurredAt: new Date() });
      return reply.status(201).send({ approvalId: approval.id, contentHash: approval.contentHash });
    } catch (error) {
      if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
      const code = error instanceof StepExecutionError && Object.prototype.hasOwnProperty.call(publicErrors, error.code)
        ? error.code as keyof typeof publicErrors : "YOUTUBE_METADATA_APPROVAL_UNAVAILABLE";
      return reply.status(publicErrors[code].status).send({ error: { code, message: publicErrors[code].message } });
    }
  });
}
