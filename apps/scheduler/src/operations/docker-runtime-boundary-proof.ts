import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { getuid } from "node:process";
import { fileURLToPath } from "node:url";

import {
  PinnedVideoFfmpegDockerRunner,
  videoFfmpegDockerContainerNamePrefixes,
  videoFfmpegOciImage,
} from "@mediapilot/video-ffmpeg";

const boundedOutputBytes = 65_536;

async function docker(arguments_: readonly string[], cwd: string): Promise<string> {
  return await new Promise<string>((resolvePromise, reject) => {
    execFile("docker", [...arguments_], {
      cwd,
      timeout: 30_000,
      maxBuffer: boundedOutputBytes,
      env: process.env,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`Docker runtime boundary command failed: ${stderr.trim() || error.message}`));
        return;
      }
      resolvePromise(stdout);
    });
  });
}

export interface DockerRuntimeBoundaryProof {
  readonly uid: number;
  readonly dockerHost: string;
  readonly scratchRoot: string;
  readonly image: string;
  readonly outputBytes: number;
  readonly ffprobeObject: string;
}

export async function checkProductionDockerRuntimeBoundary(
  dockerHost: string,
  scratchRoot: string,
): Promise<void> {
  const uid = getuid?.();
  if (uid === undefined || uid === 0) {
    throw new Error("The production Scheduler Docker boundary must run as a non-root UID.");
  }
  if (dockerHost !== "unix:///var/run/docker.sock" || process.env.DOCKER_HOST !== dockerHost) {
    throw new Error("The production Scheduler requires the explicitly mounted Docker socket authority.");
  }
  const socket = await stat("/var/run/docker.sock");
  if (!socket.isSocket()) throw new Error("The declared production Docker socket is unavailable.");
  if (resolve(scratchRoot) !== scratchRoot) {
    throw new Error("The production media scratch root must be canonical and absolute.");
  }
  const canonicalRoot = await realpath(scratchRoot);
  const rootStat = await stat(canonicalRoot);
  if (canonicalRoot !== scratchRoot || !rootStat.isDirectory()) {
    throw new Error("The production media scratch root is not the exact shared directory.");
  }
  await docker(["version", "--format", "{{.Server.Version}}"], canonicalRoot);
  await docker(["image", "inspect", videoFfmpegOciImage], canonicalRoot);
}

export async function proveProductionDockerRuntimeBoundary(
  dockerHost: string,
  scratchRoot: string,
): Promise<DockerRuntimeBoundaryProof> {
  await checkProductionDockerRuntimeBoundary(dockerHost, scratchRoot);
  const uid = getuid!();
  const canonicalRoot = await realpath(scratchRoot);

  const workspace = await mkdtemp(join(canonicalRoot, "mpf-runtime-boundary-"));
  try {
    const canonicalWorkspace = await realpath(workspace);
    if (!canonicalWorkspace.startsWith(`${canonicalRoot}${sep}`)) {
      throw new Error("Docker runtime proof escaped the controlled scratch root.");
    }
    const input = join(canonicalWorkspace, "input");
    const output = join(canonicalWorkspace, "output");
    await mkdir(input, { mode: 0o700 });
    await mkdir(output, { mode: 0o700 });
    const runner = new PinnedVideoFfmpegDockerRunner({
      containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.officialFfmpeg,
    });
    const outputPath = join(output, "boundary.mp4");
    const rendered = await runner.run({
      executable: "ffmpeg",
      arguments: [
        "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=black:s=16x16:r=1:d=1",
        "-frames:v", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        outputPath,
      ],
      cwd: canonicalWorkspace,
      timeoutMs: 30_000,
      maximumCapturedOutputBytes: boundedOutputBytes,
    });
    if (rendered.exitCode !== 0) {
      throw new Error(`Pinned FFmpeg execution failed: ${rendered.stderr}`);
    }
    const bytes = await readFile(outputPath);
    if (bytes.byteLength < 1) throw new Error("Pinned FFmpeg output was not visible at the Scheduler boundary.");
    const inputPath = join(input, "boundary.mp4");
    await writeFile(inputPath, bytes, { flag: "wx", mode: 0o400 });
    const probed = await runner.run({
      executable: "ffprobe",
      arguments: ["-v", "error", "-show_entries", "format=duration", "-of", "json", inputPath],
      cwd: canonicalWorkspace,
      timeoutMs: 30_000,
      maximumCapturedOutputBytes: boundedOutputBytes,
    });
    if (probed.exitCode !== 0) throw new Error(`Pinned ffprobe execution failed: ${probed.stderr}`);
    const report = JSON.parse(probed.stdout) as { format?: { duration?: unknown } };
    if (typeof report.format?.duration !== "string") {
      throw new Error("Pinned ffprobe could not read the exact shared input scratch file.");
    }
    const remaining = await docker([
      "ps", "-aq", "--filter",
      `name=^/${videoFfmpegDockerContainerNamePrefixes.officialFfmpeg}`,
    ], canonicalWorkspace);
    if (remaining.trim() !== "") {
      throw new Error("Pinned FFmpeg proof left an unreconciled Docker runtime.");
    }
    return Object.freeze({
      uid,
      dockerHost,
      scratchRoot: canonicalRoot,
      image: videoFfmpegOciImage,
      outputBytes: bytes.byteLength,
      ffprobeObject: "format",
    });
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const invokedPath = process.argv[1] === undefined ? "" : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  const dockerHost = process.env.DOCKER_HOST;
  const scratchRoot = process.env.MEDIAPILOT_MEDIA_TEMP_ROOT;
  if (dockerHost === undefined || scratchRoot === undefined) {
    throw new Error("DOCKER_HOST and MEDIAPILOT_MEDIA_TEMP_ROOT are required for the boundary proof.");
  }
  console.log(JSON.stringify(await proveProductionDockerRuntimeBoundary(dockerHost, scratchRoot)));
}
