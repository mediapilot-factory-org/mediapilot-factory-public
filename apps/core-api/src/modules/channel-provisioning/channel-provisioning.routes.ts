import {
  createAiTechChannelDraftInput,
  createChannelProvisioningPack,
  parseChannelDraftInput,
  type ChannelAuthorityPublisher,
  type ChannelDraftIdentity,
  type ChannelProvisioningAuthority,
  type ChannelProvisioningRepository,
  type ChannelPrivateTestRepository,
  type ChannelProvisioningScope,
  type ChannelProductionTemplateInput,
} from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

export interface ChannelProvisioningRoutesDependencies {
  readonly repository: ChannelProvisioningRepository;
  readonly authorityPublisher?: ChannelAuthorityPublisher;
  readonly privateTest?: Pick<ChannelPrivateTestRepository, "inspect" | "admit" | "activate">;
  readonly privateTestEnabled?: boolean;
  readonly requirePrivateTestConsent?: (scope: ChannelProvisioningScope) => Promise<void>;
  /** Enforces the cockpit OWNER session and validates CSRF for writes. */
  readonly authenticate: (request: FastifyRequest, write: boolean) => Promise<ChannelProvisioningAuthority>;
}

const basePath = "/api/v1/cockpit/channels/drafts";
const writeOptions = { bodyLimit: 65_536 };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

interface ChannelParams {
  channelProfileId: string;
}

function invalid(field: string): never {
  throw new DomainError("CHANNEL_PROVISIONING_INVALID", "Les paramètres du brouillon de chaîne sont invalides.", { field });
}

function bodyRecord(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return invalid("body");
  return body as Record<string, unknown>;
}

function exactKeys(body: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(body).length !== keys.length || keys.some((key) => !Object.hasOwn(body, key))) {
    invalid("body");
  }
}

function profileId(value: unknown): string {
  if (typeof value !== "string" || !uuidPattern.test(value)) return invalid("channelProfileId");
  return value.toLowerCase();
}

function identity(body: Record<string, unknown>): ChannelDraftIdentity {
  if (typeof body.name !== "string") return invalid("name");
  if (typeof body.slug !== "string") return invalid("slug");
  return { name: body.name, slug: body.slug };
}

function expectedVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return invalid("expectedVersion");
  return value;
}

function productionTemplate(input: unknown): ChannelProductionTemplateInput {
  const template = bodyRecord(input);
  exactKeys(template, ["templateVersion", "targetDurationMs", "maximumConcurrentAssets", "zones"]);
  if (typeof template.templateVersion !== "string" || typeof template.targetDurationMs !== "number"
    || typeof template.maximumConcurrentAssets !== "number" || !Array.isArray(template.zones)) {
    return invalid("template");
  }
  return {
    templateVersion: template.templateVersion, targetDurationMs: template.targetDurationMs,
    maximumConcurrentAssets: template.maximumConcurrentAssets, zones: template.zones,
  };
}

function missingDraft(): never {
  throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "Le brouillon de chaîne est introuvable.");
}

export function registerChannelProvisioningRoutes(
  app: FastifyInstance,
  deps: ChannelProvisioningRoutesDependencies,
): void {
  async function run(
    request: FastifyRequest,
    reply: FastifyReply,
    write: boolean,
    handle: (authority: ChannelProvisioningAuthority) => Promise<FastifyReply>,
  ): Promise<FastifyReply> {
    reply.header("cache-control", "no-store").header("x-content-type-options", "nosniff");
    try {
      return await handle(await deps.authenticate(request, write));
    } catch (error) {
      if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
      if (error instanceof Error && error.message.startsWith("GOOGLE_LEGAL_")) {
        return reply.status(403).send({ error: { code: error.message, message: "Reconnectez YouTube avec la notice en vigueur." } });
      }
      if (error instanceof DomainError) {
        if (error.code === "STRATEGY_VERSION_INVALID" || error.code === "TEMPLATE_VERSION_INVALID"
          || error.code === "TEMPLATE_VERSION_AUTHORITY_INVALID") {
          return reply.status(422).send({
            error: { code: "CHANNEL_PROVISIONING_INVALID", message: "Vérifiez la stratégie ou le modèle documentaire." },
          });
        }
        const status = error.code === "CHANNEL_PROVISIONING_INVALID" ? 422
          : error.code === "CHANNEL_PROVISIONING_NOT_FOUND" ? 404
          : error.code === "CHANNEL_PROVISIONING_CONFLICT" ? 409
          : null;
        if (status !== null) return reply.status(status).send({ error: { code: error.code, message: error.message,
          ...(typeof error.details?.field === "string" ? { field: error.details.field } : {}) } });
      }
      throw error;
    }
  }

  app.get(basePath, (request, reply) => run(request, reply, false, async (authority) =>
    reply.send({ drafts: await deps.repository.list(authority) })));

  app.post(basePath, writeOptions, (request, reply) => run(request, reply, true, async (authority) => {
    const body = bodyRecord(request.body);
    const channelProfileId = profileId(body.channelProfileId);
    if (Object.hasOwn(body, "preset")) {
      exactKeys(body, ["channelProfileId", "preset", "name", "slug"]);
      if (body.preset !== "ia-tech") return invalid("preset");
      return reply.status(201).send(
        await deps.repository.create({ ...authority, channelProfileId }, createAiTechChannelDraftInput(identity(body))),
      );
    }
    exactKeys(body, ["channelProfileId", "draft"]);
    return reply.status(201).send(
      await deps.repository.create({ ...authority, channelProfileId }, parseChannelDraftInput(body.draft)),
    );
  }));

  app.get<{ Params: ChannelParams }>(basePath + "/:channelProfileId", (request, reply) =>
    run(request, reply, false, async (authority) => {
      const draft = await deps.repository.get({ ...authority, channelProfileId: profileId(request.params.channelProfileId) });
      return draft === null ? missingDraft() : reply.send(draft);
    }));

  app.put<{ Params: ChannelParams }>(basePath + "/:channelProfileId", writeOptions, (request, reply) =>
    run(request, reply, true, async (authority) => {
      const body = bodyRecord(request.body);
      exactKeys(body, ["expectedVersion", "draft"]);
      const result = await deps.repository.update(
        { ...authority, channelProfileId: profileId(request.params.channelProfileId) },
        expectedVersion(body.expectedVersion),
        parseChannelDraftInput(body.draft),
      );
      return reply.send(result);
    }));

  app.post<{ Params: ChannelParams }>(basePath + "/:channelProfileId/copies", writeOptions, (request, reply) =>
    run(request, reply, true, async (authority) => {
      const body = bodyRecord(request.body);
      exactKeys(body, ["channelProfileId", "name", "slug"]);
      return reply.status(201).send(await deps.repository.copy(
        { ...authority, channelProfileId: profileId(body.channelProfileId) },
        profileId(request.params.channelProfileId),
        identity(body),
      ));
    }));

  app.get<{ Params: ChannelParams }>(basePath + "/:channelProfileId/provisioning-pack", (request, reply) =>
    run(request, reply, false, async (authority) => {
      const draft = await deps.repository.get({ ...authority, channelProfileId: profileId(request.params.channelProfileId) });
      if (draft === null) return missingDraft();
      const filename = draft.slug + "-provisioning-v" + draft.version + ".json";
      return reply.header("content-disposition", 'attachment; filename="' + filename + '"')
        .send(createChannelProvisioningPack(draft));
    }));
  const authorityPublisher = deps.authorityPublisher;
  if (authorityPublisher) {
    const authorityPath = basePath + "/:channelProfileId/authorities";
    app.get<{ Params: ChannelParams }>(authorityPath, (request, reply) =>
      run(request, reply, false, async (authority) => reply.send(await authorityPublisher.inspectAuthorities({
        ...authority, channelProfileId: profileId(request.params.channelProfileId),
      }))));
    app.post<{ Params: ChannelParams }>(authorityPath, writeOptions, (request, reply) =>
      run(request, reply, true, async (authority) => {
        const body = bodyRecord(request.body);
        exactKeys(body, ["expectedVersion", "template"]);
        return reply.send(await authorityPublisher.publishAuthorities(
          { ...authority, channelProfileId: profileId(request.params.channelProfileId) },
          expectedVersion(body.expectedVersion), productionTemplate(body.template),
        ));
      }));
  }
  const privateTest = deps.privateTest;
  if (privateTest) {
    const testPath = basePath + "/:channelProfileId/private-test";
    app.get<{ Params: ChannelParams }>(testPath, (request, reply) => run(request, reply, false, async (authority) =>
      reply.send({
        ...await privateTest.inspect({ ...authority, channelProfileId: profileId(request.params.channelProfileId) }),
        enabled: deps.privateTestEnabled === true,
      })));
    app.post<{ Params: ChannelParams }>(testPath, writeOptions, (request, reply) =>
      run(request, reply, true, async (authority) => {
        if (deps.privateTestEnabled !== true || deps.requirePrivateTestConsent === undefined) return reply.status(403).send({
          error: { code: "CHANNEL_PRIVATE_TEST_DISABLED", message: "Le test YouTube privé n’est pas autorisé dans cet environnement." },
        });
        const body = bodyRecord(request.body);
        exactKeys(body, ["expectedVersion", "confirmation"]);
        if (body.confirmation !== "UPLOAD_PRIVATE_CALIBRATION_ONCE") return invalid("confirmation");
        const scope = { ...authority, channelProfileId: profileId(request.params.channelProfileId) };
        await deps.requirePrivateTestConsent(scope);
        return reply.status(202).send(await privateTest.admit(scope, expectedVersion(body.expectedVersion)));
      }));
    app.post<{ Params: ChannelParams }>(basePath + "/:channelProfileId/activate", writeOptions, (request, reply) =>
      run(request, reply, true, async (authority) => {
        const body = bodyRecord(request.body);
        exactKeys(body, ["expectedVersion"]);
        await privateTest.activate(
          { ...authority, channelProfileId: profileId(request.params.channelProfileId) },
          expectedVersion(body.expectedVersion),
        );
        return reply.send({ status: "ACTIVE" });
      }));
  }

}
