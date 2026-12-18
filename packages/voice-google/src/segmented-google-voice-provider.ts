import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import {
  countGoogleSsmlBillableCharacters,
  createVoiceSynthesisRequest,
  createVoiceSynthesisResult,
  inspectPcmS16leWav,
  officialGoogleNeural2SsmlBillingPolicyV1,
  VoiceProviderError,
  type VoiceProvider,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
  type VoiceTimepoint,
} from "@mediapilot/application";

import {
  googleMaximumInputBytes,
  googleVoiceProviderName,
} from "./google-voice-provider.js";

const maximumTransportSegments = 64;
const transportTargetMaximumBytes = 4_800;
const speakOpen = "<speak>";
const speakClose = "</speak>";
const markTagExpression = /<mark name="[^"]+"\/>/gu;

interface PcmSegment {
  readonly data: Uint8Array;
  readonly sampleFrames: number;
  readonly durationMs: number;
}

function fail(
  classification:
    | "VALIDATION"
    | "UNKNOWN_RESULT",
  code: string,
  message: string,
): never {
  throw new VoiceProviderError({
    classification,
    code,
    message,
  });
}

function document(body: string): string {
  return `${speakOpen}${body}${speakClose}`;
}

function documentBytes(body: string): number {
  return Buffer.byteLength(document(body), "utf8");
}

/**
 * Splits the historical canonical AudioMaster SSML v2 only at ScriptUnit mark
 * boundaries. The logical SSML remains one immutable <speak> document; these
 * documents exist solely at the Google synchronous transport boundary.
 */
function splitCanonicalSsmlDocument(
  content: string,
): readonly string[] {
  if (
    !content.startsWith(speakOpen) ||
    !content.endsWith(speakClose)
  ) {
    return fail(
      "VALIDATION",
      "GOOGLE_TTS_SEGMENTATION_INVALID",
      "Segmented Google TTS requires one canonical speak document.",
    );
  }

  const inner = content.slice(
    speakOpen.length,
    -speakClose.length,
  );

  if (
    inner === "" ||
    inner.includes(speakOpen) ||
    inner.includes(speakClose)
  ) {
    return fail(
      "VALIDATION",
      "GOOGLE_TTS_SEGMENTATION_INVALID",
      "Canonical Google TTS SSML contains an invalid nested speak boundary.",
    );
  }

  if (
    Buffer.byteLength(content, "utf8") <=
    transportTargetMaximumBytes
  ) {
    return Object.freeze([content]);
  }

  const matches = [...inner.matchAll(markTagExpression)];
  if (
    matches.length === 0 ||
    matches[0]?.index !== 0 ||
    (inner.match(/<mark\b/gu)?.length ?? 0) !== matches.length
  ) {
    return fail(
      "VALIDATION",
      "GOOGLE_TTS_SEGMENTATION_INVALID",
      "Long canonical Google TTS SSML must expose exact ScriptUnit mark boundaries.",
    );
  }

  const blocks: string[] = [];
  for (let index = 0; index < matches.length; index += 1) {
    const start = matches[index]?.index;
    const end = matches[index + 1]?.index ?? inner.length;
    if (start === undefined || end <= start) {
      return fail(
        "VALIDATION",
        "GOOGLE_TTS_SEGMENTATION_INVALID",
        "Canonical Google TTS mark boundaries are ambiguous.",
      );
    }
    const block = inner.slice(start, end);
    if (
      !block.startsWith("<mark name=\"") ||
      documentBytes(block) > transportTargetMaximumBytes
    ) {
      return fail(
        "VALIDATION",
        "GOOGLE_TTS_INPUT_TOO_LARGE",
        "One canonical ScriptUnit SSML block exceeds the bounded synchronous transport size.",
      );
    }
    blocks.push(block);
  }

  if (blocks.join("") !== inner) {
    return fail(
      "VALIDATION",
      "GOOGLE_TTS_SEGMENTATION_INVALID",
      "Google TTS transport blocks do not reconstruct canonical logical SSML.",
    );
  }

  const documents: string[] = [];
  let body = "";

  const flush = (): void => {
    if (body === "") return;
    documents.push(document(body));
    body = "";
  };

  for (const block of blocks) {
    if (
      body !== "" &&
      documentBytes(`${body}${block}`) >
        transportTargetMaximumBytes
    ) {
      flush();
    }
    body += block;
  }
  flush();

  if (
    documents.length < 1 ||
    documents.length > maximumTransportSegments ||
    documents.some(
      (item) =>
        Buffer.byteLength(item, "utf8") >
        transportTargetMaximumBytes ||
        Buffer.byteLength(item, "utf8") >
        googleMaximumInputBytes,
    )
  ) {
    return fail(
      "VALIDATION",
      "GOOGLE_TTS_SEGMENTATION_INVALID",
      "Segmented Google TTS exceeded its bounded transport envelope.",
    );
  }

  const reconstructed = documents
    .map((item) =>
      item.slice(speakOpen.length, -speakClose.length)
    )
    .join("");

  if (reconstructed !== inner) {
    return fail(
      "VALIDATION",
      "GOOGLE_TTS_SEGMENTATION_INVALID",
      "Segmented Google TTS transport does not reconstruct the logical SSML input.",
    );
  }

  return Object.freeze(documents);
}

function fourCc(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

function pcmSegment(
  bytes: Uint8Array,
  sampleRateHertz: number,
): PcmSegment {
  const inspection = inspectPcmS16leWav({
    bytes,
    expectedSampleRateHertz: sampleRateHertz,
    expectedChannels: 1,
  });
  const copy = Uint8Array.from(bytes);
  const view = new DataView(
    copy.buffer,
    copy.byteOffset,
    copy.byteLength,
  );
  let offset = 12;

  while (offset + 8 <= copy.byteLength) {
    const chunkId = fourCc(view, offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadStart = offset + 8;
    const payloadEnd = payloadStart + chunkSize;

    if (payloadEnd > copy.byteLength) {
      break;
    }

    if (chunkId === "data") {
      return Object.freeze({
        data: copy.slice(payloadStart, payloadEnd),
        sampleFrames: inspection.sampleFrames,
        durationMs: inspection.durationMs,
      });
    }

    offset = payloadEnd + (chunkSize % 2);
  }

  return fail(
    "UNKNOWN_RESULT",
    "GOOGLE_TTS_SEGMENT_WAV_INVALID",
    "A Google TTS segment passed WAV inspection but exposed no PCM data chunk.",
  );
}

function createPcmWav(
  data: Uint8Array,
  sampleRateHertz: number,
): Uint8Array {
  const channels = 1;
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRateHertz * blockAlign;
  const output = Buffer.alloc(44 + data.byteLength);

  output.write("RIFF", 0, "ascii");
  output.writeUInt32LE(output.byteLength - 8, 4);
  output.write("WAVE", 8, "ascii");
  output.write("fmt ", 12, "ascii");
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(channels, 22);
  output.writeUInt32LE(sampleRateHertz, 24);
  output.writeUInt32LE(byteRate, 28);
  output.writeUInt16LE(blockAlign, 32);
  output.writeUInt16LE(bitsPerSample, 34);
  output.write("data", 36, "ascii");
  output.writeUInt32LE(data.byteLength, 40);
  Buffer.from(data).copy(output, 44);

  return new Uint8Array(output);
}

function segmentRequest(
  request: VoiceSynthesisRequest,
  content: string,
): VoiceSynthesisRequest {
  return createVoiceSynthesisRequest({
    input: {
      kind: "SSML",
      content,
    },
    config: request.config,
    limits: request.limits,
    trace: {
      ...request.trace,
      inputHash: createHash("sha256")
        .update(content, "utf8")
        .digest("hex"),
    },
  });
}

function aggregateSsmlResults(
  request: VoiceSynthesisRequest,
  segmentRequests: readonly VoiceSynthesisRequest[],
  results: readonly VoiceSynthesisResult[],
): VoiceSynthesisResult {
  if (
    segmentRequests.length !== results.length ||
    results.length < 1
  ) {
    return fail(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_SEGMENT_RESULT_INVALID",
      "Segmented Google TTS returned an incomplete physical result set.",
    );
  }

  const sampleRateHertz = request.config.sampleRateHertz;
  const pcm: PcmSegment[] = [];
  const rawTimepoints:
    Array<Readonly<{ markName: string; timeMs: number }>> = [];
  let precedingFrames = 0;
  let totalDataBytes = 0;

  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    const physicalRequest = segmentRequests[index];

    if (
      result === undefined ||
      physicalRequest === undefined ||
      result.metadata.provider !== googleVoiceProviderName ||
      result.audio.encoding !== "WAV_PCM_S16LE" ||
      result.audio.sampleRateHertz !== sampleRateHertz ||
      result.usage.inputCharacters !==
        physicalRequest.inputCharacters
    ) {
      return fail(
        "UNKNOWN_RESULT",
        "GOOGLE_TTS_SEGMENT_RESULT_INVALID",
        "A physical Google TTS segment result diverges from its logical transport authority.",
      );
    }

    const inspected = pcmSegment(
      result.audio.bytes,
      sampleRateHertz,
    );
    const offsetMs = Math.floor(
      precedingFrames * 1_000 /
        sampleRateHertz,
    );

    for (const timepoint of result.timepoints) {
      rawTimepoints.push(Object.freeze({
        markName: timepoint.markName,
        timeMs: offsetMs + timepoint.timeMs,
      }));
    }

    pcm.push(inspected);
    precedingFrames += inspected.sampleFrames;
    totalDataBytes += inspected.data.byteLength;
  }

  if (
    totalDataBytes < 1 ||
    totalDataBytes + 44 > request.limits.maxAudioBytes
  ) {
    return fail(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_AUDIO_TOO_LARGE",
      "The aggregated Google TTS PCM audio exceeded the logical AudioMaster byte limit.",
    );
  }

  const data = Buffer.alloc(totalDataBytes);
  let dataOffset = 0;
  for (const part of pcm) {
    Buffer.from(part.data).copy(data, dataOffset);
    dataOffset += part.data.byteLength;
  }

  const wav = createPcmWav(
    new Uint8Array(data),
    sampleRateHertz,
  );
  const finalInspection = inspectPcmS16leWav({
    bytes: wav,
    expectedSampleRateHertz: sampleRateHertz,
    expectedChannels: 1,
  });
  const timepoints: VoiceTimepoint[] = [];
  let previousTimeMs = -1;

  for (const raw of rawTimepoints) {
    const bounded = Math.min(
      finalInspection.durationMs,
      raw.timeMs,
    );
    const timeMs = Math.max(previousTimeMs, bounded);
    previousTimeMs = timeMs;
    timepoints.push(Object.freeze({
      markName: raw.markName,
      timeMs,
    }));
  }

  const billing = countGoogleSsmlBillableCharacters(
    request.input.content,
    officialGoogleNeural2SsmlBillingPolicyV1,
  );

  if (billing.inputCharacters !== request.inputCharacters) {
    return fail(
      "VALIDATION",
      "GOOGLE_TTS_SEGMENTATION_INVALID",
      "Logical segmented SSML character accounting diverges from the voice request.",
    );
  }

  return createVoiceSynthesisResult({
    request,
    audio: {
      bytes: wav,
      encoding: "WAV_PCM_S16LE",
      sampleRateHertz,
      durationMs: finalInspection.durationMs,
    },
    timepoints,
    usage: {
      inputCharacters: request.inputCharacters,
      billableCharacters: billing.billableCharacters,
    },
    metadata: {
      provider: googleVoiceProviderName,
    },
  });
}

/**
 * Production adapter for long-form canonical AudioMaster SSML v2.
 *
 * The surrounding TTS ProviderRun remains one durable D6 attempt. This adapter
 * performs a bounded sequence of Google synchronous requests without changing
 * the logical SSML/hash/generation identity, then returns one deterministic PCM
 * WAV result with rebased narrative marks and exact aggregate billing.
 */
export class SegmentedGoogleVoiceProvider implements VoiceProvider {
  public constructor(
    private readonly delegate: VoiceProvider,
  ) {}

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    if (request.input.kind !== "SSML") {
      return await this.delegate.synthesize(request);
    }

    const documents = splitCanonicalSsmlDocument(
      request.input.content,
    );
    const requests = documents.map((content) =>
      segmentRequest(request, content),
    );
    const results: VoiceSynthesisResult[] = [];

    for (const physicalRequest of requests) {
      results.push(
        await this.delegate.synthesize(
          physicalRequest,
        ),
      );
    }

    return aggregateSsmlResults(
      request,
      requests,
      results,
    );
  }
}
