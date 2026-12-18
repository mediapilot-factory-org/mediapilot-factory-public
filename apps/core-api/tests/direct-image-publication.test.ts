import assert from "node:assert/strict";
import test from "node:test";
import type { ApiActorRepository, AdmitDirectImagePublicationInputV1 } from "@mediapilot/application";
import { buildApp } from "../src/app.js";
import { testAuthorization } from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const channelProfileId = "22222222-2222-4222-8222-222222222222";
const ingestionId = "33333333-3333-4333-8333-333333333333";
const provisioningId = "44444444-4444-4444-8444-444444444444";
const admissionId = "66666666-6666-4666-8666-666666666666";
const correlationId = "55555555-5555-4555-8555-555555555555";
const url = `/api/v1/workspaces/${workspaceId}/channels/${channelProfileId}/direct-image-quarantine/${ingestionId}/provisions/${provisioningId}/publication-admissions/${admissionId}`;
const context = { platform: "YOUTUBE", territory: "EU", transformations: ["CROP", "RESIZE"], attributionApplied: true };

class Actors implements ApiActorRepository {
  constructor(private readonly role: "OWNER" | "VIEWER" | "WRONG_CHANNEL" = "OWNER") {}
  async authenticateTokenHash() { return { credentialId: "credential", userId: "authenticated-owner" }; }
  async findWorkspaceRole() { return this.role === "VIEWER" ? "VIEWER" as const : "OWNER" as const; }
  async findChannelRole(input: { workspaceId: string; channelProfileId: string }) {
    return this.role === "WRONG_CHANNEL" || input.workspaceId !== workspaceId || input.channelProfileId !== channelProfileId
      ? null : this.role === "VIEWER" ? "VIEWER" as const : "OWNER" as const;
  }
}
function body() {
  return {
    assetVersionId: "direct-image-version", assetSha256: "a".repeat(64), parentEvidenceSha256: "b".repeat(64),
    rightsDeclaration: {
      basis: "LICENSE_COVERS_DECLARED_USE", rightsHolder: "Institution CC0",
      authorizationReference: "https://museum.example/objects/exact-image — CC0, publication for the declared use",
      accepted: true, perpetual: false, validUntil: "2026-12-09T23:59:59.000Z", restrictions: [],
    }, useContext: context,
  };
}
function setup(role: "OWNER" | "VIEWER" | "WRONG_CHANNEL" = "OWNER") {
  const calls: AdmitDirectImagePublicationInputV1[] = [];
  const app = buildApp({
    logger: false, apiActorRepository: new Actors(role),
    directImagePublication: {
      async execute(input: AdmitDirectImagePublicationInputV1) {
        calls.push(input);
        return {
          outcome: "RECORDED" as const, assetVersionId: "direct-image-version", assetSha256: "a".repeat(64),
          evidenceId: "publication-evidence", evidenceSha256: "c".repeat(64),
          publicationRightsDecisionId: "publication-rights", publicationRightsDecisionHash: "d".repeat(64),
        };
      },
    },
  });
  return { app, calls };
}
const headers = { authorization: testAuthorization, "x-correlation-id": correlationId };

test("publication admission is OWNER-authenticated and records the exact scoped media request", async () => {
  const { app, calls } = setup();
  try {
    const response = await app.inject({ method: "PUT", url, headers, payload: body() });
    assert.equal(response.statusCode, 201);
    assert.equal(response.json().publicationRightsDecisionId, "publication-rights");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.actorId, "authenticated-owner");
    assert.equal(calls[0]!.workspaceId, workspaceId);
    assert.equal(calls[0]!.channelProfileId, channelProfileId);
    assert.equal(calls[0]!.admissionId, admissionId);
    assert.deepEqual(calls[0]!.useContext, context);
  } finally { await app.close(); }
});

test("publication admission rejects anonymous callers and non-OWNER scopes before business work", async () => {
  for (const role of ["OWNER", "VIEWER", "WRONG_CHANNEL"] as const) {
    const { app, calls } = setup(role);
    try {
      const response = await app.inject({ method: "PUT", url, headers: role === "OWNER" ? {} : headers, payload: body() });
      assert.equal(response.statusCode, role === "OWNER" ? 401 : 403);
      assert.equal(calls.length, 0);
    } finally { await app.close(); }
  }
});

test("publication admission refuses purpose overrides, invented actor authority and oversized bodies", async () => {
  const { app, calls } = setup();
  try {
    for (const payload of [{ ...body(), usePurpose: "SEARCH" }, { ...body(), actorId: "invented-owner" }, { ...body(), rightsDeclaration: undefined }]) {
      const response = await app.inject({ method: "PUT", url, headers, payload });
      assert.equal(response.statusCode, 422);
    }
    const forged = await app.inject({ method: "PUT", url, headers: { ...headers, "x-rights-decision": "ALLOW" }, payload: body() });
    assert.equal(forged.statusCode, 422);
    const oversized = await app.inject({ method: "PUT", url, headers, payload: { ...body(), extra: "x".repeat(70000) } });
    assert.equal(oversized.statusCode, 413);
    assert.equal(calls.length, 0);
  } finally { await app.close(); }
});

test("publication admission is absent when disabled and cannot enable anonymous business routes", async () => {
  const app = buildApp({ logger: false });
  try { assert.equal((await app.inject({ method: "PUT", url, headers, payload: body() })).statusCode, 404); }
  finally { await app.close(); }
  assert.throws(() => buildApp({ logger: false, directImagePublication: { async execute() { throw new Error("unreachable"); } } }), /ApiActorRepository/u);
});
