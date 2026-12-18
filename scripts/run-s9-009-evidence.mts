import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUTPUT = path.join(ROOT, "docs/evidence/s9-009");
const rawDirectory = await mkdtemp(path.join(tmpdir(), "mpf-s9-009-results-"));
const command = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

async function run(argumentsValue: readonly string[], environment: NodeJS.ProcessEnv): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, [...argumentsValue], { cwd: ROOT, env: environment, stdio: "inherit", shell: process.platform === "win32" });
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0 ? resolvePromise() : reject(new Error(`Command failed (${String(code ?? signal)}): pnpm ${argumentsValue.join(" ")}`)));
  });
}

async function runTsx(packageDirectory: string, argumentsValue: readonly string[], environment: NodeJS.ProcessEnv): Promise<void> {
  const executable = path.join(ROOT, packageDirectory, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(executable, [...argumentsValue], { cwd: path.join(ROOT, packageDirectory), env: environment, stdio: "inherit", shell: process.platform === "win32" });
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0 ? resolvePromise() : reject(new Error(`Command failed (${String(code ?? signal)}): ${executable} ${argumentsValue.join(" ")}`)));
  });
}

async function snapshot(): Promise<Readonly<Record<string, string>>> {
  const values: Record<string, string> = {};
  for (const name of (await readdir(OUTPUT)).sort()) values[name] = createHash("sha256").update(await readFile(path.join(OUTPUT, name))).digest("hex");
  return values;
}

const environment = {
  ...process.env,
  S9_009_RAW_RESULTS_DIR: rawDirectory,
  MEDIAPILOT_VIDEO_REAL_TESTS: "1",
  MEDIAPILOT_AUDIO_REAL_TESTS: "1",
  MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT: "1",
};

try {
  await run(["--filter", "@mediapilot/domain", "build"], environment);
  await run(["--filter", "@mediapilot/application", "build"], environment);
  await runTsx("packages/application", ["--test", "tests/segment-cache.test.ts", "tests/subtitle-burning.test.ts", "tests/audio-mixing-review.test.ts", "tests/artifact-manifest.test.ts", "tests/render-scratch-garbage-collector.test.ts"], environment);
  await runTsx("packages/video-ffmpeg", ["--test", "--test-concurrency=1", "ffmpeg-segment-renderer.smoke.test.ts", "ffmpeg-video-concatenator.smoke.test.ts", "ffmpeg-audio-mixer.smoke.test.ts", "ffmpeg-subtitle-burner.smoke.test.ts", "ffprobe-quality-inspector.smoke.test.ts"], environment);
  await run(["--filter", "@mediapilot/domain", "evidence:s9-009:generate"], environment);
  const first = await snapshot();
  await run(["--filter", "@mediapilot/domain", "evidence:s9-009:generate"], environment);
  const second = await snapshot();
  if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error("Two S9-009 corpus generations are not byte-identical.");
  process.stdout.write(`S9-009 R2 corpus generated twice byte-identically: ${JSON.stringify({ files: Object.keys(second).length, rawResults: (await readdir(rawDirectory)).length })}\n`);
} finally {
  await rm(rawDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
