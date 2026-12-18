import { VoiceProviderError, type VoiceProvider, type VoiceSynthesisRequest, type VoiceSynthesisResult } from "@mediapilot/application";
import type { PostgresNativeVoiceProviderRunRepository } from "@mediapilot/db";
import type { SupertonicVoiceCheckpoint } from "./supertonic-voice-checkpoint.js";

type NativeVoiceRecording = Pick<PostgresNativeVoiceProviderRunRepository, "start" | "finish">;

export class RecordedNativeVoiceProvider implements VoiceProvider {
  public constructor(private readonly voiceProvider: VoiceProvider, private readonly receipts: NativeVoiceRecording,
    private readonly scope: Parameters<NativeVoiceRecording["start"]>[0], private readonly provider: "PIPER" | "SUPERTONIC",
    private readonly checkpoint?: Pick<SupertonicVoiceCheckpoint, "write">) {}

  public async synthesize(request: VoiceSynthesisRequest): Promise<VoiceSynthesisResult> {
    let runId;
    try {
      runId = await this.receipts.start(this.scope, request);
    } catch (error) {
      if (error instanceof VoiceProviderError) throw error;
      throw new VoiceProviderError({ classification: "UNKNOWN_RESULT", code: this.provider + "_RECEIPT_START_UNCERTAIN",
        message: "The local voice has no certain receipt reservation and was not dispatched." });
    }
    let result: VoiceSynthesisResult;
    try {
      result = await this.voiceProvider.synthesize(request);
    } catch (error) {
      const failure = error instanceof VoiceProviderError ? error :
        new VoiceProviderError({ classification: "PERMANENT", code: this.provider + "_SYNTHESIS_FAILED", message: "Local voice synthesis failed." });
      await this.finish(runId, { error: failure });
      throw failure;
    }
    await this.finish(runId, { result });
    return result;
  }

  private async finish(runId: string, outcome: Parameters<NativeVoiceRecording["finish"]>[2]): Promise<void> {
    try {
      const observed = "result" in outcome && this.checkpoint
        ? { ...outcome, checkpoint: await this.checkpoint.write(runId, outcome.result) } : outcome;
      await this.receipts.finish(this.scope, runId, observed);
    } catch {
      throw new VoiceProviderError({ classification: "UNKNOWN_RESULT", code: this.provider + "_RECEIPT_FINISH_UNCERTAIN",
        message: "The local attempt must be reconciled before further synthesis." });
    }
  }
}

export class RecordedPiperVoiceProvider extends RecordedNativeVoiceProvider {
  public constructor(voiceProvider: VoiceProvider, receipts: NativeVoiceRecording, scope: Parameters<NativeVoiceRecording["start"]>[0]) {
    super(voiceProvider, receipts, scope, "PIPER");
  }
}
