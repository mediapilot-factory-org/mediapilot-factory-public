import { spawn } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { supertonicF1ModelV1, VoiceProviderError } from "@mediapilot/application";
import { supertonicF1VoiceSynthesisConfigV1, type SupertonicF1RenderInput, type SupertonicF1RenderOutput } from "./supertonic-f1-voice-provider.js";

export interface NativeSupertonicF1RunnerOptions {
  readonly pythonPath: string;
  readonly ffmpegPath: string;
  readonly modelDirectory: string;
}

const script = fileURLToPath(new URL("../../runtime/supertonic-f1.py", import.meta.url));
const nativeRate = supertonicF1ModelV1.nativeSampleRateHertz;
const outputRate = supertonicF1VoiceSynthesisConfigV1.sampleRateHertz;
const wavHeaderBytes = 44;
const maxNativePcmBytes = 64 * 1024 * 1024;
const maxWavBytes = 33 * 1024 * 1024;
const maxDiagnosticBytes = 65_536;
const timingPrefix = "MEDIAPILOT_SUPERTONIC_F1_V1 ";

interface ProcessOutput {
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly code: number | null;
}

function nativeError(code: string, message: string, classification: "TRANSIENT" | "PERMANENT" = "PERMANENT"): VoiceProviderError {
  return new VoiceProviderError({ classification, code, message });
}

function runBounded(
  executable: string, args: readonly string[], input: Buffer, maxBytes: number, timeoutMs: number,
): Promise<ProcessOutput> {
  return new Promise((resolveOutput, reject) => {
    const child = spawn(executable, args, {
      shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    });
    const audio: Buffer[] = [];
    const diagnostics: Buffer[] = [];
    let audioBytes = 0;
    let diagnosticsBytes = 0;
    let failure: VoiceProviderError | null = null;
    const stop = (error: VoiceProviderError) => {
      if (failure !== null) return;
      failure = error;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop(nativeError(
      "SUPERTONIC_NATIVE_TIMEOUT", "The local voice process exceeded its authorized deadline.", "TRANSIENT",
    )), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      audioBytes += chunk.length;
      if (audioBytes > maxBytes) {
        stop(nativeError("SUPERTONIC_AUDIO_TOO_LARGE", "The local voice process exceeded its PCM byte limit."));
      } else {
        audio.push(chunk);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      diagnosticsBytes += chunk.length;
      if (diagnosticsBytes > maxDiagnosticBytes) {
        stop(nativeError("SUPERTONIC_NATIVE_INVALID", "The local voice process exceeded its diagnostic byte limit."));
      } else {
        diagnostics.push(chunk);
      }
    });
    child.stdin.on("error", () => { /* An early child exit is handled below. */ });
    child.once("error", () => {
      clearTimeout(timer);
      reject(nativeError("SUPERTONIC_NATIVE_UNAVAILABLE", "The configured local voice executable could not be started."));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (failure !== null) reject(failure);
      else resolveOutput({ stdout: Buffer.concat(audio), stderr: Buffer.concat(diagnostics), code });
    });
    child.stdin.end(input);
  });
}

function toWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(wavHeaderBytes);
  header.write("RIFF", 0);
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(outputRate, 24);
  header.writeUInt32LE(outputRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function readStartSamples(output: ProcessOutput, units: number): readonly number[] {
  const records = output.stderr.toString("utf8").split(/\r?\n/u).filter((line) => line.startsWith(timingPrefix));
  if (records.length !== 1) {
    throw nativeError("SUPERTONIC_NATIVE_INVALID", "Supertonic F1 did not report a unique sample timing record.");
  }
  try {
    const samples: unknown = JSON.parse(records[0]!.slice(timingPrefix.length));
    if (!Array.isArray(samples) || samples.length !== units || samples[0] !== 0 || !samples.every((sample, index) =>
      typeof sample === "number" && Number.isSafeInteger(sample) && sample >= 0 && sample < output.stdout.length / 2 &&
      (index === 0 || sample > samples[index - 1]))) throw new Error("Unusable timing");
    return Object.freeze(samples.map((sample: number) => Math.round(sample * outputRate / nativeRate)));
  } catch {
    throw nativeError("SUPERTONIC_NATIVE_INVALID", "Supertonic F1 returned invalid native sample offsets.");
  }
}

export class NativeSupertonicF1Runner {
  public constructor(private readonly options: NativeSupertonicF1RunnerOptions) {
    for (const value of [options.pythonPath, options.ffmpegPath, options.modelDirectory]) {
      if (!isAbsolute(value) || resolve(value) !== value || /[\u0000-\u001f\u007f]/u.test(value)) {
        throw nativeError("SUPERTONIC_NATIVE_UNAVAILABLE", "Local voice resources require canonical absolute paths.");
      }
    }
  }

  public async render(input: SupertonicF1RenderInput): Promise<SupertonicF1RenderOutput> {
    if (!Number.isSafeInteger(input.maxAudioBytes) || input.maxAudioBytes < wavHeaderBytes + 2 ||
      !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 2_147_483_647) {
      throw nativeError("SUPERTONIC_NATIVE_INVALID", "Local synthesis limits are invalid.");
    }
    const maxOutputBytes = Math.min(input.maxAudioBytes, maxWavBytes) - wavHeaderBytes;
    const maxNativeBytes = Math.min(maxNativePcmBytes, 2 * Math.ceil(maxOutputBytes * nativeRate / (2 * outputRate)));
    const deadline = performance.now() + input.timeoutMs;
    const request = Buffer.from(JSON.stringify({ pin: supertonicF1ModelV1, units: input.units, maximumPcmBytes: maxNativeBytes }), "utf8");
    const native = await runBounded(this.options.pythonPath, ["-I", "-B", script, this.options.modelDirectory], request, maxNativeBytes, input.timeoutMs);
    if (native.code === 78) {
      throw nativeError("SUPERTONIC_RUNTIME_PIN_MISMATCH", "Sherpa-ONNX or an exact Supertonic F1 model asset failed verification.");
    }
    if (native.code === 75) {
      throw nativeError("SUPERTONIC_AUDIO_TOO_LARGE", "Supertonic F1 exceeded the authorized PCM byte limit.");
    }
    if (native.code !== 0 || native.stdout.length === 0 || native.stdout.length % 2 !== 0) {
      throw nativeError("SUPERTONIC_NATIVE_INVALID", "Supertonic F1 did not produce bounded PCM.");
    }

    const startSamples = readStartSamples(native, input.units.length);
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw nativeError("SUPERTONIC_NATIVE_TIMEOUT", "The local voice deadline elapsed before resampling.", "TRANSIENT");
    const converted = await runBounded(this.options.ffmpegPath, [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(nativeRate), "-ac", "1",
      "-i", "pipe:0", "-ar", String(outputRate), "-ac", "1", "-f", "s16le", "pipe:1",
    ], native.stdout, maxOutputBytes, remaining);
    if (converted.code !== 0 || converted.stdout.length === 0 || converted.stdout.length % 2 !== 0 ||
      startSamples.some((sample) => sample >= converted.stdout.length / 2)) {
      throw nativeError("SUPERTONIC_NATIVE_INVALID", "Supertonic F1 PCM could not be converted into the AudioMaster format.");
    }
    return Object.freeze({ wav: toWav(converted.stdout), startSamples });
  }
}
