import assert from "node:assert/strict";
import { request as httpRequest, type ClientRequest } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { Readable } from "node:stream";

import type {
  ApiActorRepository,
  DirectImageQuarantineRepository,
  ObjectStorageObject,
  ProductionObjectStorage,
  ProductionObjectStoragePutIfAbsentRequest,
} from "@mediapilot/application";
import { directImageMaximumBytesV1, type DirectAssetAcquisitionReceiptV1, type DirectImageInspectionReportV1 } from "@mediapilot/domain";

import { buildApp } from "../src/app.js";
import { parseBooleanEnvironmentFlag } from "../src/direct-image-quarantine-config.js";
import { testAuthorization } from "./fake-api-actor.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const ingestionId = "22222222-2222-4222-8222-222222222222";
const correlationId = "33333333-3333-4333-8333-333333333333";
class Actors implements ApiActorRepository {
  authenticationCalls = 0; roleCalls = 0;
  constructor(private readonly state: "OK" | "DISABLED" | "WRONG_WORKSPACE" | "UNAUTHORIZED" = "OK") {}
  async authenticateTokenHash() { this.authenticationCalls += 1; return this.state === "DISABLED" ? null : { credentialId: "credential", userId: "actor" }; }
  async findWorkspaceRole(input: { workspaceId: string }) { this.roleCalls += 1; if (this.state === "UNAUTHORIZED" || this.state === "WRONG_WORKSPACE" || input.workspaceId !== workspaceId) return null; return "OWNER" as const; }
  async findChannelRole() { return null; }
}
class Repository implements DirectImageQuarantineRepository {
  receipt: DirectAssetAcquisitionReceiptV1 | null = null; mutationCalls = 0; enteredCalls = 0;
  private releaseBlocked: (() => void) | null = null; private readonly blocked = new Promise<void>(resolve => { this.releaseBlocked = resolve; });
  private twoEnteredResolve: (() => void) | null = null; readonly twoEntered = new Promise<void>(resolve => { this.twoEnteredResolve = resolve; });
  blockMutations = false;
  async findAcquisition() { return this.receipt; }
  async recordAcquisition(input: { receipt: DirectAssetAcquisitionReceiptV1 }) { this.mutationCalls += 1; this.enteredCalls += 1; if (this.enteredCalls === 2) this.twoEnteredResolve?.(); if (this.blockMutations) await this.blocked; this.receipt = input.receipt; return { outcome: "RECORDED" as const, receipt: input.receipt }; }
  release(): void { this.releaseBlocked?.(); }
  async listPendingInspections() { return []; }
  async findInspection(): Promise<DirectImageInspectionReportV1 | null> { return null; }
  async recordInspection() { return "RECORDED" as const; }
}
class Storage implements ProductionObjectStorage {
  objects = new Map<string, { object: ObjectStorageObject; bytes: Buffer }>();
  async putIfAbsent(request: ProductionObjectStoragePutIfAbsentRequest) { const chunks: Buffer[] = []; for await (const chunk of request.body) chunks.push(Buffer.from(chunk)); const bytes = Buffer.concat(chunks); const object = { objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: bytes.length, sha256: request.sha256, metadata: request.metadata }; this.objects.set(request.objectKey, { object, bytes }); return { outcome: "CREATED" as const, object }; }
  async head(key: string) { const found = this.objects.get(key); return found ? { exists: true as const, object: found.object } : { exists: false as const }; }
  async download(key: string) { return Readable.from([this.objects.get(key)!.bytes]); }
  async verifyObject(input: Parameters<ProductionObjectStorage["verifyObject"]>[0]) { return this.objects.get(input.objectKey)!.object; }
  async delete(key: string) { this.objects.delete(key); }
}
const headers = { authorization: testAuthorization, "x-correlation-id": correlationId, "content-type": "application/octet-stream" };
function app(actor = new Actors(), repository = new Repository(), storage = new Storage()) { return buildApp({ logger: false, apiActorRepository: actor, directImageQuarantineRepository: repository, directImageObjectStorage: storage }); }

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function startPartialUpload(port: number, id: string): ClientRequest {
  const request = httpRequest({ host: "127.0.0.1", port, method: "POST",
    path: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${id}`, agent: false,
    headers: { ...headers, "content-length": "1024" } });
  request.on("error", () => undefined);
  request.write(Buffer.from("x"));
  return request;
}

function sendRealUpload(port: number, id: string): Promise<number> {
  const body = Buffer.from("bytes");
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, method: "POST",
      path: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${id}`, agent: false,
      headers: { ...headers, "content-length": String(body.byteLength) } }, response => {
      response.resume();
      response.once("end", () => resolve(response.statusCode ?? 0));
    });
    request.once("error", reject);
    request.end(body);
  });
}

test("authenticated OWNER uploads bounded opaque bytes and receives server evidence", async () => {
  const instance = app(); const response = await instance.inject({ method: "POST", url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${ingestionId}`, headers, payload: Buffer.from("physical bytes") });
  assert.equal(response.statusCode, 201); const body = response.json(); assert.equal(body.receipt.workspaceId, workspaceId); assert.equal(body.receipt.quarantineObject.sizeBytes, 14); assert.match(body.receipt.quarantineObject.sha256, /^[0-9a-f]{64}$/u); await instance.close();
});
test("wrong Workspace, unauthorized role, and disabled actor fail closed", async () => {
  for (const state of ["WRONG_WORKSPACE", "UNAUTHORIZED", "DISABLED"] as const) { const instance = app(new Actors(state)); const response = await instance.inject({ method: "POST", url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${ingestionId}`, headers, payload: Buffer.from("bytes") }); assert.equal(response.statusCode, state === "DISABLED" ? 401 : 403); await instance.close(); }
});
test("rejects caller-supplied SHA/MIME/CLEAN authority and non-binary transport", async () => {
  const instance = app();
  const forged = await instance.inject({ method: "POST", url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${ingestionId}`, headers: { ...headers, "x-asset-sha256": "a".repeat(64), "x-malware-status": "CLEAN" }, payload: Buffer.from("bytes") }); assert.equal(forged.statusCode, 422);
  const json = await instance.inject({ method: "POST", url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${ingestionId}`, headers: { ...headers, "content-type": "application/json" }, payload: { bytes: "forged" } }); assert.equal(json.statusCode, 422); await instance.close();
});
test("rejects an oversized upload before any business mutation", async () => {
  const instance = app();
  const response = await instance.inject({ method: "POST", url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${ingestionId}`, headers, payload: Buffer.alloc(directImageMaximumBytesV1 + 1) });
  assert.equal(response.statusCode, 413); await instance.close();
});
test("rejects an unauthorized oversized upload before body parsing or business mutation", async () => {
  const actor = new Actors("DISABLED"); const repository = new Repository(); const instance = app(actor, repository);
  const response = await instance.inject({ method: "POST", url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${ingestionId}`, headers, payload: Buffer.alloc(directImageMaximumBytesV1 + 1) });
  assert.equal(response.statusCode, 401); assert.equal(actor.authenticationCalls, 1); assert.equal(actor.roleCalls, 0); assert.equal(repository.mutationCalls, 0); await instance.close();
});
test("bounds concurrent authorized upload admission without queuing request bodies", async () => {
  const repository = new Repository(); repository.blockMutations = true; const instance = app(new Actors(), repository);
  const request = (id: string) => instance.inject({ method: "POST" as const, url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${id}`, headers, payload: Buffer.from("bytes") });
  const first = request("22222222-2222-4222-8222-222222222221"); const second = request("22222222-2222-4222-8222-222222222222");
  await repository.twoEntered;
  const rejected = await request("22222222-2222-4222-8222-222222222223"); assert.equal(rejected.statusCode, 429); assert.equal(repository.mutationCalls, 2);
  repository.release(); assert.equal((await first).statusCode, 201); assert.equal((await second).statusCode, 201); await instance.close();
});
test("releases exact admission slots after real client aborts without double release", async () => {
  const actor = new Actors(); const repository = new Repository(); repository.blockMutations = true; const instance = app(actor, repository);
  await instance.listen({ host: "127.0.0.1", port: 0 });
  const port = (instance.server.address() as AddressInfo).port;
  const heldRequests: ClientRequest[] = [];
  try {
    heldRequests.push(startPartialUpload(port, "22222222-2222-4222-8222-222222222211"));
    heldRequests.push(startPartialUpload(port, "22222222-2222-4222-8222-222222222212"));
    await waitFor(() => actor.roleCalls >= 2, "Authorized partial uploads did not reserve admission slots.");
    assert.equal(await sendRealUpload(port, "22222222-2222-4222-8222-222222222213"), 429);
    heldRequests.splice(0).forEach(request => request.destroy());

    const first = sendRealUpload(port, "22222222-2222-4222-8222-222222222221");
    const second = sendRealUpload(port, "22222222-2222-4222-8222-222222222222");
    await Promise.race([repository.twoEntered, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("Aborted upload slots were not released.")), 2_000))]);
    assert.equal(await sendRealUpload(port, "22222222-2222-4222-8222-222222222223"), 429);
    repository.release(); assert.equal(await first, 201); assert.equal(await second, 201);

    const roleBaseline = actor.roleCalls;
    heldRequests.push(startPartialUpload(port, "22222222-2222-4222-8222-222222222231"));
    heldRequests.push(startPartialUpload(port, "22222222-2222-4222-8222-222222222232"));
    await waitFor(() => actor.roleCalls >= roleBaseline + 2, "Post-success uploads did not reserve exactly two slots.");
    assert.equal(await sendRealUpload(port, "22222222-2222-4222-8222-222222222233"), 429);
  } finally {
    heldRequests.forEach(request => request.destroy());
    repository.release();
    await instance.close();
  }
});
test("keeps direct IMAGE Core capability opt-in and strictly parses environment booleans", async () => {
  assert.equal(parseBooleanEnvironmentFlag("FEATURE", undefined), false); assert.equal(parseBooleanEnvironmentFlag("FEATURE", "false"), false); assert.equal(parseBooleanEnvironmentFlag("FEATURE", "true"), true);
  assert.throws(() => parseBooleanEnvironmentFlag("FEATURE", "TRUE"), /exactly true or false/u);
  const instance = buildApp({ logger: false });
  const response = await instance.inject({ method: "POST", url: `/api/v1/workspaces/${workspaceId}/direct-image-quarantine/${ingestionId}`, headers, payload: Buffer.from("bytes") });
  assert.equal(response.statusCode, 404); await instance.close();
});
