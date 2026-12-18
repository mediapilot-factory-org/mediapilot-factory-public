import { ImportEditorialDossier, editorialInvalid, editorialTarget, type CanonicalEditorialScriptContextBuilder,
  type ApprovedStoryAuthorityResolver, type EditorialDossierRepository, type StoryRepository } from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";
import type { WorkspaceBrowserScope } from "@mediapilot/application";

export interface EditorialDossierRouteDependencies {
  readonly access: ApiAccess;
  readonly repository: EditorialDossierRepository;
  readonly stories: Pick<StoryRepository, "findById">;
  readonly authorities: ApprovedStoryAuthorityResolver;
  readonly context: CanonicalEditorialScriptContextBuilder;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function registerEditorialDossierRoutes(app: FastifyInstance, deps: EditorialDossierRouteDependencies,
  cockpitAuth?:EditorialBrowserAuth<WorkspaceBrowserScope>): void {
  for (const action of ["context", "import", "import-revision", "authorize-fallback"] as const) {
    const prefixes = cockpitAuth && action !== "authorize-fallback" ? ["/api/v1", "/api/v1/cockpit"] : ["/api/v1"];
    for (const prefix of prefixes) app.post(`${prefix}/editorial-dossiers/${action}`, { bodyLimit: 256_000, logLevel: "silent" }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        const {actor,cockpitWorkspaceId} = await authenticateCockpitAction(request,deps.access,
          action === "authorize-fallback" ? undefined : cockpitAuth);
        let correlationId = deps.access.requireCorrelationId(request.headers["x-correlation-id"]);
        const body = request.body;
        if (body === null || typeof body !== "object" || Array.isArray(body)) return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "body");
        const data = body as Record<string, unknown>;
        const isImport = action === "import" || action === "import-revision";
        const initialContext = action === "context" && cockpitWorkspaceId !== undefined && data.initial === true;
        const keys = ["workspaceId", "channelProfileId", "storyId", ...(initialContext ? ["initial"] : []), ...(isImport ? ["dossier", ...(action === "import-revision" ? ["parentContentHash"] : [])] : action === "authorize-fallback" ? ["maximumMinor", "currency"] : [])];
        if (Object.keys(data).sort().join(",") !== keys.sort().join(",")) return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "body");
        for (const key of ["workspaceId", "channelProfileId", "storyId"]) if (typeof data[key] !== "string" || !uuid.test(data[key] as string)) return editorialInvalid("EDITORIAL_DOSSIER_INVALID", key);
        const workspaceId = data.workspaceId as string, channelProfileId = data.channelProfileId as string, storyId = data.storyId as string;
        assertCockpitActionWorkspace(cockpitWorkspaceId, workspaceId);
        await deps.access.requireChannelRole({ actor, workspaceId, channelProfileId, allowedRoles: ["OWNER"] });
        const story = await deps.stories.findById(workspaceId, storyId);
        if (!story || story.channelProfileId !== channelProfileId || !story.frozenStrategyVersionId || !story.frozenTemplateVersionId) return editorialInvalid("EDITORIAL_DOSSIER_TARGET_MISMATCH", "story");
        if (initialContext || (action === "import" && cockpitWorkspaceId !== undefined)) {
          const kickoff = await deps.repository.initialKickoffCorrelation?.({
            workspaceId, channelProfileId, storyId, storyVersion: story.version, factsVersion: story.factsVersion,
          });
          if (!kickoff || (action === "import" && correlationId !== kickoff)) {
            return editorialInvalid("EDITORIAL_DOSSIER_TARGET_MISMATCH", "target.correlationId");
          }
          if (action === "import" && (data.dossier === null || typeof data.dossier !== "object" ||
              !("revision" in data.dossier) || data.dossier.revision !== 1)) {
            return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "revision");
          }
          correlationId = kickoff;
        }
        const authorities = await deps.authorities.resolve({ workspaceId, storyId, strategyVersionId: story.frozenStrategyVersionId, templateVersionId: story.frozenTemplateVersionId });
        if (action === "authorize-fallback" && authorities.template.content.duration.formatClass === "DOCUMENTARY_LAUNCH") {
          return editorialInvalid("EDITORIAL_FALLBACK_NOT_AUTHORIZED", "authorization");
        }
        const context = await deps.context.execute({ workspaceId, storyId, authorities });
        const target = editorialTarget(context, correlationId);
        if (action === "context") return reply.send({ target, context, sources: await deps.repository.sources(target) });
        if (action === "authorize-fallback") {
          if (!Number.isSafeInteger(data.maximumMinor) || (data.maximumMinor as number) < 1 || typeof data.currency !== "string" || !/^[A-Z]{3}$/.test(data.currency)) return editorialInvalid("EDITORIAL_FALLBACK_BUDGET_EXCEEDED", "authorization");
          await deps.repository.authorizeFallback({ target, maximumMinor: data.maximumMinor as number, currency: data.currency, actorId: actor.userId });
          return reply.status(201).send({ authorized: true, executionStarted: false });
        }
        const status = await new ImportEditorialDossier(deps.repository).execute({ context, correlationId, formatKey: "youtube-long", maxOutputTokens: 8192, timeoutMs: 120000, dossier: data.dossier, actorId: actor.userId, ...(action === "import-revision" ? {parentContentHash: typeof data.parentContentHash === "string" ? data.parentContentHash : ""} : {}) });
        return reply.status(status === "CREATED" ? 201 : 200).send({ status, validationStatus: "PENDING_REVIEW", executionStarted: false });
      } catch (error) {
        if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
        if (error instanceof DomainError) return reply.status(422).send({ error: { code: error.code, message: error.message } });
        // Context authority errors and persistence failures are not permission to call a provider.
        return reply.status(503).send({ error: { code: "EDITORIAL_DOSSIER_AUTHORITY_UNAVAILABLE", message: "Editorial authority is unavailable." } });
      }
    });
  }
}
