import { createHash } from "node:crypto";
import {
  createVoiceSynthesisResult, inspectPcmS16leWav, supertonicF1AudioMasterVoiceConfigV1, toVoiceSynthesisConfig,
  VoiceProviderError, type VoiceProvider, type VoiceProviderErrorClassification, type VoiceSynthesisConfig,
  type VoiceSynthesisRequest, type VoiceSynthesisResult,
} from "@mediapilot/application";

export const supertonicF1VoiceSynthesisConfigV1 = toVoiceSynthesisConfig(supertonicF1AudioMasterVoiceConfigV1);

export interface SupertonicF1Unit {
  readonly markName: string;
  readonly text: string;
  readonly pauseAfterMs: number;
}

export interface SupertonicF1RenderInput {
  readonly units: readonly SupertonicF1Unit[];
  readonly maxAudioBytes: number;
  readonly timeoutMs: number;
}

export interface SupertonicF1RenderOutput {
  readonly wav: Uint8Array;
  readonly startSamples: readonly number[];
}

export interface SupertonicF1VoiceProviderOptions {
  readonly authorize: (request: VoiceSynthesisRequest) => Promise<boolean>;
  readonly render: (input: SupertonicF1RenderInput) => Promise<SupertonicF1RenderOutput>;
}

const maxSsmlCodePoints = 40_000;
const maxUnits = 200;
const xmlEntities: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function failure(classification: VoiceProviderErrorClassification, code: string, message: string): never {
  throw new VoiceProviderError({ classification, code, message });
}

function invalidSsml(): never {
  return failure("VALIDATION", "SUPERTONIC_SSML_INVALID", "Supertonic F1 requires canonical SSML marks, narration and pauses.");
}

function parseCanonicalUnits(ssml: string): readonly SupertonicF1Unit[] {
  if (!ssml.startsWith("<speak>") || !ssml.endsWith("</speak>")) return invalidSsml();
  const body = ssml.slice("<speak>".length, -"</speak>".length);
  const matches = /<mark name="([A-Za-z0-9._:-]{1,128})"\/>([^<]+)(?:<break time="([1-9]\d{0,3})ms"\/>)?/uy;
  const seen = new Set<string>();
  const units: SupertonicF1Unit[] = [];
  let cursor = 0;
  while (cursor < body.length) {
    matches.lastIndex = cursor;
    const match = matches.exec(body);
    if (!match || units.length === maxUnits) return invalidSsml();
    const [, markName, escapedText, pause] = match;
    if (markName === undefined || escapedText === undefined || seen.has(markName) ||
      /[&](?!amp;|lt;|gt;|quot;|apos;)|[>"'\u0000-\u001f\u007f]/u.test(escapedText)) return invalidSsml();
    const text = escapedText.replace(/&(amp|lt|gt|quot|apos);/gu, (_entity, name: string) => xmlEntities[name] ?? "").trim();
    const pauseAfterMs = pause === undefined ? 0 : Number(pause);
    cursor = matches.lastIndex;
    if (text.length === 0 || pauseAfterMs > 1_000 || (pause === undefined) !== (cursor === body.length)) return invalidSsml();
    seen.add(markName);
    units.push(Object.freeze({ markName, text, pauseAfterMs }));
  }
  if (units.length === 0) return invalidSsml();
  return Object.freeze(units);
}

export class SupertonicF1VoiceProvider implements VoiceProvider {
  public constructor(private readonly options: SupertonicF1VoiceProviderOptions) {}

  public async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
    const config = supertonicF1VoiceSynthesisConfigV1;
    if (!(Object.keys(config) as Array<keyof VoiceSynthesisConfig>).every((key) => request.config[key] === config[key]) ||
      request.trace.voiceConfigVersion !== config.version || request.trace.operationName !== "media.generate_voice") {
      return failure("VALIDATION", "SUPERTONIC_VOICE_CONFIG_INVALID", "Supertonic F1 requires its pinned production voice profile.");
    }

    const content = request.input.content;
    if (request.input.kind !== "SSML" || content.length > maxSsmlCodePoints * 2 ||
      request.inputCharacters > Math.min(maxSsmlCodePoints, request.limits.maxInputCharacters) ||
      [...content].length !== request.inputCharacters ||
      createHash("sha256").update(content, "utf8").digest("hex") !== request.trace.inputHash) return invalidSsml();
    const units = parseCanonicalUnits(content);

    let authorized: boolean;
    try {
      authorized = Boolean(request.trace.productionRunId) && await this.options.authorize(request);
    } catch (error) {
      if (error instanceof VoiceProviderError) throw error;
      return failure("TRANSIENT", "SUPERTONIC_AUTHORITY_UNAVAILABLE", "Supertonic F1 could not verify the production authority.");
    }
    if (authorized !== true) {
      return failure("AUTH", "SUPERTONIC_AUTHORITY_REQUIRED", "Supertonic F1 requires voice authority for the exact production.");
    }

    let output: SupertonicF1RenderOutput;
    try {
      output = await this.options.render({ units, maxAudioBytes: request.limits.maxAudioBytes, timeoutMs: request.limits.timeoutMs });
    } catch (error) {
      if (error instanceof VoiceProviderError) throw error;
      return failure("TRANSIENT", "SUPERTONIC_SYNTHESIS_FAILED", "The local Supertonic F1 runtime could not synthesize the request.");
    }

    try {
      const wav = inspectPcmS16leWav({ bytes: output.wav, expectedSampleRateHertz: config.sampleRateHertz, expectedChannels: 1 });
      if (output.wav.byteLength > request.limits.maxAudioBytes || output.startSamples.length !== units.length ||
        output.startSamples[0] !== 0 || !output.startSamples.every((sample, index) =>
          Number.isSafeInteger(sample) && sample >= 0 && sample < wav.sampleFrames &&
          (index === 0 || sample > (output.startSamples[index - 1] ?? -1)))) {
        return failure("PERMANENT", "SUPERTONIC_AUDIO_INVALID", "Supertonic F1 returned divergent audio timing evidence.");
      }
      return createVoiceSynthesisResult({
        request,
        audio: { bytes: output.wav, encoding: config.audioEncoding, sampleRateHertz: wav.sampleRateHertz, durationMs: wav.durationMs },
        timepoints: units.map(({ markName }, index) => ({
          markName, timeMs: Math.round(output.startSamples[index]! * 1_000 / wav.sampleRateHertz),
        })),
        usage: { inputCharacters: request.inputCharacters, billableCharacters: 0 },
        metadata: { provider: "SUPERTONIC" },
      });
    } catch (error) {
      if (error instanceof VoiceProviderError) throw error;
      return failure("PERMANENT", "SUPERTONIC_AUDIO_INVALID", "Supertonic F1 returned invalid PCM or timing evidence.");
    }
  }
}
