import { randomBytes } from "node:crypto";
import { join, relative, sep } from "node:path";

import { SegmentRenderError } from "@mediapilot/application";

import { NodeVideoProcessRunner, type VideoProcessExecution, type VideoProcessRunner } from "./ffmpeg-segment-renderer.js";
import { videoFfmpegOciImage } from "./video-ffmpeg-runtime.js";

export const videoFfmpegDockerContainerNamePrefixes = Object.freeze({
  crash: "mpf-s9-001-crash-",
  evidence: "mpf-s9-001-evidence-",
  smoke: "mpf-s9-001-smoke-",
  concatEvidence: "mpf-s9-003-evidence-",
  concatSmoke: "mpf-s9-003-smoke-",
  subtitleBurn: "mpf-s9-005-burn-",
  qualityGate: "mpf-s9-006-quality-",
  officialFfmpeg: "mpf-video-ffmpeg-",
  officialFfprobe: "mpf-video-ffprobe-",
});

export type VideoFfmpegDockerContainerNamePrefix = typeof videoFfmpegDockerContainerNamePrefixes[keyof typeof videoFfmpegDockerContainerNamePrefixes];

export interface PinnedVideoFfmpegDockerRunnerOptions {
  readonly containerNamePrefix: VideoFfmpegDockerContainerNamePrefix;
  readonly dockerRunner?: VideoProcessRunner;
}

const dockerContainerId = /^[0-9a-f]{12,64}$/iu;
const createTimeoutMs = 30_000;
const cleanupTimeoutMs = 10_000;
const cleanupPollMs = 100;

interface DockerRuntimeIdentity {
  readonly containerName: string;
  containerId: string | undefined;
  creationUncertain: boolean;
}

function mappedContainerPath(argument: string, inputDirectory: string, outputDirectory: string): string {
  if (argument === inputDirectory || argument.startsWith(`${inputDirectory}${sep}`)) {
    return `/input/${relative(inputDirectory, argument).split(sep).join("/")}`.replace(/\/$/u, "");
  }
  if (argument === outputDirectory || argument.startsWith(`${outputDirectory}${sep}`)) {
    return `/output/${relative(outputDirectory, argument).split(sep).join("/")}`.replace(/\/$/u, "");
  }
  return argument;
}

function mappedContainerArgument(argument: string, inputDirectory: string, outputDirectory: string): string {
  if (argument.startsWith("ass=filename=") && /subtitles\.ass:fontsdir=\/usr\/share\/fonts\/truetype\/dejavu$/u.test(argument)) return "ass=filename=/input/subtitles.ass:fontsdir=/usr/share/fonts/truetype/dejavu";
  const direct = mappedContainerPath(argument, inputDirectory, outputDirectory);
  if (direct !== argument) return direct;
  const inputSlash = inputDirectory.replaceAll("\\", "/");
  const outputSlash = outputDirectory.replaceAll("\\", "/");
  const filterPath = (path: string) => path.replaceAll("'", "'\\''").replaceAll(":", "\\:");
  return argument.replaceAll(filterPath(inputSlash), "/input").replaceAll(filterPath(outputSlash), "/output")
    .replaceAll(inputDirectory, "/input").replaceAll(outputDirectory, "/output").replaceAll(inputSlash, "/input").replaceAll(outputSlash, "/output")
    .replaceAll(inputSlash.replaceAll(":", "\\:"), "/input").replaceAll(outputSlash.replaceAll(":", "\\:"), "/output").replaceAll("\\:", ":");
}

function cleanupUncertain(containerName: string, cause?: unknown): SegmentRenderError {
  return new SegmentRenderError(
    "SEGMENT_RENDER_RESULT_UNCERTAIN",
    "RECONCILIATION_REQUIRED",
    `Pinned FFmpeg container cleanup could not be proven for ${containerName}.`,
    cause,
  );
}

async function boundedDelay(milliseconds: number): Promise<void> {
  await new Promise<void>((resolvePromise) => { setTimeout(resolvePromise, milliseconds); });
}

function parseContainerIds(output: string): readonly string[] {
  const values = output.trim() === "" ? [] : output.trim().split(/\s+/u);
  if (values.some((value) => !dockerContainerId.test(value))) throw new Error("Docker returned an invalid container identity.");
  return values.map((value) => value.toLowerCase());
}

function effectiveWorkerUser(): string {
  // The direct runner needs observable Unix IDs; native Windows cannot prove this ownership.
  const uid = process.geteuid?.();
  const gid = process.getegid?.();
  if (uid === undefined || gid === undefined || !Number.isSafeInteger(uid) || !Number.isSafeInteger(gid) || uid < 0 || gid < 0) {
    throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_UNAVAILABLE", "PERMANENT", "Pinned FFmpeg requires an observable numeric worker uid and gid.");
  }
  return `${uid}:${gid}`;
}

export class PinnedVideoFfmpegDockerRunner implements VideoProcessRunner {
  private readonly dockerRunner: VideoProcessRunner;
  private static pendingOrphan: DockerRuntimeIdentity | undefined;
  private sequence = 0;

  public constructor(private readonly options: PinnedVideoFfmpegDockerRunnerOptions) {
    if (!Object.values(videoFfmpegDockerContainerNamePrefixes).includes(options.containerNamePrefix)) {
      throw new SegmentRenderError("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Docker container prefix is not an approved MediaPilot runtime prefix.");
    }
    this.dockerRunner = options.dockerRunner ?? new NodeVideoProcessRunner();
  }

  public async run(input: Parameters<VideoProcessRunner["run"]>[0]): Promise<VideoProcessExecution> {
    const user = await this.workerUser(input.cwd);
    const pendingOrphan = PinnedVideoFfmpegDockerRunner.pendingOrphan;
    if (pendingOrphan !== undefined) {
      await this.reconcileExactOrphan(pendingOrphan, input.cwd);
      PinnedVideoFfmpegDockerRunner.pendingOrphan = undefined;
    }

    const failIfCancelled = (): void => {
      if (input.signal?.aborted === true) {
        throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_CANCELLED", "TRANSIENT", "Video process was cancelled.");
      }
    };
    failIfCancelled();
    const started = performance.now();

    this.sequence += 1;
    const containerName = `${this.options.containerNamePrefix}${process.pid}-${this.sequence}-${randomBytes(4).toString("hex")}`;
    const identity: DockerRuntimeIdentity = { containerName, containerId: undefined, creationUncertain: false };
    const inputDirectory = join(input.cwd, "input");
    const outputDirectory = join(input.cwd, "output");
    const mappedArguments = input.arguments.map((argument) => mappedContainerArgument(argument, inputDirectory, outputDirectory));

    try {
      // Let Docker acknowledge creation before calling the cancellable attached start.
      // Killing a waiting Docker client does not cancel the daemon's create operation.
      let created: VideoProcessExecution;
      try {
        created = await this.dockerRunner.run({
          cwd: input.cwd, executable: "docker", timeoutMs: createTimeoutMs,
          maximumCapturedOutputBytes: input.maximumCapturedOutputBytes, arguments: [
          "create", "--rm", "--name", containerName,
          "--platform", "linux/amd64", "--cpus", "1", "--memory", "1g",
          "--user", user,
          "--network", "none", "--read-only", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
          "--mount", `type=bind,source=${inputDirectory},target=/input,readonly`,
          "--mount", `type=bind,source=${outputDirectory},target=/output`,
          "--workdir", "/output", "--entrypoint", input.executable,
          videoFfmpegOciImage, ...mappedArguments,
        ] });
        if (created.exitCode === 0) {
          const id = created.stdout.trim();
          if (!/^[0-9a-f]{64}$/iu.test(id)) throw new Error("Docker did not acknowledge an exact container identity.");
          identity.containerId = id.toLowerCase();
        }
      } catch (error) {
        identity.creationUncertain = true;
        throw cleanupUncertain(containerName, error);
      }
      const containerId = identity.containerId;
      if (containerId === undefined) return created;

      failIfCancelled();
      const remaining = Math.floor(input.timeoutMs - (performance.now() - started));
      if (remaining <= 0) {
        throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_TIMEOUT", "TRANSIENT", "Video process exceeded its bounded timeout.");
      }
      return await this.dockerRunner.run({
        ...input,
        executable: "docker",
        arguments: ["start", "--attach", containerId],
        timeoutMs: remaining,
      });
    } finally {
      try {
        await this.forceRemoveAndVerifyAbsent(identity, input.cwd);
      } catch (error) {
        PinnedVideoFfmpegDockerRunner.pendingOrphan = identity;
        throw error;
      }
    }
  }

  private async docker(input: Readonly<Pick<Parameters<VideoProcessRunner["run"]>[0], "arguments" | "cwd">>): Promise<VideoProcessExecution> {
    return await this.dockerRunner.run({ ...input, executable: "docker", timeoutMs: cleanupTimeoutMs, maximumCapturedOutputBytes: 4_096 });
  }

  private async workerUser(cwd: string): Promise<string> {
    const user = effectiveWorkerUser();
    try {
      const info = await this.docker({ arguments: ["info", "--format", "{{json .SecurityOptions}}"], cwd });
      if (info.exitCode !== 0) throw new Error("Docker security options are unavailable.");
      const options: unknown = JSON.parse(info.stdout);
      if (!Array.isArray(options) || options.some((option: unknown) => typeof option !== "string")) throw new Error("Docker security options are invalid.");
      // Rootless Docker maps container 0:0 to its unprivileged host owner, not host root.
      if (options.includes("name=rootless")) return "0:0";
      if (options.includes("name=userns")) throw new Error("Remapped rootful ownership is not supported.");
      return user;
    } catch (error) {
      throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_UNAVAILABLE", "PERMANENT", "Pinned FFmpeg could not establish the worker's bind-mount ownership.", error);
    }
  }

  private async remove(identifier: string, cwd: string): Promise<unknown> {
    let removalError: unknown;
    try {
      const removed = await this.docker({ arguments: ["rm", "-f", identifier], cwd });
      if (removed.exitCode !== 0) removalError = removed.stderr;
    } catch (error) {
      removalError = error;
    }
    return removalError;
  }

  private async list(filter: string, cwd: string): Promise<readonly string[]> {
    const inspected = await this.docker({ arguments: ["ps", "-aq", "--no-trunc", "--filter", filter], cwd });
    if (inspected.exitCode !== 0) throw cleanupUncertain(filter, inspected.stderr);
    try { return parseContainerIds(inspected.stdout); } catch (error) { throw cleanupUncertain(filter, error); }
  }

  private async forceRemoveAndVerifyAbsent(identity: DockerRuntimeIdentity, cwd: string): Promise<void> {
    let removalError = await this.remove(identity.containerName, cwd);
    const deadline = Date.now() + cleanupTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const named = await this.list(`name=^/${identity.containerName}$`, cwd);
        if (identity.containerId === undefined && named.length === 1) identity.containerId = named[0];
        if (named.length > 1) throw cleanupUncertain(identity.containerName, new Error("More than one Docker container matched the exact runtime name."));
        const identified = identity.containerId === undefined ? [] : await this.list(`id=${identity.containerId}`, cwd);
        if (named.length === 0 && identified.length === 0 && (!identity.creationUncertain || identity.containerId !== undefined)) return;
        if (identity.containerId !== undefined && identified.includes(identity.containerId)) {
          removalError = (await this.remove(identity.containerId, cwd)) ?? removalError;
        }
      } catch (error) {
        if (error instanceof SegmentRenderError) throw error;
        throw cleanupUncertain(identity.containerName, error);
      }
      await boundedDelay(cleanupPollMs);
    }

    throw cleanupUncertain(identity.containerName, removalError);
  }

  private async reconcileExactOrphan(identity: DockerRuntimeIdentity, cwd: string): Promise<void> {
    const named = await this.list(`name=^/${identity.containerName}$`, cwd);
    if (named.length > 1) throw cleanupUncertain(identity.containerName, new Error("More than one Docker container matched the exact orphan name."));
    if (identity.containerId === undefined && named.length === 1) identity.containerId = named[0];
    if (identity.containerId !== undefined && named.some((value) => value !== identity.containerId)) {
      throw cleanupUncertain(identity.containerName, new Error("The exact orphan name now identifies a different Docker container."));
    }
    if (named.length === 0 && identity.containerId === undefined && !identity.creationUncertain) return;
    await this.forceRemoveAndVerifyAbsent(identity, cwd);
  }
}
