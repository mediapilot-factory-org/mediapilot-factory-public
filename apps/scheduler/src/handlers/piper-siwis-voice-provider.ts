import { createHash } from "node:crypto";
import {
  createVoiceSynthesisResult, inspectPcmS16leWav, VoiceProviderError,
  piperSiwisAudioMasterVoiceConfigV1, toVoiceSynthesisConfig,
  type VoiceProvider, type VoiceProviderErrorClassification, type VoiceSynthesisConfig,
  type VoiceSynthesisRequest, type VoiceSynthesisResult,
} from "@mediapilot/application";

export { piperSiwisModelV1 } from "@mediapilot/application";

export const piperSiwisQualificationVoiceConfigV1 = toVoiceSynthesisConfig(piperSiwisAudioMasterVoiceConfigV1);

export interface PiperSiwisUnit {
  readonly markName: string;
  readonly text: string;
  readonly pauseAfterMs: number;
}

export interface PiperSiwisRenderInput {
  readonly units: readonly PiperSiwisUnit[];
  readonly maxAudioBytes: number;
  readonly timeoutMs: number;
}

export interface PiperSiwisRenderOutput {
  readonly wav: Uint8Array;
  readonly startSamples: readonly number[];
}

interface PiperSiwisQualification {
  readonly productionRunId: string;
  readonly use: "INTERNAL_QUALIFICATION";
}

export interface PiperSiwisVoiceProviderOptions {
  readonly qualification: (productionRunId: string) => Promise<PiperSiwisQualification | null>;
  readonly render: (input: PiperSiwisRenderInput) => Promise<PiperSiwisRenderOutput>;
}

const xmlEntities: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const maxSsmlCodePoints = 40_000;
const maxUnits = 200;

function failure(classification: VoiceProviderErrorClassification, code: string, message: string): never {
  throw new VoiceProviderError({ classification, code, message });
}

function invalidSsml(): never {
  return failure("VALIDATION", "PIPER_SSML_INVALID", "Piper requires canonical SSML marks, narration and pauses.");
}

function parseCanonicalUnits(ssml: string): readonly PiperSiwisUnit[] {
  if (!ssml.startsWith("<speak>") || !ssml.endsWith("</speak>")) return invalidSsml();
  const body = ssml.slice("<speak>".length, -"</speak>".length);
  const matches = /<mark name="([A-Za-z0-9._:-]{1,128})"\/>([^<]+)(?:<break time="([1-9]\d{0,3})ms"\/>)?/uy;
  const seen = new Set<string>();
  const units: PiperSiwisUnit[] = [];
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

export class PiperSiwisVoiceProvider implements VoiceProvider {
  public constructor(private readonly options: PiperSiwisVoiceProviderOptions) {}

  public async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
    const config = piperSiwisQualificationVoiceConfigV1;
    const validConfig = (Object.keys(config) as Array<keyof VoiceSynthesisConfig>)
      .every((key) => request.config[key] === config[key]);
    if (!validConfig || request.trace.voiceConfigVersion !== config.version ||
      request.trace.operationName !== "media.generate_voice") {
      return failure("VALIDATION", "PIPER_VOICE_CONFIG_INVALID", "Piper requires its pinned qualification voice profile.");
    }

    const { productionRunId } = request.trace;
    if (!productionRunId) return this.rejectQualification();
    let rights: PiperSiwisQualification | null;
    try {
      rights = await this.options.qualification(productionRunId);
    } catch {
      return failure("TRANSIENT", "PIPER_QUALIFICATION_UNAVAILABLE", "Piper qualification authority could not be read.");
    }
    if (rights?.use !== "INTERNAL_QUALIFICATION" || rights.productionRunId !== productionRunId) {
      return this.rejectQualification();
    }

    if (request.input.kind !== "SSML" || request.input.content.length > maxSsmlCodePoints * 2 ||
      request.inputCharacters > Math.min(maxSsmlCodePoints, request.limits.maxInputCharacters) ||
      [...request.input.content].length !== request.inputCharacters ||
      createHash("sha256").update(request.input.content, "utf8").digest("hex") !== request.trace.inputHash) return invalidSsml();
    const units = parseCanonicalUnits(request.input.content);
    let output: PiperSiwisRenderOutput;
    try {
      output = await this.options.render({ units, maxAudioBytes: request.limits.maxAudioBytes, timeoutMs: request.limits.timeoutMs });
    } catch (error) {
      if (error instanceof VoiceProviderError) throw error;
      return failure("TRANSIENT", "PIPER_SYNTHESIS_FAILED", "The local Piper runtime could not synthesize the request.");
    }

    try {
      const wav = inspectPcmS16leWav({ bytes: output.wav, expectedSampleRateHertz: config.sampleRateHertz, expectedChannels: 1 });
      if (output.wav.byteLength > request.limits.maxAudioBytes || output.startSamples.length !== units.length ||
        output.startSamples[0] !== 0 || !output.startSamples.every((sample, index) =>
          Number.isSafeInteger(sample) && sample >= 0 && sample < wav.sampleFrames &&
          (index === 0 || sample > (output.startSamples[index - 1] ?? -1)))) {
        return failure("PERMANENT", "PIPER_AUDIO_INVALID", "Piper returned divergent WAV or sample timing evidence.");
      }
      return createVoiceSynthesisResult({
        request,
        audio: { bytes: output.wav, encoding: config.audioEncoding, sampleRateHertz: wav.sampleRateHertz, durationMs: wav.durationMs },
        timepoints: units.map(({ markName }, index) => ({
          markName, timeMs: Math.round(output.startSamples[index]! * 1_000 / wav.sampleRateHertz),
        })),
        usage: { inputCharacters: request.inputCharacters, billableCharacters: 0 },
        metadata: { provider: "PIPER" },
      });
    } catch (error) {
      if (error instanceof VoiceProviderError) throw error;
      return failure("PERMANENT", "PIPER_AUDIO_INVALID", "Piper returned invalid PCM or timing evidence.");
    }
  }

  private rejectQualification(): never {
    return failure("AUTH", "PIPER_QUALIFICATION_REQUIRED", "Piper Siwis requires internal qualification authority for the exact production.");
  }
}
