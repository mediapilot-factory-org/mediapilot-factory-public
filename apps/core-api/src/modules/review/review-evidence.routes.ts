import { ThumbnailAuthorityError, type ProductionReviewReadScope, type ReadProductionReviewEvidenceV1, type WorkspaceBrowserScope } from "@mediapilot/application";
import type { FastifyInstance } from "fastify";
import type { ApiAccess } from "../../security/api-access.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";
import { sendThumbnailApiErrorV1, thumbnailUuidPatternV1 } from "../asset/thumbnail-provisioning.routes.js";

export function registerReviewEvidenceRoutes(app: FastifyInstance, dependencies: Readonly<{ access: ApiAccess; read: Pick<ReadProductionReviewEvidenceV1, "scope" | "metadata" | "bytes">; cockpitBrowserAuth?: EditorialBrowserAuth<WorkspaceBrowserScope> }>): void {
  const scopes = new WeakMap<object, ProductionReviewReadScope>();
  for (const bytes of [false, true]) {
    app.get<{ Params: { productionRunId: string; variantId?: "thumbnail-a" | "thumbnail-b" | "thumbnail-c" }; Querystring: { workspaceId: string } }>(bytes ? "/api/v1/productions/:productionRunId/thumbnail-candidates/:variantId" : "/api/v1/productions/:productionRunId/review-evidence", {
      async onRequest(request, reply) {
        reply.header("Cache-Control", "private, no-store").header("Vary", "Authorization, Cookie").header("X-Content-Type-Options", "nosniff").header("Content-Security-Policy", "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
        try {
          const {actor, cockpitWorkspaceId} = await authenticateCockpitAction(request, dependencies.access, dependencies.cockpitBrowserAuth, false);
          if (Object.keys(request.query).join() !== "workspaceId" || !thumbnailUuidPatternV1.test(request.query.workspaceId) || !thumbnailUuidPatternV1.test(request.params.productionRunId) || (bytes && !["thumbnail-a", "thumbnail-b", "thumbnail-c"].includes(request.params.variantId ?? ""))) throw new ThumbnailAuthorityError("THUMBNAIL_INVALID", "Exact review scope and variant are required.");
          const workspaceId = request.query.workspaceId.toLowerCase();
          const productionRunId = request.params.productionRunId.toLowerCase();
          assertCockpitActionWorkspace(cockpitWorkspaceId, workspaceId);
          const allowedRoles = cockpitWorkspaceId === undefined ? ["OWNER", "EDITOR", "REVIEWER"] as const : ["OWNER"] as const;
          await dependencies.access.requireWorkspaceRole({ actor, workspaceId, allowedRoles });
          const scope = await dependencies.read.scope({ workspaceId, productionRunId });
          await dependencies.access.requireChannelRole({ actor, workspaceId, channelProfileId: scope.channelProfileId, allowedRoles });
          scopes.set(request, scope);
        } catch (error) { return sendThumbnailApiErrorV1(reply, error); }
      },
    }, async (request, reply) => {
      try {
        const scope = scopes.get(request);
        if (!scope) throw new Error("Missing read preauthorization.");
        if (!bytes) return reply.send(await dependencies.read.metadata(scope));
        const content = await dependencies.read.bytes(scope, request.params.variantId!);
        return reply.type("image/svg+xml").header("Content-Disposition", `attachment; filename="${request.params.variantId}.svg"`).send(Buffer.from(content));
      } catch (error) { return sendThumbnailApiErrorV1(reply, error); }
    });
  }
}
