import { Readable } from "node:stream";
import {
  createProductionObjectStoragePutIfAbsentRequest, createVoiceSynthesisResult, inspectPcmS16leWav,
  type ProductionObjectStorage, type VoiceSynthesisRequest, type VoiceSynthesisResult,
} from "@mediapilot/application";
import type { PostgresNativeVoiceProviderRunRepository } from "@mediapilot/db";

type Receipts = Pick<PostgresNativeVoiceProviderRunRepository, "readSupertonicCheckpoint">;
type Scope = Parameters<Receipts["readSupertonicCheckpoint"]>[0];
const retryableReadCodes = new Set(["S3_PROVIDER_REJECTED", "ECONNRESET", "ETIMEDOUT", "ERR_STREAM_PREMATURE_CLOSE"]);

export class SupertonicVoiceCheckpoint {
  public constructor(
    private readonly storage: Pick<ProductionObjectStorage, "putIfAbsent" | "download">,
    private readonly receipts: Receipts,
    private readonly scope: Scope,
  ) {}

  private objectKey(receiptId: string): string {
    return `workspaces/${this.scope.workspaceId}/productions/${this.scope.productionRunId}/native-voice-checkpoints/${receiptId}.wav`;
  }

  public async write(receiptId: string, result: VoiceSynthesisResult) {
    const wave = inspectPcmS16leWav({ bytes: result.audio.bytes, expectedSampleRateHertz: 24_000, expectedChannels: 1 });
    if (result.metadata.provider !== "SUPERTONIC" || result.metadata.providerRequestId !== undefined ||
        result.usage.billableCharacters !== 0 || result.timepoints.length < 1 || result.timepoints.length > 200 ||
        wave.sizeBytes > 33 * 1024 * 1024) throw new Error("The native voice checkpoint is incompatible with its receipt.");
    const objectKey = this.objectKey(receiptId);
    const operation = await this.storage.putIfAbsent(createProductionObjectStoragePutIfAbsentRequest({
      objectKey, mimeType: "audio/wav", body: Readable.from([result.audio.bytes]), sizeBytes: wave.sizeBytes,
      sha256: wave.sha256, metadata: { "artifact-id":receiptId,"generation-key":receiptId,sha256:wave.sha256 },
    }));
    const object = operation.object;
    if (object.objectKey !== objectKey || object.mimeType !== "audio/wav" || object.sha256 !== wave.sha256 ||
        object.sizeBytes !== wave.sizeBytes || object.metadata["artifact-id"] !== receiptId ||
        object.metadata["generation-key"] !== receiptId) throw new Error("The stored native voice checkpoint diverges.");
    return { objectKey, sizeBytes:wave.sizeBytes, sha256:wave.sha256 };
  }

  public async read(receiptId: string, request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
    const expected = await this.receipts.readSupertonicCheckpoint(this.scope, receiptId, request);
    if (!expected || expected.objectKey !== this.objectKey(receiptId) || !/^[0-9a-f]{64}$/u.test(expected.sha256) ||
        !Number.isSafeInteger(expected.sizeBytes) || expected.sizeBytes < 45 ||
        expected.sizeBytes > Math.min(request.limits.maxAudioBytes, 33 * 1024 * 1024)) {
      throw new Error("No exact native voice checkpoint is available.");
    }
    const bytes = await this.downloadBytes(expected.objectKey, expected.sizeBytes).catch(error => {
      if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "string" ||
          !retryableReadCodes.has(error.code)) throw error;
      return this.downloadBytes(expected.objectKey, expected.sizeBytes);
    });
    const wave = inspectPcmS16leWav({ bytes, expectedSampleRateHertz: request.config.sampleRateHertz, expectedChannels: 1 });
    if (wave.sha256 !== expected.sha256) throw new Error("The native voice checkpoint bytes diverge from their durable receipt.");
    if (wave.durationMs !== expected.durationMs) throw new Error("The native voice checkpoint duration diverges.");
    return createVoiceSynthesisResult({
      request, audio: { bytes, encoding:"WAV_PCM_S16LE", sampleRateHertz:wave.sampleRateHertz, durationMs:wave.durationMs },
      timepoints:expected.timepoints, usage:{inputCharacters:request.inputCharacters,billableCharacters:0}, metadata:{provider:"SUPERTONIC"},
    });
  }

  private async downloadBytes(objectKey: string, sizeBytes: number): Promise<Buffer> {
    const stream = await this.storage.download(objectKey);
    const bytes = Buffer.alloc(sizeBytes);
    let size = 0;
    for await (const chunk of stream) {
      if (!Buffer.isBuffer(chunk) || chunk.length > bytes.length - size) throw new Error("The native voice checkpoint exceeds its receipt.");
      chunk.copy(bytes, size);
      size += chunk.length;
    }
    if (size !== sizeBytes) {
      throw new Error("The native voice checkpoint bytes diverge from their durable receipt.");
    }
    return bytes;
  }
}
