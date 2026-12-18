import assert from "node:assert/strict";
import test from "node:test";

import {
  DirectImageProvisioningError,
  ProvisionDirectImageRightsCatalogV1,
  type ApiActorRepository,
} from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";

import { buildApp } from "../src/app.js";
import { loadDirectImageProvisioningUseContext } from "../src/direct-image-quarantine-config.js";
import { testAuthorization } from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const channelProfileId = "22222222-2222-4222-8222-222222222222";
const ingestionId = "33333333-3333-4333-8333-333333333333";
const provisioningId = "44444444-4444-4444-8444-444444444444";
const correlationId = "55555555-5555-4555-8555-555555555555";
const url = `/api/v1/workspaces/${workspaceId}/channels/${channelProfileId}/direct-image-quarantine/${ingestionId}/provisions/${provisioningId}`;

class Actors implements ApiActorRepository {
  public authenticationCalls = 0;
  public workspaceRoleCalls = 0;
  public channelRoleCalls = 0;

  public constructor(
    private readonly state: "OWNER" | "VIEWER" | "WRONG_CHANNEL" | "DISABLED" = "OWNER",
  ) {}

  public async authenticateTokenHash() {
    this.authenticationCalls += 1;
    return this.state === "DISABLED"
      ? null
      : { credentialId: "credential", userId: "authenticated-owner" };
  }

  public async findWorkspaceRole() {
    this.workspaceRoleCalls += 1;
    return this.state === "VIEWER" ? "VIEWER" as const : "OWNER" as const;
  }

  public async findChannelRole(input: { workspaceId: string; channelProfileId: string }) {
    this.channelRoleCalls += 1;
    if (
      this.state === "WRONG_CHANNEL" ||
      input.workspaceId !== workspaceId ||
      input.channelProfileId !== channelProfileId
    ) return null;
    return this.state === "VIEWER" ? "VIEWER" as const : "OWNER" as const;
  }
}

type ProvisioningInput = Parameters<ProvisionDirectImageRightsCatalogV1["execute"]>[0];

class Provisioner {
  public readonly calls: ProvisioningInput[] = [];
  private winner: string | null = null;

  public async execute(input: ProvisioningInput) {
    this.calls.push(input);
    const identity = JSON.stringify(input);
    if (this.winner !== null && this.winner !== identity) {
      throw new DirectImageProvisioningError(
        "DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT",
        "Divergent immutable provisioning request.",
      );
    }
    const outcome = this.winner === null ? "RECORDED" as const : "REPLAYED" as const;
    this.winner ??= identity;
    return {
      outcome,
      assetId: "direct-image-asset",
      assetVersionId: "direct-image-version",
      evidenceId: "direct-image-evidence",
      evidenceSha256: "a".repeat(64),
      originalObjectKey: `workspaces/${workspaceId}/assets/direct-image-asset/versions/direct-image-version/original`,
      searchRightsDecisionId: "rights-search",
      renderPlanFreezeRightsDecisionId: "rights-freeze",
    };
  }
}

function body(title = "Verified direct image") {
  return {
    title,
    tags: ["city"],
    entities: ["fact-city"],
    author: "Real creator",
    rightsDeclaration: {
      basis: "UPLOADER_IS_RIGHTSHOLDER" as const,
      rightsHolder: "Real creator",
      authorizationReference: null,
      accepted: true as const,
      perpetual: true,
      validUntil: null,
      restrictions: [],
    },
    useContext: {
      platform: "YOUTUBE",
      territory: "FR",
      transformations: ["SCALE", "CROP"],
      attributionApplied: true,
    },
  };
}

function headers() {
  return {
    authorization: testAuthorization,
    "x-correlation-id": correlationId,
    "content-type": "application/json",
  };
}

test("authenticates and authorizes Workspace plus Channel before parsing provisioning JSON", async () => {
  const actor = new Actors("DISABLED");
  const provisioner = new Provisioner();
  const app = buildApp({ logger: false, apiActorRepository: actor, directImageProvisioning: provisioner });
  const response = await app.inject({
    method: "PUT",
    url,
    headers: headers(),
    payload: { ...body(), title: "x".repeat(70_000) },
  });
  assert.equal(response.statusCode, 401);
  assert.equal(actor.authenticationCalls, 1);
  assert.equal(actor.workspaceRoleCalls, 0);
  assert.equal(actor.channelRoleCalls, 0);
  assert.equal(provisioner.calls.length, 0);
  await app.close();
});

test("requires OWNER at both exact Workspace and Channel scopes", async () => {
  for (const state of ["VIEWER", "WRONG_CHANNEL"] as const) {
    const actor = new Actors(state);
    const provisioner = new Provisioner();
    const app = buildApp({ logger: false, apiActorRepository: actor, directImageProvisioning: provisioner });
    const response = await app.inject({ method: "PUT", url, headers: headers(), payload: body() });
    assert.equal(response.statusCode, 403);
    assert.equal(provisioner.calls.length, 0);
    await app.close();
  }
});

test("accepts one exact bounded body, replays idempotently, and conflicts on divergence", async () => {
  const provisioner = new Provisioner();
  const app = buildApp({ logger: false, apiActorRepository: new Actors(), directImageProvisioning: provisioner });
  const first = await app.inject({ method: "PUT", url, headers: headers(), payload: body() });
  const replay = await app.inject({ method: "PUT", url, headers: headers(), payload: body() });
  const conflict = await app.inject({ method: "PUT", url, headers: headers(), payload: body("Divergent title") });
  assert.equal(first.statusCode, 201);
  assert.equal(replay.statusCode, 200);
  assert.equal(conflict.statusCode, 409);
  assert.equal(provisioner.calls[0]?.actorId, "authenticated-owner");
  assert.equal(provisioner.calls[0]?.workspaceId, workspaceId);
  assert.equal(provisioner.calls[0]?.channelProfileId, channelProfileId);
  assert.equal(provisioner.calls[0]?.ingestionId, ingestionId);
  assert.equal(provisioner.calls[0]?.provisioningId, provisioningId);
  await app.close();
});

test("forwards an exact archive rights interval only through authenticated OWNER provisioning", async () => {
  const provisioner = new Provisioner();
  const app = buildApp({ logger: false, apiActorRepository: new Actors(), directImageProvisioning: provisioner });
  try {
    const interval = { startMs: 100, endMs: 900 };
    const response = await app.inject({ method: "PUT", url, headers: headers(), payload: { ...body(), authorizedVideoInterval: interval } });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(provisioner.calls[0]?.authorizedVideoInterval, interval);
    const fabricated = await app.inject({ method: "PUT", url, headers: headers(),
      payload: { ...body(), authorizedVideoInterval: { ...interval, decodedFrames: 30 } } });
    assert.equal(fabricated.statusCode, 422);
    assert.equal(fabricated.json().error.code, "DIRECT_IMAGE_PROVISIONING_INVALID");
    assert.equal(provisioner.calls.length, 1);
  } finally { await app.close(); }
});

test("rejects malformed, oversized, and caller-supplied physical authority", async () => {
  const provisioner = new Provisioner();
  const app = buildApp({ logger: false, apiActorRepository: new Actors(), directImageProvisioning: provisioner });
  const malformed = await app.inject({
    method: "PUT",
    url,
    headers: headers(),
    payload: { ...body(), assetSha256: "a".repeat(64) },
  });
  const forged = await app.inject({
    method: "PUT",
    url,
    headers: { ...headers(), "x-malware-status": "CLEAN" },
    payload: body(),
  });
  const oversized = await app.inject({
    method: "PUT",
    url,
    headers: headers(),
    payload: { ...body(), title: "x".repeat(70_000) },
  });
  assert.equal(malformed.statusCode, 422);
  assert.equal(forged.statusCode, 422);
  assert.equal(oversized.statusCode, 413);
  assert.equal(provisioner.calls.length, 0);
  await app.close();
});

test("feature-disabled Core exposes no provisioning route and provisioning config fails closed only when loaded", async () => {
  const app = buildApp({ logger: false });
  const response = await app.inject({ method: "PUT", url, headers: headers(), payload: body() });
  assert.equal(response.statusCode, 404);
  await app.close();

  assert.throws(
    () => loadDirectImageProvisioningUseContext({}),
    /requires the production asset RightsUseContext configuration/u,
  );
  assert.deepEqual(
    loadDirectImageProvisioningUseContext({
      MEDIAPILOT_ASSET_TERRITORY: "FR",
      MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON: '["SCALE","CROP"]',
      MEDIAPILOT_ASSET_ATTRIBUTION_APPLIED: "true",
    }),
    {
      platform: "YOUTUBE",
      territory: "FR",
      transformations: ["CROP", "SCALE"],
      attributionApplied: true,
    },
  );
});

test("Domain and unexpected provisioning errors never disclose private declaration or infrastructure details", async () => {
  for (const error of [
    new DomainError("ASSET_INGESTION_INVALID", "private declaration content"),
    new Error("private storage credential detail"),
  ]) {
    const app = buildApp({
      logger: false,
      apiActorRepository: new Actors(),
      directImageProvisioning: { async execute() { throw error; } },
    });
    const response = await app.inject({ method: "PUT", url, headers: headers(), payload: body() });
    assert.equal(response.statusCode, error instanceof DomainError ? 422 : 503);
    assert.equal(response.body.includes(error.message), false);
    assert.ok(response.json().error.code);
    await app.close();
  }
});

test("V2 exposes permanent provisioning conflicts as 409 and uncertainty as 503", async () => {
  for (const [code, status] of [
    ["DIRECT_IMAGE_PROVISIONING_REPLAY_CONFLICT", 409],
    ["DIRECT_IMAGE_PROVISIONING_RECONCILIATION_REQUIRED", 503],
    ["DIRECT_IMAGE_PROVISIONING_AUTHORITY_INVALID", 422],
  ] as const) {
    const app = buildApp({
      logger: false,
      apiActorRepository: new Actors(),
      directImageProvisioning: {
        async execute() { throw new DirectImageProvisioningError(code, "Safe bounded provisioning failure."); },
      },
    });
    const response = await app.inject({ method: "PUT", url, headers: headers(), payload: body() });
    assert.equal(response.statusCode, status);
    assert.equal(response.json().error.code, code);
    await app.close();
  }
});
