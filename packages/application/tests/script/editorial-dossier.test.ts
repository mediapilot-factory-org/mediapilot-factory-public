import assert from "node:assert/strict";
import test from "node:test";
import { dossierContentHash, parseEditorialDossier, editorialTarget } from "../../src/editorial/editorial-dossier.js";
import { preparedContext, validOutput } from "./editorial-dossier.fixture.js";
import { computeStoryPromptInputIdentityV1 } from "../../src/story/build-story-prompt-context.js";

const context = preparedContext();
const correlationId = "correlation-1";
function dossier() {
  const payload = {
    schemaVersion: "editorial-dossier.v1", editorialId: "editorial-1", revision: 1,
    target: editorialTarget(context, correlationId),
    subject: "Sujet", angle: "Angle", audience: "Audience", language: "fr-FR",
    sources: [{ sourceItemId: "source-1", url: "https://example.org/source", title: "Source", factIds: ["fact-1"] }],
    script: validOutput(), youtube: { titles: ["Titre"], description: "Description", thumbnailIdeas: ["Objet et lignes"] },
    provenance: { origin: "CODEX", model: null, reference: "session-owner" },
    validationStatus: "PENDING_REVIEW",
  };
  return { ...payload, contentHash: dossierContentHash(payload) };
}
test("valid dossier uses the existing ScriptOutputV1 validation", () => {
  const parsed = parseEditorialDossier(dossier(), context, correlationId);
  assert.equal(parsed.script.metadata.wordCount, 900);
  assert.equal(parsed.validationStatus, "PENDING_REVIEW");
});

test("a documentary dossier binds its 8–12 minute duration to the frozen template", () => {
  const documentaryDuration = {
    templateVersionId: "81cc2485-d47a-4124-99fb-46d3b88a5036",
    templateContentHash: "a".repeat(64),
    targetMs: 540_000,
  };
  const authority = { ...context, documentaryDuration };
  const documentary = { ...authority, ...computeStoryPromptInputIdentityV1(authority) };
  const withDuration = (estimatedDurationSeconds: number, targetContext = documentary) => {
    const output = validOutput();
    const payload = {
      ...dossier(),
      target: editorialTarget(targetContext, correlationId),
      script: { ...output, metadata: { ...output.metadata, estimatedDurationSeconds } },
    };
    return { ...payload, contentHash: dossierContentHash(payload) };
  };
  assert.notEqual(documentary.inputHash, context.inputHash);
  for (const seconds of [480, 498, 720]) {
    assert.equal(parseEditorialDossier(withDuration(seconds), documentary, correlationId)
      .script.metadata.estimatedDurationSeconds, seconds);
  }
  for (const seconds of [479, 721]) {
    assert.throws(() => parseEditorialDossier(withDuration(seconds), documentary, correlationId));
  }
  assert.throws(() => parseEditorialDossier(withDuration(498), context, correlationId));
  assert.throws(() => parseEditorialDossier(withDuration(498), {
    ...documentary, documentaryDuration: { ...documentaryDuration, targetMs: 541_000 },
  }, correlationId));
});
test("malformed and incompatible schema fail closed", () => {
  for (const value of [null, {}, { ...dossier(), schemaVersion: "editorial-dossier.v2" }]) {
    assert.throws(() => parseEditorialDossier(value, context, correlationId));
  }
});
test("tampered content and forged approval are refused", () => {
  assert.throws(() => parseEditorialDossier({ ...dossier(), subject: "Tampered" }, context, correlationId));
  const forged = { ...dossier(), validationStatus: "APPROVED", approvedBy: "owner" };
  assert.throws(() => parseEditorialDossier(forged, context, correlationId));
});
test("workspace, channel, story versions, input hash and production correlation are exact", () => {
  for (const key of ["workspaceId", "channelProfileId", "storyId", "promptVersionId", "inputHash", "correlationId", "storyVersion", "factsVersion"] as const) {
    const original = dossier();
    const changed = { ...original, target: { ...original.target, [key]: typeof original.target[key] === "number" ? 99 : "different" } };
    assert.throws(() => parseEditorialDossier({ ...changed, contentHash: dossierContentHash(changed) }, context, correlationId), key);
  }
});
test("invented facts and visual rights fields cannot enter the script", () => {
  const original = dossier();
  for (const script of [{ ...validOutput(), sections: [{ heading: "Titre", narration: "Texte", visualIntent: "Image", factIds: ["invented"] }] }, { ...validOutput(), rightsApproved: true }]) {
    const changed = { ...original, script };
    assert.throws(() => parseEditorialDossier({ ...changed, contentHash: dossierContentHash(changed) }, context, correlationId));
  }
});

test("explicit editorial revision import uses its separate parent-bound authority without overwriting the base", async () => {
  const { ImportEditorialDossier } = await import("../../src/editorial/select-editorial-script.js");
  let originalCalls = 0, revisionCalls = 0;
  const parentContentHash = "a".repeat(64);
  const repository = {
    async put() { originalCalls++; return "EXISTING" as const; },
    async putRevision(value: unknown, parent: string, actor: string) {
      revisionCalls++;
      assert.deepEqual(value, parseEditorialDossier(dossier(), context, correlationId));
      assert.equal(parent, parentContentHash);
      assert.equal(actor, "owner");
      return "CREATED" as const;
    },
  };
  const importer = new ImportEditorialDossier(repository as unknown as import("../../src/editorial/select-editorial-script.js").EditorialDossierRepository);
  const input = {context,correlationId,formatKey:"youtube-long",maxOutputTokens:8192,timeoutMs:120000,dossier:dossier(),actorId:"owner",parentContentHash};
  assert.equal(await importer.execute(input),"CREATED");
  assert.equal(revisionCalls,1);
  assert.equal(originalCalls,0);
});

test("an audited revision with identical script output has distinct script and unit identities", async () => {
 const {deriveScriptVersionContent}=await import("../../src/script/create-script-version.js");
 const input={workspaceId:"workspace",storyId:"story",promptVersionId:"prompt",formatKey:"youtube-long",inputHash:"a".repeat(64),output:validOutput()};
 const historical=deriveScriptVersionContent(input);
 const revisedInput={...input,editorialRevisionKey:"b".repeat(64)};
 const revised=deriveScriptVersionContent(revisedInput);
 const otherInput={...input,editorialRevisionKey:"c".repeat(64)};
 const other=deriveScriptVersionContent(otherInput);
 assert.notEqual(revised.id,historical.id);
 assert.notEqual(revised.id,other.id);
 assert.equal(revised.outputHash,historical.outputHash);
 assert.ok(revised.units.every((unit,i)=>unit.id!==historical.units[i]?.id));
 assert.deepEqual(deriveScriptVersionContent(input),historical);
});
