import type { VideoProcessExecution } from "./ffmpeg-segment-renderer.js";
import { verifyVideoFfmpegRuntimeProofOutput, videoFfmpegRuntimeProofOutputs } from "./video-ffmpeg-runtime.js";

export interface AttestVideoFfmpegRuntimeV1Input {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maximumCapturedOutputBytes: number;
  readonly signal?: AbortSignal;
  readonly execute: (input: Readonly<{ readonly executable: string; readonly arguments: readonly string[]; readonly cwd: string; readonly timeoutMs: number; readonly maximumCapturedOutputBytes: number; readonly signal?: AbortSignal }>) => Promise<VideoProcessExecution>;
}

/** Executes and verifies every published S9-001 runtime fingerprint against the actual binaries. */
export async function attestVideoFfmpegRuntimeV1(input: AttestVideoFfmpegRuntimeV1Input): Promise<void> {
  for (const expected of videoFfmpegRuntimeProofOutputs) {
    const executable = expected.executable === "ffmpeg" ? input.ffmpegPath : input.ffprobePath;
    const execution = await input.execute({ executable, arguments: expected.arguments, cwd: input.cwd, timeoutMs: input.timeoutMs, maximumCapturedOutputBytes: input.maximumCapturedOutputBytes, ...(input.signal === undefined ? {} : { signal: input.signal }) });
    if (execution.exitCode !== 0) throw new Error(`FFmpeg runtime proof command exited unsuccessfully: ${expected.name}`);
    verifyVideoFfmpegRuntimeProofOutput(expected.name, execution.stdout);
  }
}
