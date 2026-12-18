import { createHash } from "node:crypto";

import type {
  ApprovedScriptForAudio,
  ApprovedScriptUnitForAudio,
} from "./approved-script-for-audio.reader.js";
import { AudioMasterError } from "./audio-master-errors.js";
import {
  createAudioMasterGenerationKey,
} from "./audio-master-identity.js";
import {
  rehydratePublishedVoiceConfigVersion,
  type PublishedVoiceConfigVersion,
} from "../voice/voice-config-version.js";

export const audioMasterSsmlBuilderVersion =
  "audio-master-ssml-v2";
export const narrativeTimingMarkVersion = "nt-mark-v1";

export interface PreparedAudioMasterSsmlUnit {
  readonly scriptUnitId: string;
  readonly position: number;
  readonly markName: string;
  readonly spokenCodePoints: number;
  readonly pauseAfterMs: number;
}

export interface BuildAudioMasterSsmlInput {
  readonly scriptVersion: ApprovedScriptForAudio;
  readonly voiceConfig: PublishedVoiceConfigVersion;
  readonly maxInputCharacters: number;
  readonly productionRunId?: string;
}

export interface PreparedAudioMasterSsml {
  readonly builderVersion:
    typeof audioMasterSsmlBuilderVersion;
  readonly inputKind: "SSML";
  readonly scriptVersionId: string;
  readonly scriptOutputHash: string;
  readonly voiceConfigVersion: string;
  readonly voiceConfigContentHash: string;
  readonly voiceProfileKey: string;
  readonly languageCode: string;
  readonly ssml: string;
  readonly ssmlHash: string;
  readonly inputCharacters: number;
  readonly generationKey: string;
  readonly unitCount: number;
  readonly units: readonly PreparedAudioMasterSsmlUnit[];
}

function fail(
  code: AudioMasterError["code"],
  message: string,
): never {
  throw new AudioMasterError(code, message);
}

function escapeXmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function escapeRegularExpression(value: string): string {
  return value.replace(
    /[.*+?^${}()|[\]\\]/gu,
    "\\$&",
  );
}

function compareOrdinal(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function createNarrativeTimingMarkName(
  input: Readonly<{
    scriptVersionId: string;
    scriptUnitId: string;
    position: number;
  }>,
): string {
  if (
    !Number.isSafeInteger(input.position) ||
    input.position < 1 ||
    input.position > 999_999
  ) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "Narrative timing mark position must be positive.",
    );
  }

  const digest = createHash("sha256")
    .update(narrativeTimingMarkVersion, "utf8")
    .update("\0", "utf8")
    .update(input.scriptVersionId, "utf8")
    .update("\0", "utf8")
    .update(input.scriptUnitId, "utf8")
    .update("\0", "utf8")
    .update(String(input.position), "utf8")
    .digest("hex")
    .slice(0, 16);

  return `nt-v1-p${String(input.position).padStart(6, "0")}-${digest}`;
}

function applyPronunciationDictionary(
  text: string,
  config: PublishedVoiceConfigVersion,
): string {
  const entries = [...config.pronunciationDictionary.entries]
    .sort((left, right) => {
      const length =
        [...right.term].length - [...left.term].length;
      return length !== 0
        ? length
        : compareOrdinal(left.term, right.term);
    });

  const replacements = new Map(
    entries.map((entry) => [
      entry.term.toLowerCase(),
      entry.spokenForm,
    ]),
  );

  const alternatives = entries
    .map((entry) => escapeRegularExpression(entry.term))
    .join("|");

  if (alternatives === "") {
    return text;
  }

  const expression = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`,
    "giu",
  );

  return text.replace(expression, (match) =>
    replacements.get(match.toLowerCase()) ?? match,
  );
}

function pauseAfterUnit(
  current: ApprovedScriptUnitForAudio,
  next: ApprovedScriptUnitForAudio,
  config: PublishedVoiceConfigVersion,
): number {
  if (current.unitType === "HOOK") {
    return config.pausePolicy.transitionMs;
  }

  if (next.unitType === "OUTRO") {
    return config.pausePolicy.conclusionMs;
  }

  return config.pausePolicy.standardMs;
}

function assertScriptStructure(
  script: ApprovedScriptForAudio,
): void {
  if (
    script.units.some(
      (unit, index) => unit.position !== index + 1,
    ) ||
    script.units.map((unit) => unit.text).join("\n\n") !==
      script.scriptText
  ) {
    fail(
      "AUDIO_MASTER_SCRIPT_DIVERGENCE",
      "Approved Script text and ordered units diverge.",
    );
  }

  const first = script.units[0];
  const last = script.units.at(-1);

  if (
    first?.unitType !== "HOOK" ||
    last?.unitType !== "OUTRO" ||
    script.units.slice(1, -1).some(
      (unit) =>
        unit.unitType !== "FACT" &&
        unit.unitType !== "EXPLANATION",
    )
  ) {
    fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "Approved Script units are not an Audio Master sequence.",
    );
  }
}

export function buildAudioMasterSsml(
  input: BuildAudioMasterSsmlInput,
): PreparedAudioMasterSsml {
  if (
    !Number.isSafeInteger(input.maxInputCharacters) ||
    input.maxInputCharacters < 1
  ) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "maxInputCharacters must be positive.",
    );
  }

  let voiceConfig: PublishedVoiceConfigVersion;

  try {
    voiceConfig =
      rehydratePublishedVoiceConfigVersion(
        input.voiceConfig,
      );
  } catch {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "VoiceConfigVersion must be a valid published authority.",
    );
  }

  if (
    input.scriptVersion.language !==
    voiceConfig.languageCode
  ) {
    return fail(
      "AUDIO_MASTER_INPUT_INVALID",
      "Script and voice languages must match.",
    );
  }

  if (
    voiceConfig.ssmlPolicy.allowExternalSsml ||
    !voiceConfig.ssmlPolicy.allowedElements.includes("speak") ||
    !voiceConfig.ssmlPolicy.allowedElements.includes("mark") ||
    !voiceConfig.ssmlPolicy.allowedElements.includes("break") ||
    !voiceConfig.ssmlPolicy.allowedAttributes.mark.includes(
      "name",
    ) ||
    !voiceConfig.ssmlPolicy.allowedAttributes.break.includes(
      "time",
    )
  ) {
    return fail(
      "AUDIO_MASTER_SSML_POLICY_INVALID",
      "VoiceConfigVersion does not authorize canonical SSML.",
    );
  }

  assertScriptStructure(input.scriptVersion);

  const fragments = ["<speak>"];
  const units: PreparedAudioMasterSsmlUnit[] = [];

  for (
    let index = 0;
    index < input.scriptVersion.units.length;
    index += 1
  ) {
    const unit = input.scriptVersion.units[index];

    if (unit === undefined) {
      return fail(
        "AUDIO_MASTER_INPUT_INVALID",
        "Approved Script unit is missing.",
      );
    }

    const markName = createNarrativeTimingMarkName({
      scriptVersionId: input.scriptVersion.id,
      scriptUnitId: unit.id,
      position: unit.position,
    });
    const spokenText = applyPronunciationDictionary(
      unit.text,
      voiceConfig,
    );
    fragments.push(`<mark name="${markName}"/>`);
    fragments.push(escapeXmlText(spokenText));

    const next = input.scriptVersion.units[index + 1];
    let pauseAfterMs = 0;

    if (next !== undefined) {
      const pauseMs = pauseAfterUnit(
        unit,
        next,
        voiceConfig,
      );
      pauseAfterMs = pauseMs;

      if (
        pauseMs < 1 ||
        pauseMs > voiceConfig.pausePolicy.maximumMs ||
        pauseMs >
          voiceConfig.ssmlPolicy.maximumBreakMs
      ) {
        return fail(
          "AUDIO_MASTER_SSML_POLICY_INVALID",
          "Generated pause exceeds the published policy.",
        );
      }

      fragments.push(`<break time="${pauseMs}ms"/>`);
    }

    units.push(Object.freeze({
      scriptUnitId: unit.id,
      position: unit.position,
      markName,
      spokenCodePoints: [...spokenText].length,
      pauseAfterMs,
    }));
  }

  fragments.push("</speak>");
  const ssml = fragments.join("");
  const inputCharacters = [...ssml].length;

  if (inputCharacters > input.maxInputCharacters) {
    return fail(
      "AUDIO_MASTER_INPUT_TOO_LONG",
      "Canonical SSML exceeds maxInputCharacters.",
    );
  }

  const ssmlHash = createHash("sha256")
    .update(ssml, "utf8")
    .digest("hex");

  return Object.freeze({
    builderVersion: audioMasterSsmlBuilderVersion,
    inputKind: "SSML",
    scriptVersionId: input.scriptVersion.id,
    scriptOutputHash: input.scriptVersion.outputHash,
    voiceConfigVersion: voiceConfig.version,
    voiceConfigContentHash: voiceConfig.contentHash,
    voiceProfileKey: voiceConfig.profileKey,
    languageCode: voiceConfig.languageCode,
    ssml,
    ssmlHash,
    inputCharacters,
    generationKey: createAudioMasterGenerationKey({
      scriptVersionId: input.scriptVersion.id,
      voiceConfigVersion: voiceConfig.version,
      ssmlHash,
      ...(input.productionRunId === undefined ? {} : {productionRunId:input.productionRunId}),
    }),
    unitCount: input.scriptVersion.units.length,
    units: Object.freeze(units),
  });
}
