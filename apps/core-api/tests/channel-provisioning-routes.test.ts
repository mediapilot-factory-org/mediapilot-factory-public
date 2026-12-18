import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

import {
  copyChannelDraftInput,
  type ChannelProvisioningDraft,
  type ChannelProvisioningRepository,
} from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import Fastify from "fastify";

import { cockpitPage } from "../src/modules/cockpit/cockpit.page.js";
import { registerChannelProvisioningRoutes } from "../src/modules/channel-provisioning/channel-provisioning.routes.js";
import { ApiAccessError } from "../src/security/api-access.js";

const authority = {
  workspaceId: "76000000-0000-4000-8000-000000000001",
  actorId: "76000000-0000-4000-8000-000000000002",
};
const first = "76000000-0000-4000-8000-000000000003";
const second = "76000000-0000-4000-8000-000000000004";
const base = "/api/v1/cockpit/channels/drafts";
const browser = { cookie: "test-owner-session=present", "x-csrf-token": "test-evidence" };

function server() {
  const app = Fastify();
  const values = new Map<string, ChannelProvisioningDraft>();
  const checkScope = (scope: typeof authority) => {
    assert.equal(scope.workspaceId, authority.workspaceId);
    assert.equal(scope.actorId, authority.actorId);
  };
  const repository: ChannelProvisioningRepository = {
    async list(scope) {
      checkScope(scope);
      return [...values.values()];
    },
    async get(scope) {
      checkScope(scope);
      return values.get(scope.channelProfileId) ?? null;
    },
    async create(scope, input) {
      checkScope(scope);
      const draft = { ...input, workspaceId: scope.workspaceId, channelProfileId: scope.channelProfileId,
        version: 1, status: "DRAFT" as const };
      values.set(scope.channelProfileId, draft);
      return draft;
    },
    async update(scope, expectedVersion, input) {
      const current = await this.get(scope);
      if (current?.version !== expectedVersion) {
        throw new DomainError("CHANNEL_PROVISIONING_CONFLICT", "The channel draft version has changed.");
      }
      const updated = { ...current, ...input, version: expectedVersion + 1 };
      values.set(scope.channelProfileId, updated);
      return updated;
    },
    async copy(scope, sourceId, identity) {
      const original = await this.get({ ...scope, channelProfileId: sourceId });
      assert.ok(original);
      return this.create(scope, copyChannelDraftInput(original, identity));
    },
  };
  let authorityPublications = 0;
  registerChannelProvisioningRoutes(app, {
    repository,
    authorityPublisher: {
      async inspectAuthorities(scope) {
        checkScope(scope);
        assert.equal(scope.channelProfileId, first);
        return { version: 2, canPublish: true, published: null };
      },
      async publishAuthorities(scope, expectedVersion, template) {
        checkScope(scope);
        assert.equal(scope.channelProfileId, first);
        assert.equal(expectedVersion, 2);
        assert.equal(template.targetDurationMs, 600_000);
        authorityPublications++;
        return { version: 3, strategyVersion: 1, templateVersion: 1 };
      },
    },
    async authenticate(request, write) {
      if (request.headers.cookie !== browser.cookie) {
        throw new ApiAccessError("API_AUTHENTICATION_REQUIRED", "Cockpit session required.");
      }
      if (write && request.headers["x-csrf-token"] !== browser["x-csrf-token"]) {
        throw new ApiAccessError("API_AUTHORIZATION_DENIED", "The cockpit write was not authorized.");
      }
      return authority;
    },
  });
  return { app, values, authorityPublications: () => authorityPublications };
}

test("C3 read and write routes require the cockpit authority, and request fields cannot select a workspace", async (t) => {
  const { app, values } = server();
  t.after(() => app.close());
  const preset = {channelProfileId: first, preset: "ia-tech", name: "Fixture channel", slug: "fixture-channel"};

  assert.equal((await app.inject({ method: "GET", url: base })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: base + "/" + first + "/provisioning-pack" })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: base, headers: { cookie: browser.cookie }, payload: preset })).statusCode, 403);
  const spoofed = await app.inject({ method: "POST", url: base, headers: browser,
    payload: { ...preset, workspaceId: authority.workspaceId } });
  assert.equal(spoofed.statusCode, 422);
  assert.equal(values.size, 0);
});

test("C3 creates, resumes, edits and copies a draft, then downloads content without connection identities", async (t) => {
  const { app, values } = server();
  t.after(() => app.close());
  const created = await app.inject({ method: "POST", url: base, headers: browser,
    payload: { channelProfileId: first, preset: "ia-tech", name: "Fixture channel", slug: "fixture-channel" } });
  assert.equal(created.statusCode, 201);
  const persisted = values.get(first);
  assert.ok(persisted);
  assert.deepEqual((await app.inject({ method: "GET", url: base, headers: browser })).json(), { drafts: [persisted] });
  const { workspaceId: _workspaceId, channelProfileId: _id, status: _status, version: _version, ...editable } = persisted;
  const draft = { ...editable, expectedYoutubeChannelId: "UC1111111111111111111111", description: "Une histoire documentée." };
  const updated = await app.inject({ method: "PUT", url: base + "/" + first, headers: browser, payload: {expectedVersion: 1, draft} });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.json().version, 2);
  assert.equal((await app.inject({ method: "PUT", url: base + "/" + first, headers: browser,
    payload: { expectedVersion: 1, draft } })).statusCode, 409);
  const pack = await app.inject({ method: "GET", url: base + "/" + first + "/provisioning-pack", headers: browser });
  assert.equal(pack.statusCode, 200);
  assert.equal(pack.headers["content-disposition"], 'attachment; filename="fixture-channel-provisioning-v2.json"');
  assert.equal(pack.headers["cache-control"], "no-store");
  assert.equal(pack.json().profileVersion, 2);
  assert.equal(pack.json().description, draft.description);
  assert.doesNotMatch(pack.payload, /UC111|workspaceId|actorId|channelProfileId/);

  const copy = await app.inject({ method: "POST", url: base + "/" + first + "/copies", headers: browser,
    payload: { channelProfileId: second, name: "Autre chaîne", slug: "autre-chaine" } });
  assert.equal(copy.statusCode, 201);
  assert.equal(copy.json().expectedYoutubeChannelId, null);
  const resume = await app.inject({ method: "GET", url: base + "/" + second, headers: browser });
  assert.equal(resume.statusCode, 200);
  assert.equal(resume.json().status, "DRAFT");
});

test("publishing channel authorities requires authenticated OWNER and the exact cockpit CSRF", async (t) => {
  const subject = server();
  t.after(() => subject.app.close());
  const url = base + "/" + first + "/authorities";
  const template = { templateVersion: "1.0.0", targetDurationMs: 600_000, maximumConcurrentAssets: 3, zones: [] };
  const payload = { expectedVersion: 2, template };
  const send = (headers: Record<string, string>, body: object = payload) =>
    subject.app.inject({ method: "POST", url, headers, payload: body });

  assert.equal((await subject.app.inject({ method: "GET", url })).statusCode, 401);
  assert.deepEqual((await subject.app.inject({ method: "GET", url, headers: browser })).json(),
    { version: 2, canPublish: true, published: null });
  assert.equal((await send({})).statusCode, 401);
  assert.equal((await send({ cookie: browser.cookie })).statusCode, 403);
  assert.equal((await send(browser, { ...payload, workspaceId: authority.workspaceId })).statusCode, 422);
  assert.equal((await send(browser, { ...payload, template: { ...template, publishedBy: authority.actorId } })).statusCode, 422);
  assert.equal(subject.authorityPublications(), 0);
  const response = await send(browser);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { version: 3, strategyVersion: 1, templateVersion: 1 });
  assert.equal(subject.authorityPublications(), 1);
});

class FixtureElement {
  public readonly children: FixtureElement[] = [];
  public readonly dataset: Record<string, string> = {};
  public readonly listeners = new Map<string, (event: { preventDefault(): void }) => Promise<void>>();

  public constructor(public readonly name: string) {}

  public append(...items: Array<FixtureElement | string>): void {
    this.children.push(...items.filter((item): item is FixtureElement => item instanceof FixtureElement));
  }

  public setAttribute(): void {}

  public addEventListener(name: string, handler: (event: { preventDefault(): void }) => Promise<void>): void {
    this.listeners.set(name, handler);
  }
}

test("the browser exposes a scoped model form, sends CSRF, and recovers when authority editing closes", async () => {
  const script = /<script>([\s\S]+)<\/script>/u.exec(cockpitPage(true).html)?.[1];
  assert.ok(script);
  assert.ok(script.endsWith("openSession();\n"));
  const writes: { path: string; headers: Record<string, string>; body: string }[] = [];
  let reloaded = 0;
  let overview = { version: 2, canPublish: true, published: null };
  const globals = {
    document: {
      querySelector: () => new FixtureElement("section"),
      createElement: (name: string) => new FixtureElement(name),
    },
    fetch: async (path: string, options: { headers: Record<string, string>; body?: string }) => {
      if (options.body !== undefined) writes.push({ path, headers: options.headers, body: options.body });
      return { ok: true, json: async () => overview };
    },
    location: { reload: () => { reloaded++; } },
    crypto: { randomUUID: () => first },
  };
  const openForm = runInNewContext(
    script.replace(/openSession\(\);\n$/u, 'session={csrfToken:"fixture-cockpit-csrf"}; channelAuthorities;'),
    globals,
  ) as (url: string, draft: { version: number }) => Promise<FixtureElement>;
  const url = base + "/" + first;
  const card = await openForm(url, { version: 2 });
  const form = card.children.find((child) => child.name === "form");
  const submit = form?.listeners.get("submit");
  assert.ok(submit);
  await submit({ preventDefault() {} });
  assert.equal(reloaded, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.path, url + "/authorities");
  assert.equal(writes[0]?.headers["x-csrf-token"], "fixture-cockpit-csrf");
  const body = JSON.parse(writes[0]!.body);
  assert.equal(body.expectedVersion, 2);
  assert.equal(body.template.targetDurationMs, 600_000);
  assert.deepEqual(body.template.zones.map((zone: { name: string }) => zone.name), ["INTRO", "BODY", "OUTRO"]);

  overview = { version: 3, canPublish: false, published: null };
  const recovered = await openForm(url, { version: 3 });
  assert.equal(recovered.children.some((child) => child.name === "form"), false);
  overview = { version: 3, canPublish: true, published: null };
  const stale = await openForm(url, { version: 2 });
  assert.equal(stale.children.some((child) => child.name === "form"), false);
  assert.equal(writes.length, 1);
});
