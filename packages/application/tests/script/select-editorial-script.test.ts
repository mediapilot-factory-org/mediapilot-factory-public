import assert from "node:assert/strict";
import test from "node:test";
import { computeStoryPromptInputIdentityV1, CreateScriptVersion, type GenerateScriptVersionInput } from "../../src/index.js";
import { dossierContentHash, editorialTarget, type EditorialDossier, type EditorialTarget } from "../../src/editorial/editorial-dossier.js";
import { SelectEditorialScriptVersion, ImportEditorialDossier, type EditorialDossierRepository, type EditorialFallbackAuthorization } from "../../src/editorial/select-editorial-script.js";
import { CapturingScriptVersionRepository, preparedContext, validOutput, scriptedPricingPolicy } from "./editorial-dossier.fixture.js";

const context = preparedContext({ ...preparedContext().modelPolicy, providerFamily: "openai", model: "test-openai" });
const input: GenerateScriptVersionInput = { context, correlationId: "production-correlation", formatKey: "youtube-long", maxOutputTokens: 1000, timeoutMs: 1000 };
const pricing = { ...scriptedPricingPolicy, provider: "openai", model: "test-openai" };
const sources = [{ sourceItemId: "source-1", title: "Source", url: "https://example.org/source", factIds: ["fact-1"] }];
function dossier(): EditorialDossier {
  const payload = { schemaVersion: "editorial-dossier.v1", editorialId: "editorial-1", revision: 1,
    target: editorialTarget(context, input.correlationId), subject: "Sujet", angle: "Angle", audience: "Audience", language: "fr-FR",
    sources, script: validOutput(), youtube: { titles: ["Titre"], description: "Description", thumbnailIdeas: ["Objet"] },
    provenance: { origin: "CODEX", model: null, reference: "operator-session" }, validationStatus: "PENDING_REVIEW" };
  return { ...payload, contentHash: dossierContentHash(payload) } as EditorialDossier;
}
class MemoryRepository implements EditorialDossierRepository {
  public candidate: unknown = null;
  public claimed = false;
  public authorized = false;
  public blocked = false;
  public imports = 0;
  public stored: EditorialDossier | null = null;
  public async put(value: EditorialDossier) {
    if (this.candidate) { assert.deepEqual(value, this.candidate); return "EXISTING" as const; }
    this.candidate = value; return "CREATED" as const;
  }
  public async load(_target: EditorialTarget) { return this.candidate; }
  public async sources() { return sources; }
  public async authorizeFallback(_value: EditorialFallbackAuthorization) { this.authorized = true; }
  public async claim(value: Parameters<EditorialDossierRepository["claim"]>[0]) {
    if (this.claimed) throw new Error("RECONCILIATION_REQUIRED");
    if (value.route === "OPENAI_API" && !this.authorized) throw new Error("NOT_AUTHORIZED");
    this.claimed = true; return "claim-1";
  }
  public async recordImport() { this.imports++; return "import-receipt-1"; }
  public async finish(_claim: string, _script: string, value: EditorialDossier) { this.stored = value; }
  public async block() { this.blocked = true; }
}
function setup(repository = new MemoryRepository(), maximumMinor = 100, output = validOutput()) {
  const scripts = new CapturingScriptVersionRepository();
  const create = new CreateScriptVersion(scripts);
  let calls = 0;
  let failure: Error | null = null;
  const fallback = { async execute(request: GenerateScriptVersionInput) {
    calls++; assert.equal(request.singleAttempt, true);
    if (failure) throw failure;
    return create.execute({ context, formatKey: input.formatKey, rawOutput: output, providerRunId: "api-run-1" });
  } };
  return { repository, scripts, create, calls: () => calls, fail: (error: Error) => { failure = error; },
    select: new SelectEditorialScriptVersion(repository, create, fallback, pricing, { maximumMinor, currency: "USD" }) };
}
test("priority dossier produces one REVIEW script and no API call or human approval", async () => {
  const s = setup(); s.repository.candidate = dossier();
  const script = await s.select.execute(input);
  assert.equal(s.calls(), 0); assert.equal(s.repository.imports, 1);
  assert.equal(script.status, "REVIEW"); assert.equal(script.approvedBy, null);
  assert.equal(script.providerRunId, "import-receipt-1");
  await assert.rejects(s.select.execute(input)); assert.equal(s.calls(), 0);
});

test("the documentary duration survives import and cannot activate a paid fallback", async () => {
  const authority = {
    ...context,
    documentaryDuration: {
      templateVersionId: "81cc2485-d47a-4124-99fb-46d3b88a5036",
      templateContentHash: "a".repeat(64),
      targetMs: 540_000,
    },
  };
  const prepared = { ...authority, ...computeStoryPromptInputIdentityV1(authority) };
  const request = { ...input, context: prepared };
  const s = setup();
  s.repository.authorized = true;
  await assert.rejects(s.select.execute(request), { code: "EDITORIAL_FALLBACK_NOT_AUTHORIZED" });
  assert.equal(s.repository.claimed, false);

  const original = dossier();
  const bound = {
    ...original,
    target: editorialTarget(prepared, request.correlationId),
    script: { ...original.script, metadata: { ...original.script.metadata, estimatedDurationSeconds: 498 } },
  };
  s.repository.candidate = { ...bound, contentHash: dossierContentHash(bound) };
  const script = await s.select.execute(request);
  assert.equal(script.estimatedDurationMs, 498_000);
  assert.equal(script.status, "REVIEW");
  assert.equal(s.repository.imports, 1);
  assert.equal(s.calls(), 0);
});
test("duplicate import is idempotent and rejects a forged cross-workspace dossier", async () => {
  const s = setup(); const importer = new ImportEditorialDossier(s.repository);
  assert.equal(await importer.execute({ ...input, dossier: dossier(), actorId: "owner" }), "CREATED");
  assert.equal(await importer.execute({ ...input, dossier: dossier(), actorId: "owner" }), "EXISTING");
  const foreign = { ...dossier(), target: { ...dossier().target, workspaceId: "other" } };
  await assert.rejects(importer.execute({ ...input, dossier: { ...foreign, contentHash: dossierContentHash(foreign) }, actorId: "owner" }));
});
test("pending invalid dossier cannot trigger authorized fallback", async () => {
  const s = setup(); s.repository.authorized = true;
  s.repository.candidate = { ...dossier(), contentHash: "0".repeat(64) };
  await assert.rejects(s.select.execute(input)); assert.equal(s.calls(), 0);
});
test("missing authorization and inadequate runtime budget cause zero calls", async () => {
  const unauthorized = setup(); await assert.rejects(unauthorized.select.execute(input)); assert.equal(unauthorized.calls(), 0);
  const low = setup(new MemoryRepository(), 1); low.repository.authorized = true;
  await assert.rejects(low.select.execute({ ...input, maxOutputTokens: 100_000 })); assert.equal(low.calls(), 0);
});
test("authorized absent priority uses the same contract once and stays REVIEW", async () => {
  const s = setup(); s.repository.authorized = true;
  const script = await s.select.execute(input);
  assert.equal(s.calls(), 1); assert.equal(script.status, "REVIEW");
  assert.equal(s.repository.stored?.provenance.origin, "OPENAI_API");
  await assert.rejects(s.select.execute(input)); assert.equal(s.calls(), 1);
});
test("valid fallback with repeated visual intentions finishes with unique thumbnail proposals", async () => {
  const base = validOutput();
  const section = base.sections[0]!;
  const words = section.narration.split(" ");
  const output = { ...base, sections: [
    { ...section, narration: words.slice(0, 449).join(" ") },
    { ...section, heading: "Seconde partie", narration: words.slice(449).join(" ") },
  ] };
  const s = setup(new MemoryRepository(), 100, output); s.repository.authorized = true;
  const script = await s.select.execute(input);
  assert.equal(script.status, "REVIEW"); assert.equal(s.calls(), 1);
  assert.equal(s.repository.blocked, false);
  assert.deepEqual(s.repository.stored?.youtube.thumbnailIdeas, [section.visualIntent]);
  await assert.rejects(s.select.execute(input)); assert.equal(s.calls(), 1);
});
test("uncertain failure and transient failure never allow an automatic second call", async () => {
  for (const code of ["UNKNOWN_RESULT", "TRANSIENT", "RATE_LIMIT", "VALIDATION"]) {
    const s = setup(); s.repository.authorized = true; s.fail(new Error(code));
    await assert.rejects(s.select.execute(input)); assert.equal(s.repository.blocked, true);
    await assert.rejects(s.select.execute(input)); assert.equal(s.calls(), 1);
  }
});
test("concurrent requests share the single claim", async () => {
  const s = setup(); s.repository.authorized = true;
  const results = await Promise.allSettled([s.select.execute(input), s.select.execute(input)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(s.calls(), 1);
});
