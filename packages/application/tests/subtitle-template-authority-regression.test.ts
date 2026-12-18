import assert from "node:assert/strict";
import test from "node:test";

import {
  createSubtitleTrackV1,
  createTemplateVersionV1,
} from "@mediapilot/domain";

import { createCanonicalSubtitleBurnInput } from "./subtitle-burning-fixture.js";

test("accepts the exact published production TemplateVersion typography bindings", () => {
  const source = createCanonicalSubtitleBurnInput();
  const {
    schemaVersion: _schemaVersion,
    contentHash: _contentHash,
    ...templateInput
  } = source.templateVersion;

  const typographyByZone = {
    INTRO: "type-intro",
    BODY: "type-body",
    OUTRO: "type-outro",
  } as const;

  const templateVersion = createTemplateVersionV1({
    ...templateInput,
    zones: source.templateVersion.zones.map((zone) => ({
      ...zone,
      typographyId: typographyByZone[zone.name],
    })),
  });

  const track = createSubtitleTrackV1({
    scriptVersion: source.scriptVersion,
    narrativeTiming: source.narrativeTiming,
    templateVersion,
  });

  assert.equal(track.templateVersionId, templateVersion.templateVersionId);
  assert.equal(track.templateVersionHash, templateVersion.contentHash);
  assert(track.cues.length > 0);
});
