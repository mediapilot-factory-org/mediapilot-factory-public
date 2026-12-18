import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import { Script } from "node:vm";

import { buildApp } from "../src/app.js";
import { EditorialBrowserAuth } from "../src/security/editorial-browser-auth.js";
import { loadCockpitBrowserAuthConfig } from "../src/security/editorial-browser-auth-config.js";
import { boundedReferenceStream, parseCockpitReferenceMedia } from "../src/modules/cockpit/cockpit-reference-media.js";
import { cockpitPage } from "../src/modules/cockpit/cockpit.page.js";

const workspaceId = "10000000-0000-4000-8000-000000000002";
const root = "/api/v1/cockpit/reference-media/apollo-11";
const bytes = Buffer.from("fixture");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const manifest = {
  schemaVersion: "cockpit.apollo-reference.v1",
  workspaceId,
  assets: Object.fromEntries(["film", "voice-1-00", "voice-1-32", "thumbnail-b"]
    .map(key => [key, { sha256, sizeBytes: bytes.length }])),
};

test("the imported preview stays separate from a master and requires an OWNER before touching storage", async (t) => {
  let owner = true;
  let channelOwner = false;
  let storageVerified = true;
  const reads: string[] = [];
  let audioReads = 0;
  const runId = "10000000-0000-4000-8000-000000000003";
  const artifactId = "10000000-0000-4000-8000-000000000004";
  const channelProfileId = "10000000-0000-4000-8000-000000000005";
  const audioPath = `/api/v1/cockpit/productions/${runId}/audio-master`;
  const audioKey = `workspaces/${workspaceId}/productions/${runId}/audio-masters/${artifactId}.wav`;
  const config = loadCockpitBrowserAuthConfig({
    MEDIAPILOT_COCKPIT_BROWSER_AUTH_ENABLED: "true",
    MEDIAPILOT_EDITORIAL_BROWSER_ORIGIN: "https://core.example.com",
    MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_ID: "fixture-client",
    MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_SECRET: "fixture-secret",
    MEDIAPILOT_EDITORIAL_BROWSER_GITHUB_ID: "123",
    MEDIAPILOT_EDITORIAL_BROWSER_APPROVAL_REFERENCE: "fixture-approval",
    MEDIAPILOT_EDITORIAL_BROWSER_OWNER_ID: "10000000-0000-4000-8000-000000000001",
    MEDIAPILOT_EDITORIAL_BROWSER_WORKSPACE_ID: workspaceId,
  })!;
  const token = "v".repeat(43);
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const auth = new EditorialBrowserAuth({ config,
    provider: { async identify() { throw new Error("Identity exchange is not expected"); } },
    repository: {
      async createLoginAttempt() { return false; },
      async consumeLoginAttempt() { return null; },
      async createSession() { return false; },
      async auditDenied() {},
      async revokeSession() {},
      async findSession(hash, binding, now) {
        return hash === tokenHash ? { id:"fixture-session", tokenHash, binding,
          csrfHash:"0".repeat(64), createdAt:now, expiresAt:now } : null;
      },
    },
  });
  const launch = {storyId:"10000000-0000-4000-8000-000000000003",channelProfileId:"10000000-0000-4000-8000-000000000004"};
  const referenceMedia = parseCockpitReferenceMedia(JSON.stringify({...manifest,launch}));
  assert.ok(referenceMedia);
  const app = buildApp({
    logger: false, cockpitBrowserAuth: auth, cockpitReferenceMedia: referenceMedia,
    apiActorRepository: {
      async authenticateTokenHash() { return null; },
      async findWorkspaceRole() { return owner ? "OWNER" : null; },
      async findChannelRole(input) { return channelOwner && input.channelProfileId === channelProfileId ? "OWNER" : null; },
    },
    cockpitRepository: {
      async overview() { return {}; },
      async videos() { return []; }, async video() { return null; },
      async productions() { return []; }, async production() { return null; },
      async productionAudioMaster(workspace, production) {
        assert.equal(workspace, workspaceId);
        assert.equal(production, runId);
        return { channelProfileId, artifactId, objectKey: audioKey, sha256, sizeBytes: bytes.length, generationKey: "fixture-generation" };
      },
      async channels() { return []; }, async setPaused() { return null; },
    },
    cockpitMasterStorage: {
      async downloadVerified(expected, range) {
        audioReads++;
        assert.deepEqual(expected, { artifactId, objectKey: audioKey, sha256, sizeBytes: bytes.length, mimeType: "audio/wav", generationKey: "fixture-generation" });
        assert.deepEqual(range, { start: 1, end: 3 });
        return Readable.from([bytes.subarray(1, 4)]);
      },
    },
    cockpitReferenceMediaStorage: {
      async downloadVerified(expected, range) {
        assert.equal(expected.artifactId, "owner-reference-media-v1");
        assert.equal(expected.sha256, sha256);
        assert.equal(expected.sizeBytes, bytes.length);
        reads.push(expected.objectKey);
        if (!storageVerified) throw new Error("storage detail must stay private");
        return Readable.from([range ? bytes.subarray(range.start,range.end+1) : bytes]);
      },
    },
  });
  t.after(() => app.close());
  assert.equal((await app.inject(root + "/film")).statusCode, 401);
  assert.equal((await app.inject(audioPath)).statusCode, 401);
  assert.equal((await app.inject(root)).statusCode, 401);
  const headers = { cookie: "__Host-mpf-cockpit-session=" + token, "sec-fetch-site":"same-origin" };
  owner = false;
  assert.equal((await app.inject({ url:root + "/film", headers })).statusCode, 403);
  assert.equal((await app.inject({ url:root, headers })).statusCode, 403);
  assert.deepEqual(reads, []);
  owner = true;
  assert.equal((await app.inject({ url: audioPath, headers })).statusCode, 403);
  channelOwner = true;
  assert.equal((await app.inject({ url: audioPath, headers: { ...headers, "sec-fetch-site": "same-site" } })).statusCode, 403);
  assert.equal(audioReads, 0);
  const narration = await app.inject({ url: audioPath, headers: { ...headers, range: "bytes=1-3" } });
  assert.equal(narration.statusCode, 206);
  assert.equal(narration.headers["content-type"], "audio/wav");
  assert.equal(narration.headers["cache-control"], "private, no-store");
  assert.equal(narration.headers["cross-origin-resource-policy"], "same-origin");
  assert.deepEqual(narration.rawPayload, bytes.subarray(1, 4));
  assert.equal(audioReads, 1);
  for (const fetchSite of ["same-site", "cross-site", "none"]) {
    assert.equal((await app.inject({ url:root + "/film", headers:{...headers,"sec-fetch-site":fetchSite} })).statusCode, 403);
  }
  assert.equal((await app.inject({ method:"HEAD", url:root + "/film", headers })).statusCode, 404);
  assert.deepEqual(reads, []);
  const index = await app.inject({ url:root, headers });
  assert.equal(index.statusCode, 200);
  assert.equal(index.json().provenance, "LOCAL_PREVIEW_IMPORTED");
  assert.deepEqual(index.json().assets, ["film","voice-1-00","voice-1-32","thumbnail-b"]);
  assert.deepEqual(index.json().launch, launch);
  assert.equal(parseCockpitReferenceMedia(JSON.stringify(manifest))?.launch, undefined);
  assert.throws(() => parseCockpitReferenceMedia(JSON.stringify({...manifest,launch:{...launch,storyId:"invalid"}})), /exact Apollo reference/);
  assert.equal(index.headers["cross-origin-resource-policy"], "same-origin");
  assert.doesNotMatch(index.body, /workspaces\/|READY|productionRunId/u);
  assert.equal((await app.inject({ url:root + "/unknown", headers })).statusCode, 404);
  assert.equal((await app.inject({ url:root + "/voice-pocket", headers })).statusCode, 404);
  assert.deepEqual(reads, []);
  const media = await app.inject({ url:root + "/film", headers });
  assert.equal(media.statusCode, 200);
  assert.equal(media.headers["cache-control"], "private, no-store");
  assert.equal(media.headers["content-type"], "video/mp4");
  assert.equal(media.body, bytes.toString());
  assert.deepEqual(reads, ["workspaces/" + workspaceId + "/owner-reference/apollo-11/film-" + sha256]);
  const partial = await app.inject({url:root + "/film",headers:{...headers,range:"bytes=2-4"}});
  assert.equal(partial.statusCode,206);
  assert.equal(partial.headers["content-range"],"bytes 2-4/7");
  assert.equal(partial.headers["accept-ranges"],"bytes");
  assert.deepEqual(partial.rawPayload,bytes.subarray(2,5));
  assert.equal((await app.inject({url:root + "/film",headers:{...headers,range:"bytes=10-"}})).statusCode,416);
  assert.equal(reads.length,2);
  storageVerified = false;
  const failed = await app.inject({ url:root + "/film", headers });
  assert.equal(failed.statusCode, 503);
  assert.doesNotMatch(failed.body, /storage detail|owner-reference/u);
  assert.equal(reads.length,3);
});

test("the operational cockpit exposes the private preview from the existing Videos view", () => {
  const script = /<script>([\s\S]+)<\/script>/u.exec(cockpitPage(true).html)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script));
  assert.match(script, /if \(view === "videos"\) await apolloReference\(\)/u);
  assert.match(script, /LOCAL_PREVIEW_IMPORTED/u);
  assert.match(script, /Supertonic 3 · F1/u);
  assert.match(script, /supertonic-f1-fr-v1/u);
  assert.match(script, /supertonicRuntimeEnabled/u);
  assert.match(script, /supertonicSelected \? inputs\.supertonicVoiceQualification : inputs\.voiceQualification/u);
  assert.match(script, /\/audio-master/u);
  assert.doesNotMatch(script, /owner-reference\/|generationKey/u);
});

test("the second storage read fails closed when the verified size drifts", async () => {
  const read = async (input: Buffer[]) => {
    const chunks: Buffer[] = [];
    for await (const chunk of boundedReferenceStream(Readable.from(input),bytes.length)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  };
  assert.deepEqual(await read([bytes.subarray(0,2),bytes.subarray(2)]),bytes);
  await assert.rejects(() => read([bytes.subarray(0,2)]),/ended before its verified size/u);
  await assert.rejects(() => read([bytes,Buffer.from("extra")]),/exceeds its verified size/u);
});

test("reference media manifests require the original assets and accept only allowlisted comparisons", () => {
  assert.equal(parseCockpitReferenceMedia(undefined), undefined);
  const comparison = { sha256, sizeBytes: bytes.length };
  assert.deepEqual(parseCockpitReferenceMedia(JSON.stringify({ ...manifest,
    assets:{...manifest.assets, "voice-pocket":comparison,"thumbnail-c":comparison},
  }))?.assets["voice-pocket"],comparison);
  assert.throws(() => parseCockpitReferenceMedia(JSON.stringify({ ...manifest,
    assets:{...manifest.assets, "different-voice":comparison},
  })));
  assert.throws(() => parseCockpitReferenceMedia(JSON.stringify({ ...manifest, extra:true })));
  assert.throws(() => parseCockpitReferenceMedia(JSON.stringify({ ...manifest, workspaceId:"another-scope" })));
  assert.throws(() => parseCockpitReferenceMedia(JSON.stringify({ ...manifest,
    assets:{...manifest.assets, film:{ sha256:"not-a-digest", sizeBytes:1 } },
  })));
  assert.throws(() => parseCockpitReferenceMedia(JSON.stringify({ ...manifest,
    assets:{...manifest.assets, "thumbnail-b":{ sha256, sizeBytes:Number.MAX_SAFE_INTEGER } },
  })));
  assert.throws(() => parseCockpitReferenceMedia(JSON.stringify({ ...manifest,
    assets:{...manifest.assets, film:{ sha256, sizeBytes:1, objectKey:"caller-controlled" } },
  })));
});
