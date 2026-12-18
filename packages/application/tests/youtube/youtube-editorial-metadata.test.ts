import assert from "node:assert/strict";
import test from "node:test";
import { validateYoutubeMetadataV1, youtubeMetadataApprovalHashV1, rehydrateYoutubeMetadataApprovalV1 } from "../../src/youtube/youtube-editorial-metadata.js";

const metadata = { title: "Titre éditorial approuvé", description: "Description fidèle au script approuvé.", tags: ["intelligence artificielle"], chapters: [], categoryId: null };
test("validates exact supplied editorial values without inventing category or chapter text", () => {
  assert.deepEqual(validateYoutubeMetadataV1(metadata, 120), metadata);
});
for (const [name, value] of Object.entries({
  missing: { ...metadata, description: undefined }, title: { ...metadata, title: "a".repeat(101) },
  description: { ...metadata, description: "é".repeat(2501) }, tags: { ...metadata, tags: ["a".repeat(501)] },
  unknown: { ...metadata, privacyStatus: "public" }, html: { ...metadata, title: "<Titre>" },
  category: { ...metadata, categoryId: "invented" }, duplicate: { ...metadata, tags: ["IA", "ia"] },
  chapters: { ...metadata, chapters: [{ startSeconds: 0, title: "Introduction" }] },
  incompatible: { ...metadata, chapters: [{ startSeconds: 0, title: "Début" }, { startSeconds: 10, title: "Suite" }, { startSeconds: 119, title: "Fin" }] },
})) test(`rejects ${name} metadata before external mutation`, () => assert.throws(() => validateYoutubeMetadataV1(value, 120)));
test("chapter timestamps must already be approved verbatim in description", () => {
  const chapters = [{ startSeconds: 0, title: "Début" }, { startSeconds: 20, title: "Suite" }, { startSeconds: 40, title: "Fin" }];
  assert.throws(() => validateYoutubeMetadataV1({ ...metadata, chapters }, 120));
  const value = { ...metadata, chapters, description: "Description fidèle.\n\n0:00 Début\n0:20 Suite\n0:40 Fin" };
  assert.deepEqual(validateYoutubeMetadataV1(value, 120), value);
});
test("approval hash binds exact approved values, script and actor and rejects tampering", () => {
  const value = { schemaVersion: "youtube-metadata-approval.v1" as const, id: "approval", workspaceId: "workspace", productionRunId: "production", storyId: "story", scriptVersionId: "script", scriptOutputHash: "a".repeat(64), approvedBy: "editor", approvedAt: "2026-10-15T10:00:00.000Z", metadata };
  const approval = { ...value, contentHash: youtubeMetadataApprovalHashV1(value) };
  assert.deepEqual(rehydrateYoutubeMetadataApprovalV1(approval, 120), approval);
  assert.throws(() => rehydrateYoutubeMetadataApprovalV1({ ...approval, metadata: { ...metadata, title: "Substitution" } }, 120));
  assert.notEqual(youtubeMetadataApprovalHashV1({ ...value, scriptVersionId: "another" }), approval.contentHash);
});

test("G05 optional tags are not an additional requirement for upload metadata approval",()=>{
  const supplied={...metadata,tags:[]};
  assert.deepEqual(validateYoutubeMetadataV1(supplied,120),supplied);
});
