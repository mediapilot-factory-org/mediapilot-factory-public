import assert from "node:assert/strict";
import test from "node:test";

import {
  ApprovedScriptForAudioError,
  createApprovedScriptForAudio,
  createFindApprovedScriptForAudioInput,
  type ApprovedScriptForAudioReader,
} from "../../src/index.js";

const outputHash = "b".repeat(64);

test(
  "creates a canonical approved ScriptVersion read model",
  () => {
    const record =
      createApprovedScriptForAudio({
        id: "script-version-1",
        workspaceId: "workspace-1",
        language: "fr-FR",
        estimatedDurationMs: 555_000,
        outputHash,
        scriptText:
          "Une introduction.\n\nUne explication.",
        units: [
          {
            id: "unit-2",
            position: 2,
            unitType: "EXPLANATION",
            text: "Une explication.",
          },
          {
            id: "unit-1",
            position: 1,
            unitType: "INTRO",
            text: "Une introduction.",
          },
        ],
      });

    assert.equal(
      record.units[0]?.id,
      "unit-1",
    );

    assert.equal(
      record.units[1]?.id,
      "unit-2",
    );

    assert.equal(
      record.outputHash,
      outputHash,
    );

    assert.ok(
      Object.isFrozen(record),
    );

    assert.ok(
      Object.isFrozen(record.units),
    );

    assert.ok(
      Object.isFrozen(record.units[0]),
    );
  },
);

test(
  "creates a canonical Workspace-scoped lookup",
  () => {
    const input =
      createFindApprovedScriptForAudioInput({
        workspaceId: "workspace-1",
        scriptVersionId: "script-version-1",
      });

    assert.deepEqual(
      input,
      {
        workspaceId: "workspace-1",
        scriptVersionId: "script-version-1",
      },
    );

    assert.ok(
      Object.isFrozen(input),
    );
  },
);

test(
  "rejects non-contiguous Script unit positions",
  () => {
    assert.throws(
      () =>
        createApprovedScriptForAudio({
          id: "script-version-1",
          workspaceId: "workspace-1",
          language: "fr-FR",
          estimatedDurationMs: 555_000,
          outputHash,
          scriptText: "Texte approuvé.",
          units: [
            {
              id: "unit-2",
              position: 2,
              unitType: "INTRO",
              text: "Texte approuvé.",
            },
          ],
        }),
      (error: unknown) =>
        error instanceof
          ApprovedScriptForAudioError &&
        error.code ===
          "APPROVED_SCRIPT_FOR_AUDIO_INVALID",
    );
  },
);

test(
  "rejects an invalid output hash",
  () => {
    assert.throws(
      () =>
        createApprovedScriptForAudio({
          id: "script-version-1",
          workspaceId: "workspace-1",
          language: "fr-FR",
          estimatedDurationMs: 555_000,
          outputHash: "invalid",
          scriptText: "Texte approuvé.",
          units: [
            {
              id: "unit-1",
              position: 1,
              unitType: "INTRO",
              text: "Texte approuvé.",
            },
          ],
        }),
      (error: unknown) =>
        error instanceof
          ApprovedScriptForAudioError &&
        error.code ===
          "APPROVED_SCRIPT_FOR_AUDIO_INVALID",
    );
  },
);

test(
  "a provider-neutral reader can return the approved read model",
  async () => {
    const expected =
      createApprovedScriptForAudio({
        id: "script-version-1",
        workspaceId: "workspace-1",
        language: "fr-FR",
        estimatedDurationMs: 555_000,
        outputHash,
        scriptText: "Texte approuvé.",
        units: [
          {
            id: "unit-1",
            position: 1,
            unitType: "INTRO",
            text: "Texte approuvé.",
          },
        ],
      });

    const reader: ApprovedScriptForAudioReader = {
      async findApprovedById(input) {
        if (
          input.workspaceId !== "workspace-1" ||
          input.scriptVersionId !==
            "script-version-1"
        ) {
          return null;
        }

        return expected;
      },
    };

    const found =
      await reader.findApprovedById({
        workspaceId: "workspace-1",
        scriptVersionId: "script-version-1",
      });

    assert.strictEqual(
      found,
      expected,
    );

    const missing =
      await reader.findApprovedById({
        workspaceId: "workspace-1",
        scriptVersionId: "missing",
      });

    assert.equal(
      missing,
      null,
    );
  },
);
