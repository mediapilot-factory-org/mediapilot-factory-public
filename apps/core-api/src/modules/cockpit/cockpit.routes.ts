import { createHash } from "node:crypto";
import type { AuthenticatedApiActor, CockpitPageFilter, CockpitRepository, WorkspaceBrowserScope } from "@mediapilot/application";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ApiAccessError, type ApiAccess } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";
import { browserRequest } from "../review/editorial-browser-auth.routes.js";
import { cockpitPage } from "./cockpit.page.js";
import { agentMandates, mandateVersion, projectAgentWork } from "./agent-mandates.js";
import { apolloReferencePath, boundedReferenceStream, cockpitByteRange, cockpitReferenceAsset, isCockpitReferenceAsset,
  type CockpitMediaStorage, type CockpitReferenceMedia } from "./cockpit-reference-media.js";
import { studioBrand, studioEditingVisual, studioTheme } from "./studio.theme.js";

const adminCockpitPath = "/admin/cockpit";

const homeStyleHash = createHash("sha256").update(studioTheme).digest("base64");
const homePage = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>MediaPilot Factory</title>
<meta name="description" content="MediaPilot Factory, studio de production audiovisuelle pour les documentaires IA et technologie.">
<style>${studioTheme}</style></head><body><div class="public-shell">
<a class="action skip" href="#contenu">Aller au contenu</a>
<header class="public-top">${studioBrand}<a class="action secondary" href="/admin">Accès administrateur</a></header>
<main id="contenu" tabindex="-1"><section class="home-hero"><div>
<p class="home-kicker">Studio de production audiovisuelle</p>
<h1>Produisez vos documentaires dans un seul studio.</h1>
<p>Préparez, montez et validez des documentaires sur les histoires, les batailles et les innovations qui façonnent l’IA et la technologie.</p>
<a class="action" href="/admin">Accès administrateur</a></div>${studioEditingVisual}</section>
<section class="home-capabilities" aria-labelledby="capacites"><h2 id="capacites">De l’idée à la vidéo</h2><div class="grid">
<article class="panel"><h3>Préparer le récit</h3><p>Retrouvez le sujet, les sources et le storyboard au même endroit.</p></article>
<article class="panel"><h3>Réaliser le documentaire</h3><p>Réunissez la narration, les archives et les animations. Suivez le montage et les coûts.</p></article>
<article class="panel"><h3>Examiner le résultat</h3><p>Visionnez le master, choisissez la miniature et contrôlez la mise en ligne.</p></article>
</div></section></main>
<footer class="public-footer"><span>MediaPilot Factory</span><nav aria-label="Informations légales"><a href="/privacy">Confidentialité</a><a href="/terms">Conditions d’utilisation</a></nav></footer>
</div></body></html>`;

interface Dependencies {
  auth?: EditorialBrowserAuth<WorkspaceBrowserScope>;
  access?: ApiAccess;
  repository?: CockpitRepository;
  masterStorage?: CockpitMediaStorage;
  referenceMedia?: CockpitReferenceMedia;
  referenceStorage?: CockpitMediaStorage;
}

class InvalidCockpitRequest extends Error {}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function uuid(id: unknown): string {
  if (typeof id !== "string" || !uuidPattern.test(id)) throw new InvalidCockpitRequest();
  return id.toLowerCase();
}

function fields(data: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof data !== "object" || data === null || Array.isArray(data) ||
      Object.keys(data).some((key) => !allowed.includes(key))) throw new InvalidCockpitRequest();
  return data as Record<string, unknown>;
}

function pagination(query: unknown, searchVideos: boolean): CockpitPageFilter {
  const values = fields(query, searchVideos ? ["limit","offset","status","q","channelId"] : ["limit","offset","status"]);
  const integer = (name: "limit" | "offset", fallback: number, lower: number, upper: number): number => {
    const raw = values[name];
    if (raw === undefined) return fallback;
    if (typeof raw !== "string" || !/^[0-9]{1,6}$/u.test(raw)) throw new InvalidCockpitRequest();
    const number = Number(raw);
    if (number < lower || number > upper) throw new InvalidCockpitRequest();
    return number;
  };
  const status = values.status;
  if (status !== undefined && (typeof status !== "string" || !/^[A-Z_]{1,32}$/u.test(status))) throw new InvalidCockpitRequest();
  const q = values.q;
  if (q !== undefined && (typeof q !== "string" || q.length > 100 || q.trim().length === 0 || /[\u0000-\u001f]/u.test(q))) throw new InvalidCockpitRequest();
  return {
    limit: integer("limit", 25, 1, 50),
    offset: integer("offset", 0, 0, 100000),
    ...(status !== undefined ? { status } : {}),
    ...(q !== undefined ? { q: q.trim() } : {}),
    ...(values.channelId !== undefined ? { channelId: uuid(values.channelId) } : {}),
  };
}

function headers(reply: FastifyReply): FastifyReply {
  return reply.header("cache-control", "no-store")
    .header("referrer-policy", "no-referrer")
    .header("x-content-type-options", "nosniff");
}

async function mediaStream(request: FastifyRequest, reply: FastifyReply, storage: CockpitMediaStorage,
  expected: Parameters<CockpitMediaStorage["downloadVerified"]>[0]) {
  const header = request.headers.range;
  const range = header ? cockpitByteRange(header,expected.sizeBytes) : undefined;
  if (range === null) return reply.code(416).header("content-range","bytes */"+expected.sizeBytes)
    .send({error:{code:"COCKPIT_RANGE_UNAVAILABLE"}});
  const stream = await storage.downloadVerified(expected,range);
  reply.header("accept-ranges","bytes");
  if (range) {
    const length = range.end-range.start+1;
    reply.code(206).type(expected.mimeType).header("content-length",length)
      .header("content-range",`bytes ${range.start}-${range.end}/${expected.sizeBytes}`);
    return boundedReferenceStream(stream,length);
  }
  reply.type(expected.mimeType).header("content-length",expected.sizeBytes);
  return boundedReferenceStream(stream,expected.sizeBytes);
}

export function registerCockpitRoutes(app: FastifyInstance, deps: Dependencies): void {
  const adminCockpitUrl = deps.auth ? new URL(adminCockpitPath, deps.auth.adminBrowserOrigin ?? deps.auth.browserOrigin) : undefined;
  const adminDestination = (request: FastifyRequest): string =>
    adminCockpitUrl && request.host !== adminCockpitUrl.host ? adminCockpitUrl.href : adminCockpitPath;
  function sendCockpit(reply: FastifyReply, youtubeOrigin?: string) {
    const page = cockpitPage(deps.auth !== undefined, youtubeOrigin);
    return headers(reply).header("content-security-policy", page.csp).type("text/html; charset=utf-8").send(page.html);
  }

  app.get("/", async (_request, reply) => headers(reply)
    .header("content-security-policy", `default-src 'none'; style-src 'sha256-${homeStyleHash}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`)
    .type("text/html; charset=utf-8").send(homePage));
  app.get("/admin", { logLevel: "silent" }, async (request, reply) =>
    headers(reply).redirect(adminDestination(request), 303));
  app.get(adminCockpitPath, { logLevel: "silent" }, async (request, reply) =>
    adminDestination(request) === adminCockpitPath
      ? sendCockpit(reply, deps.auth?.adminBrowserOrigin ? deps.auth.browserOrigin : undefined)
      : headers(reply).redirect(adminDestination(request), 303));
  app.get("/cockpit", { logLevel: "silent" }, async (_request, reply) => sendCockpit(reply));

  async function handle(request: FastifyRequest, reply: FastifyReply, write: boolean, work: (
    repository: CockpitRepository, workspaceId: string, actor: AuthenticatedApiActor, access: ApiAccess,
  ) => Promise<unknown>) {
    headers(reply);
    if (!deps.auth || !deps.access || !deps.repository) return reply.status(503).send({error:{code:"COCKPIT_UNAVAILABLE"}});
    try {
      const { workspaceId } = deps.auth.scope;
      const actor = await deps.auth.authenticate({ ...browserRequest(request), scope: { workspaceId }, write });
      await deps.access.requireWorkspaceRole({ actor, workspaceId, allowedRoles: ["OWNER"] });
      const result = await work(deps.repository, workspaceId, actor, deps.access);
      if (result === null) return reply.status(write ? 409 : 404).send({
        error:{code:write ? "COCKPIT_CHANNEL_STATE_CONFLICT" : "COCKPIT_RESOURCE_NOT_FOUND"},
      });
      return reply.send(result);
    } catch (error) {
      if (error instanceof ApiAccessError) return sendApiAccessError(reply,error);
      if (error instanceof InvalidCockpitRequest) return reply.status(422).send({error:{code:"COCKPIT_INVALID_REQUEST"}});
      return reply.status(503).send({error:{code:"COCKPIT_UNAVAILABLE"}});
    }
  }

  app.get("/api/v1/cockpit/overview", {logLevel:"silent"}, async (request, reply) =>
    handle(request, reply, false, (repository, workspaceId) => {
      fields(request.query, []);
      return repository.overview(workspaceId);
    }));

  app.get("/api/v1/cockpit/agents", {logLevel:"silent"}, async (request, reply) =>
    handle(request, reply, false, async (repository, workspaceId) => {
      fields(request.query, ["limit","offset","channelId"]);
      const filter = pagination(request.query, true);
      if (!repository.agentWork) throw new Error("Agent evidence unavailable");
      const [items, profiles] = await Promise.all([
        repository.agentWork(workspaceId, {...filter,limit:filter.limit+1}),
        repository.channels(workspaceId,{limit:101,offset:0}),
      ]);
      const now = new Date();
      return {
        mandateVersion, mandates:agentMandates, readAt:now.toISOString(),
        evidenceType:"ENGINE_ONLY", specialistExecution:"UNATTESTED",
        items:items.slice(0,filter.limit).map(row=>projectAgentWork(row,now)),
        nextOffset:items.length>filter.limit?filter.offset+filter.limit:null,
        channels:profiles.slice(0,100).map(row=>({id:row.id,name:row.name})),
        channelsTruncated:profiles.length>100,
      };
    }));

  for (const list of ["videos","productions","channels"] as const) {
    app.get("/api/v1/cockpit/" + list, {logLevel:"silent"}, async (request, reply) =>
      handle(request, reply, false, async (repository, workspaceId) => {
        const filter = pagination(request.query, list === "videos");
        const items = await repository[list](workspaceId, {...filter, limit: filter.limit + 1});
        return {items: items.slice(0,filter.limit), nextOffset: items.length > filter.limit ? filter.offset + filter.limit : null};
      }));
  }

  app.get<{Params:{id:string}}>("/api/v1/cockpit/videos/:id", {logLevel:"silent"}, async (request, reply) =>
    handle(request, reply, false, (repository, workspaceId) => repository.video(workspaceId, uuid(request.params.id))));
  app.get<{Params:{id:string}}>("/api/v1/cockpit/videos/:id/editorial-inputs", {logLevel:"silent"}, async (request, reply) =>
    handle(request, reply, false, async (repository, workspaceId, actor, access) => {
      if (request.headers["sec-fetch-site"]!=="same-origin") throw new ApiAccessError("API_AUTHORIZATION_DENIED","The dossier is available from the cockpit.");
      const {dossier}=fields(request.query,["dossier"]);
      if (typeof dossier!=="string" || !/^[0-9a-f]{64}$/u.test(dossier)) throw new InvalidCockpitRequest();
      const entry=await repository.editorialInputs?.(workspaceId,uuid(request.params.id),dossier);
      if (!entry) return null;
      await access.requireChannelRole({actor,workspaceId,channelProfileId:entry.dossier.target.channelProfileId,allowedRoles:["OWNER"]});
      return entry;
    }));
  app.get<{Params:{id:string}}>("/api/v1/cockpit/productions/:id", {logLevel:"silent"}, async (request, reply) =>
    handle(request, reply, false, (repository, workspaceId) => repository.production(workspaceId, uuid(request.params.id))));
  app.get<{Params:{id:string}}>("/api/v1/cockpit/productions/:id/master", {logLevel:"silent", exposeHeadRoute:false}, async (request, reply) =>
    handle(request, reply, false, async (repository, workspaceId, actor, access) => {
      fields(request.query, []);
      if (!deps.masterStorage || !repository.productionMaster) return null;
      const master = await repository.productionMaster(workspaceId, uuid(request.params.id));
      if (!master || !Number.isSafeInteger(master.sizeBytes) || master.sizeBytes < 1 ||
          !master.objectKey.startsWith("workspaces/" + workspaceId + "/") || !/^[a-f0-9]{64}$/u.test(master.sha256)) return null;
      await access.requireChannelRole({actor,workspaceId,channelProfileId:master.channelProfileId,allowedRoles:["OWNER"]});
      return mediaStream(request,reply,deps.masterStorage,{ objectKey:master.objectKey, mimeType:"video/mp4", sizeBytes:master.sizeBytes,
        sha256:master.sha256, generationKey:master.generationKey, artifactId:"final-media-video-v1" });
    }));
  app.get<{Params:{id:string}}>("/api/v1/cockpit/productions/:id/audio-master", {logLevel:"silent",exposeHeadRoute:false}, async (request, reply) =>
    handle(request, reply, false, async (repository, workspaceId, actor, access) => {
      if (request.headers["sec-fetch-site"] !== "same-origin") {
        throw new ApiAccessError("API_AUTHORIZATION_DENIED", "The narration is available from the cockpit.");
      }
      reply.header("cache-control","private, no-store").header("cross-origin-resource-policy","same-origin");
      fields(request.query, []);
      const runId = uuid(request.params.id);
      if (!deps.masterStorage || !repository.productionAudioMaster) return null;
      const audio = await repository.productionAudioMaster(workspaceId, runId);
      if (!audio || !uuidPattern.test(audio.artifactId) || !Number.isSafeInteger(audio.sizeBytes) || audio.sizeBytes < 1 ||
          audio.objectKey !== `workspaces/${workspaceId}/productions/${runId}/audio-masters/${audio.artifactId}.wav` ||
          !/^[a-f0-9]{64}$/u.test(audio.sha256)) return null;
      await access.requireChannelRole({actor,workspaceId,channelProfileId:audio.channelProfileId,allowedRoles:["OWNER"]});
      return mediaStream(request,reply,deps.masterStorage,{objectKey:audio.objectKey,mimeType:"audio/wav",sizeBytes:audio.sizeBytes,
        sha256:audio.sha256,generationKey:audio.generationKey,artifactId:audio.artifactId});
    }));
  for (const suffix of ["", "/:asset"]) {
    app.get<{Params:{asset?:string}}>(apolloReferencePath + suffix,
      {logLevel:"silent",exposeHeadRoute:false}, async (request, reply) =>
      handle(request, reply, false, async (_repository, workspaceId) => {
        if (request.headers["sec-fetch-site"] !== "same-origin") {
          throw new ApiAccessError("API_AUTHORIZATION_DENIED", "The preview is available from the cockpit.");
        }
        reply.header("cache-control","private, no-store").header("cross-origin-resource-policy","same-origin");
        fields(request.query, []);
        const media = deps.referenceMedia, storage = deps.referenceStorage;
        if (!media || !storage || media.workspaceId !== workspaceId) return null;
        const id = request.params.asset;
        if (id === undefined) return {provenance:"LOCAL_PREVIEW_IMPORTED", assets:Object.keys(media.assets),
          ...(media.launch ? {launch:media.launch} : {})};
        if (!isCockpitReferenceAsset(id)) return null;
        const expected = cockpitReferenceAsset(media,id);
        if (!expected) return null;
        return mediaStream(request,reply,storage,expected);
      }));
  }
  app.post<{Params:{id:string}}>("/api/v1/cockpit/channels/:id/pause", {logLevel:"silent",bodyLimit:1024}, async (request, reply) =>
    handle(request, reply, true, (repository, workspaceId, actor, access) => {
      const body = fields(request.body, ["paused","expectedVersion"]);
      const {paused,expectedVersion}=body;
      if (typeof paused !== "boolean" || typeof expectedVersion !== "number" ||
          !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion >= 2147483647) {
        throw new InvalidCockpitRequest();
      }
      return repository.setPaused({
        workspaceId, actorId:actor.userId, channelId:uuid(request.params.id), paused, expectedVersion,
        correlationId:access.requireCorrelationId(request.headers["x-correlation-id"]),
      });
    }));
}
