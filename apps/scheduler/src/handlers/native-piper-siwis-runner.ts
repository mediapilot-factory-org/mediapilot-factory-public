import { spawn } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VoiceProviderError } from "@mediapilot/application";
import { piperSiwisModelV1, piperSiwisQualificationVoiceConfigV1, type PiperSiwisRenderInput, type PiperSiwisRenderOutput } from "./piper-siwis-voice-provider.js";

export interface NativePiperSiwisRunnerOptions {
  readonly pythonPath: string;
  readonly ffmpegPath: string;
  readonly modelDirectory: string;
}

interface ProcessOutput {
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly code: number | null;
}

const script = fileURLToPath(new URL("../../runtime/piper-siwis.py", import.meta.url));
const marker = "MEDIAPILOT_PIPER_V1 ";
const maximumAudioBytes = 64 * 1024 * 1024;
const maximumStderrBytes = 65_536;
const wavHeaderBytes = 44;
const workingRate = piperSiwisQualificationVoiceConfigV1.sampleRateHertz;
const nativeRate = piperSiwisModelV1.nativeSampleRateHertz;

function providerError(classification: "PERMANENT" | "TRANSIENT", code: string, message: string): VoiceProviderError {
  return new VoiceProviderError({ classification, code, message });
}

function runBounded(
  executable: string, args: readonly string[], input: Buffer, maxBytes: number, timeoutMs: number,
): Promise<ProcessOutput> {
  return new Promise((resolveOutput, reject) => {
    const child = spawn(executable, args, { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const diagnostics: Buffer[] = [];
    let outputBytes = 0;
    let stderrBytes = 0;
    let failure: VoiceProviderError | null = null;
    const stop = (error: VoiceProviderError) => {
      if (failure !== null) return;
      failure = error;
      child.kill("SIGKILL");
    };
    const timeout = setTimeout(() => stop(
      providerError("TRANSIENT", "PIPER_NATIVE_TIMEOUT", "Local Piper processing exceeded the authorized deadline."),
    ), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > maxBytes) {
        stop(providerError("PERMANENT", "PIPER_AUDIO_TOO_LARGE", "The local voice payload exceeds its byte limit."));
      } else {
        out.push(chunk);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maximumStderrBytes) {
        stop(providerError("PERMANENT", "PIPER_NATIVE_INVALID", "The local runtime exceeded its diagnostics limit."));
      } else {
        diagnostics.push(chunk);
      }
    });
    child.stdin.on("error", () => { /* An early child exit is handled below. */ });
    child.once("error", () => {
      clearTimeout(timeout);
      reject(providerError("PERMANENT", "PIPER_NATIVE_UNAVAILABLE", "The configured local voice executable could not be started."));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (failure !== null) reject(failure);
      else resolveOutput({ stdout: Buffer.concat(out), stderr: Buffer.concat(diagnostics), code });
    });
    child.stdin.end(input);
  });
}

function wavFromPcm(pcm: Buffer): Buffer {
  const header = Buffer.alloc(wavHeaderBytes);
  header.write("RIFF", 0);
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(workingRate, 24);
  header.writeUInt32LE(workingRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function readStartSamples(output: ProcessOutput): readonly number[] {
  const records = output.stderr.toString("utf8").split(/\r?\n/u).filter((line) => line.startsWith(marker));
  if (records.length !== 1) {
    throw providerError("PERMANENT", "PIPER_NATIVE_INVALID", "Piper did not report a unique sample timing record.");
  }
  try {
    const data: unknown = JSON.parse(records[0]!.slice(marker.length));
    if (!Array.isArray(data) || !data.every((value: unknown) =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < output.stdout.length / 2)) {
      throw new Error("Unusable timing");
    }
    return data.map((sample: number) => Math.round(sample * workingRate / nativeRate));
  } catch {
    throw providerError("PERMANENT", "PIPER_NATIVE_INVALID", "Piper returned invalid native sample offsets.");
  }
}

export class NativePiperSiwisRunner {
  public constructor(private readonly options: NativePiperSiwisRunnerOptions) {
    for (const value of [options.pythonPath, options.ffmpegPath, options.modelDirectory]) {
      if (!isAbsolute(value) || resolve(value) !== value || /[\u0000-\u001f\u007f]/u.test(value)) {
        throw providerError("PERMANENT", "PIPER_NATIVE_UNAVAILABLE", "Local voice resources require canonical absolute paths.");
      }
    }
  }

  public async render(input: PiperSiwisRenderInput): Promise<PiperSiwisRenderOutput> {
    const maxBytes = Math.min(input.maxAudioBytes, maximumAudioBytes) - wavHeaderBytes;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 2 || !Number.isSafeInteger(input.timeoutMs) ||
      input.timeoutMs < 1 || input.timeoutMs > 2_147_483_647) {
      throw providerError("PERMANENT", "PIPER_NATIVE_INVALID", "Local synthesis limits are invalid.");
    }

    const deadline = performance.now() + input.timeoutMs;
    const request = Buffer.from(JSON.stringify({
      pin: piperSiwisModelV1,
      units: input.units,
      maximumPcmBytes: maxBytes,
    }), "utf8");
    const native = await runBounded(this.options.pythonPath, ["-B", script, this.options.modelDirectory],
      request, maxBytes, input.timeoutMs);
    if (native.code === 78) {
      throw providerError("PERMANENT", "PIPER_RUNTIME_PIN_MISMATCH", "Piper or the exact model files do not match the pinned authority.");
    }
    if (native.code !== 0 || native.stdout.length === 0 || native.stdout.length % 2 !== 0) {
      throw providerError("PERMANENT", "PIPER_NATIVE_INVALID", "The local Piper runtime did not produce bounded PCM.");
    }
    const startSamples = readStartSamples(native);
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw providerError("TRANSIENT", "PIPER_NATIVE_TIMEOUT", "No time remains for PCM resampling.");
    const converted = await runBounded(this.options.ffmpegPath, [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(nativeRate), "-ac", "1",
      "-i", "pipe:0", "-ar", String(workingRate), "-ac", "1", "-f", "s16le", "pipe:1",
    ], native.stdout, maxBytes, remaining);
    if (converted.code !== 0 || converted.stdout.length === 0 || converted.stdout.length % 2 !== 0) {
      throw providerError("PERMANENT", "PIPER_NATIVE_INVALID", "Piper PCM could not be converted into the AudioMaster format.");
    }
    return Object.freeze({ wav: wavFromPcm(converted.stdout), startSamples: Object.freeze(startSamples) });
  }
}
