import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  createAiTechChannelDraftInput,
  copyChannelDraftInput,
  createChannelProvisioningPack,
  evaluateChannelActivation,
  parseChannelDraftInput,
  type ChannelProvisioningDraft,
  type ChannelActivationContext,
} from "../../src/channel-provisioning/channel-provisioning.js";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const profileId = "10000000-0000-4000-8000-000000000002";
const connectionId = "10000000-0000-4000-8000-000000000003";
const strategyVersionId = "10000000-0000-4000-8000-000000000004";
const templateVersionId = "10000000-0000-4000-8000-000000000005";
const publicationAttemptId = "10000000-0000-4000-8000-000000000006";
const youtubeId = "UC1111111111111111111111";

function draft(): ChannelProvisioningDraft {
  const input = createAiTechChannelDraftInput({ name: "Fixture channel", slug: "fixture-channel" });
  return { ...input, workspaceId, channelProfileId: profileId, version: 3, status: "DRAFT" };
}

test("IA/Tech preset keeps launch duration, cost and retention in the provisioning pack", () => {
  const source = draft();
  const pack = createChannelProvisioningPack(source);
  assert.deepEqual(pack.format, { minimumMinutes: 8, maximumMinutes: 12, aspectRatio: "16:9", height: 1080 });
  assert.deepEqual(pack.settings.budget, { currency: "USD", targetMinor: 10, maximumMinor: 15 });
  assert.deepEqual(pack.settings.retention, {
    publishedMediaDays: 7, retainedImagesDaysSinceLastUse: 90, unselectedResourcesDays: 7,
  });
  assert.deepEqual(pack.missing, ["description", "proposedHandle", "voiceProfileKey", "templateKey"]);
  assert.deepEqual(createChannelProvisioningPack(source), pack);
  const example = new URL("../../../../docs/fixtures/channel-provisioning.json", import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(example, "utf8")), pack);
  assert.equal(pack.profileVersion, 3);
  assert.equal(pack.steps[0]?.url, "https://www.youtube.com/create_channel");
});

test("copy chooses a new identity and exports only explicitly allowed editorial settings", () => {
  const base = draft();
  const original = {
    ...base,
    expectedYoutubeChannelId: youtubeId,
    proposedHandle: "@ancien",
    description: "Ancienne chaîne",
    connectionId,
    refreshToken: ["fixture", "private", "value"].join("-"),
    activationReceipt: { publicationAttemptId },
    settings: { ...base.settings, secret: "fixture-private-settings" },
  };
  const copied = copyChannelDraftInput(original, { name: "Nouvelle chaîne", slug: "nouvelle" });
  assert.equal(copied.name, "Nouvelle chaîne");
  assert.equal(copied.slug, "nouvelle");
  assert.equal(copied.proposedHandle, null);
  assert.equal(copied.description, null);
  assert.equal(copied.expectedYoutubeChannelId, null);
  assert.deepEqual(copied.settings, base.settings);
  assert.doesNotMatch(JSON.stringify(copied), /fixture-private|activationReceipt|connectionId|ancien/);

  const pack = createChannelProvisioningPack(original);
  assert.doesNotMatch(JSON.stringify(pack), /fixture-private|connectionId|activationReceipt|UC111/);
});

test("draft input rejects nested extra fields, paid fallback and invalid budget", () => {
  const value = createAiTechChannelDraftInput({ name: "IA", slug: "ia" });
  assert.throws(() => parseChannelDraftInput({ ...value, connectionId }), { code: "CHANNEL_PROVISIONING_INVALID" });
  assert.throws(() => parseChannelDraftInput({ ...value, settings: { ...value.settings, secret: "hidden" } }), {
    code: "CHANNEL_PROVISIONING_INVALID",
  });
  assert.throws(() => parseChannelDraftInput({
    ...value, settings: { ...value.settings, budget: { currency: "USD", targetMinor: 10, maximumMinor: 16 } },
  }), { code: "CHANNEL_PROVISIONING_INVALID" });
  assert.deepEqual(parseChannelDraftInput(value), value);
});

function activationFixture(): ChannelActivationContext {
  return {
    workspaceId, channelProfileId: profileId, profileVersion: 3, expectedYoutubeChannelId: youtubeId,
    strategyVersionId, templateVersionId,
    connection: {
      id: connectionId, workspaceId, channelProfileId: profileId, externalChannelId: youtubeId,
      status: "ACTIVE", canUpload: true, canEditMetadata: true,
    },
    test: {
      workspaceId, channelProfileId: profileId, profileVersion: 3, strategyVersionId, templateVersionId,
      platformConnectionId: connectionId, externalChannelId: youtubeId,
      publicationAttemptId, externalVideoId: "123456789ab",
      status: "CONFIRMED", visibility: "private",
    },
  };
}

test("activation requires scoped permission and an exact version-bound confirmed private attempt", () => {
  const input = activationFixture();
  assert.equal(evaluateChannelActivation(input), "ELIGIBLE");
  const connection = input.connection!;
  const proof = input.test!;
  const otherWorkspace = "10000000-0000-4000-8000-000000000007";
  assert.equal(evaluateChannelActivation({ ...input, connection: { ...connection, workspaceId: otherWorkspace } }),
    "EXPECTED_CHANNEL_NOT_CONNECTED");
  assert.equal(evaluateChannelActivation({ ...input, connection: { ...connection, canEditMetadata: false } }),
    "UPLOAD_PERMISSIONS_INSUFFICIENT");
  assert.equal(evaluateChannelActivation({ ...input, test: { ...proof, visibility: "unlisted" } }), "PRIVATE_TEST_REQUIRED");
  assert.equal(evaluateChannelActivation({ ...input, test: { ...proof, status: "UNKNOWN" } }), "PRIVATE_TEST_REQUIRED");
  assert.equal(evaluateChannelActivation({ ...input, test: { ...proof, strategyVersionId: otherWorkspace } }), "PRIVATE_TEST_REQUIRED");
  assert.equal(evaluateChannelActivation({ ...input, profileVersion: 4 }), "PRIVATE_TEST_REQUIRED");
  assert.equal(evaluateChannelActivation({ ...input, templateVersionId: null }), "PROFILE_VERSIONS_REQUIRED");
});
