import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test, { afterEach, beforeEach } from "node:test";

import { SegmentRenderError } from "@mediapilot/application";

import {
  PinnedVideoFfmpegDockerRunner,
  videoFfmpegDockerContainerNamePrefixes,
  videoFfmpegOciImage,
  type VideoProcessExecution,
  type VideoProcessRunner,
} from "./src/index.js";

const success: VideoProcessExecution = { exitCode: 0, stdout: "", stderr: "" };
const runtimeId = "a".repeat(64);
const foreignMediaPilotId = "b".repeat(64);
const foreignContainerId = "c".repeat(64);
const activeOtherProcessId = "d".repeat(64);

const originalWorkerIdentity = (["geteuid", "getegid"] as const).map((field) => ({ field, descriptor: Object.getOwnPropertyDescriptor(process, field) }));
beforeEach(() => {
  for (const field of ["geteuid", "getegid"] as const) {
    Object.defineProperty(process, field, { configurable: true, writable: true, value: () => 1000 });
  }
});
afterEach(() => {
  for (const { field, descriptor } of originalWorkerIdentity) {
    if (descriptor === undefined) Reflect.deleteProperty(process, field); else Object.defineProperty(process, field, descriptor);
  }
});

async function workspace(prefix = "mpf-video-docker-runner-"): Promise<string> {
  const cwd = await mkdtemp(`${tmpdir()}${sep}${prefix}`);
  await mkdir(join(cwd, "input")); await mkdir(join(cwd, "output"));
  return cwd;
}

class DockerStateRunner implements VideoProcessRunner {
  public readonly calls: Parameters<VideoProcessRunner["run"]>[0][] = [];
  public readonly containers = new Map<string, string>();
  public runError: unknown | undefined;
  public leaveAfterNameRemove = false;
  public delayedIdRemovalPolls = 0;
  public blockRemovals = false;
  public onCreate: (() => void) | undefined;
  public info: VideoProcessExecution = { ...success, stdout: "[]" };

  public async run(input: Parameters<VideoProcessRunner["run"]>[0]): Promise<VideoProcessExecution> {
    this.calls.push(input);
    const command = input.arguments[0];
    if (command === "info") return this.info;
    if (command === "create") {
      const name = String(input.arguments[input.arguments.indexOf("--name") + 1]);
      this.containers.set(runtimeId, name);
      this.onCreate?.();
      return { ...success, stdout: runtimeId };
    }
    if (command === "start") {
      if (this.runError !== undefined) throw this.runError;
      return success;
    }
    if (command === "rm") return this.remove(String(input.arguments[2]));
    if (command === "ps") return this.list(String(input.arguments.at(-1)));
    throw new Error(`Unexpected Docker command: ${input.arguments.join(" ")}`);
  }

  private remove(identifier: string): VideoProcessExecution {
    if (this.blockRemovals) return { exitCode: 1, stdout: "", stderr: "removal blocked" };
    const id = this.containers.has(identifier) ? identifier : [...this.containers].find(([, name]) => name === identifier)?.[0];
    if (id === undefined) return success;
    if (identifier === this.containers.get(id) && this.leaveAfterNameRemove) return success;
    if (identifier === id && this.delayedIdRemovalPolls > 0) return success;
    this.containers.delete(id);
    return success;
  }

  private list(filter: string): VideoProcessExecution {
    const value = filter.startsWith("name=^/")
      ? [...this.containers].filter(([, name]) => name === filter.slice("name=^/".length, -1))
      : filter.startsWith("id=")
        ? [...this.containers].filter(([id]) => id === filter.slice("id=".length))
        : [];
    if (filter.startsWith("id=") && value.length > 0 && this.delayedIdRemovalPolls > 0) {
      this.delayedIdRemovalPolls -= 1;
      if (this.delayedIdRemovalPolls === 0) this.containers.delete(value[0]![0]);
    }
    return { exitCode: 0, stdout: value.map(([id]) => id).join("\n"), stderr: "" };
  }
}

function runner(dockerRunner: VideoProcessRunner): PinnedVideoFfmpegDockerRunner {
  return new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.evidence, dockerRunner });
}

async function runPinned(value: PinnedVideoFfmpegDockerRunner, cwd: string): Promise<VideoProcessExecution> {
  return await value.run({ executable: "ffmpeg", arguments: [join(cwd, "input", "asset.png"), join(cwd, "output", "segment.tmp.mp4")], cwd, timeoutMs: 1_000, maximumCapturedOutputBytes: 4_096 });
}

for (const prefix of ["mpf-video-docker-runner-", "mpf-video-O'Neil-"]) {
test(`maps controlled attribution paths inside the filter graph for ${prefix}`, async () => {
  const cwd = await workspace(prefix);
  try {
    const docker = new DockerStateRunner();
    const textPath = (file: string) => join(cwd, "input", file).replaceAll("\\", "/").replaceAll("'", "'\\''").replaceAll(":", "\\:");
    await runner(docker).run({ executable: "ffmpeg",
      arguments: ["-filter_complex", "[0:v]drawtext=textfile='" + textPath("credit-1.txt") + "':expansion=none,drawtext=textfile='" + textPath("disclaimer.txt") + "':expansion=none[v]"],
      cwd, timeoutMs: 1000, maximumCapturedOutputBytes: 4096 });
    const launch = docker.calls.find((call) => call.arguments[0] === "create")!;
    const filter = launch.arguments[launch.arguments.indexOf("-filter_complex") + 1];
    assert.equal(filter, "[0:v]drawtext=textfile='/input/credit-1.txt':expansion=none,drawtext=textfile='/input/disclaimer.txt':expansion=none[v]");
    assert.equal(launch.arguments[launch.arguments.indexOf("--workdir") + 1], "/output");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
}

function launchedName(calls: readonly Parameters<VideoProcessRunner["run"]>[0][]): string {
  const start = calls.find((call) => call.arguments[0] === "create")!;
  return String(start.arguments[start.arguments.indexOf("--name") + 1]);
}

test("pinned binaries use the effective worker uid and gid instead of the image root default", async () => {
  Object.defineProperty(process, "geteuid", { configurable: true, writable: true, value: () => 1000 });
  Object.defineProperty(process, "getegid", { configurable: true, writable: true, value: () => 1001 });
  const cwd = await workspace(); const docker = new DockerStateRunner();
  try {
    await runPinned(runner(docker), cwd);
    const start = docker.calls.find((call) => call.arguments[0] === "create")!;
    assert.equal(start.arguments[start.arguments.indexOf("--user") + 1], "1000:1001");
    assert.equal(start.arguments.filter((argument) => argument === "--user").length, 1);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("a rootless daemon maps container root to the unprivileged worker", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner();
  docker.info = { ...success, stdout: JSON.stringify(["name=seccomp,profile=builtin", "name=rootless"]) };
  try {
    await runPinned(runner(docker), cwd);
    const start = docker.calls.find((call) => call.arguments[0] === "create")!;
    assert.equal(start.arguments[start.arguments.indexOf("--user") + 1], "0:0");
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

for (const [label, info] of [
  ["userns remapping", { ...success, stdout: '["name=userns"]' }],
  ["malformed security options", { ...success, stdout: '{}' }],
  ["unavailable daemon information", { exitCode: 1, stdout: "", stderr: "unavailable" }],
] as const) {
  test(`${label} refuses launch when file ownership cannot be established`, async () => {
    const cwd = await workspace(); const docker = new DockerStateRunner(); docker.info = info;
    try {
      await assert.rejects(() => runPinned(runner(docker), cwd), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_UNAVAILABLE");
      assert(!docker.calls.some((call) => call.arguments[0] === "create"));
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });
}

test("an unavailable Unix worker identity refuses launch", async () => {
  Object.defineProperty(process, "geteuid", { configurable: true, value: undefined });
  const cwd = await workspace(); const docker = new DockerStateRunner();
  try {
    await assert.rejects(() => runPinned(runner(docker), cwd), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_UNAVAILABLE");
    assert.equal(docker.calls.length, 0);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

for (const [field, value] of [["geteuid", Number.NaN], ["getegid", -1]] as const) {
  test(`an invalid effective ${field} refuses to launch a root-default runtime`, async () => {
    Object.defineProperty(process, field, { configurable: true, writable: true, value: () => value });
    const cwd = await workspace(); const docker = new DockerStateRunner();
    try {
      await assert.rejects(() => runPinned(runner(docker), cwd), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_UNAVAILABLE" && error.classification === "PERMANENT");
      assert.equal(docker.calls.length, 0);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });
}

test("cleanup removes the exact named runtime and proves name plus ID absence", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner();
  try {
    await runPinned(runner(docker), cwd);
    const name = launchedName(docker.calls);
    const start = docker.calls.find((call) => call.arguments[0] === "create")!;
    assert(docker.calls.some((call) => call.arguments.join("|") === `start|--attach|${runtimeId}`));
    assert(start.arguments.includes(videoFfmpegOciImage));
    assert(docker.calls.some((call) => call.arguments.join("|") === `rm|-f|${name}`));
    assert(docker.calls.some((call) => call.arguments.join("|") === `ps|-aq|--no-trunc|--filter|name=^/${name}$`));
    assert(docker.calls.some((call) => call.arguments.join("|") === `ps|-aq|--no-trunc|--filter|id=${runtimeId}`));
    assert.equal(docker.containers.size, 0);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("ID still visible after named removal falls back to docker rm by exact ID", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner(); docker.leaveAfterNameRemove = true;
  try {
    await runPinned(runner(docker), cwd);
    assert(docker.calls.some((call) => call.arguments.join("|") === `rm|-f|${runtimeId}`));
    assert.equal(docker.containers.size, 0);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("delayed ID disappearance is accepted only after it is observed absent", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner(); docker.leaveAfterNameRemove = true; docker.delayedIdRemovalPolls = 2;
  try {
    await runPinned(runner(docker), cwd);
    assert.equal(docker.containers.size, 0);
    assert(docker.calls.filter((call) => call.arguments.join("|") === `ps|-aq|--no-trunc|--filter|id=${runtimeId}`).length >= 2);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("absence that cannot be proven fails closed with reconciliation required", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner(); docker.blockRemovals = true;
  try {
    await assert.rejects(() => runPinned(runner(docker), cwd), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_RESULT_UNCERTAIN" && error.classification === "RECONCILIATION_REQUIRED");
    assert.equal(docker.containers.size, 1);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

for (const [label, error] of [
  ["timeout", new SegmentRenderError("SEGMENT_RENDER_PROCESS_TIMEOUT", "TRANSIENT", "timeout")],
  ["cancel", new SegmentRenderError("SEGMENT_RENDER_PROCESS_CANCELLED", "TRANSIENT", "cancel")],
  ["SIGKILL", new SegmentRenderError("SEGMENT_RENDER_PROCESS_FAILED", "TRANSIENT", "SIGKILL")],
] as const) {
  test(`${label} cleans the launched runtime without an orphan`, async () => {
    const cwd = await workspace(); const docker = new DockerStateRunner(); docker.runError = error;
    try {
      await assert.rejects(() => runPinned(runner(docker), cwd), (observed: unknown) => observed === error);
      assert.equal(docker.containers.size, 0);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });
}

test("cancellation during daemon creation waits for the ID and removes it without starting FFmpeg", async () => {
  const cwd = await workspace();
  const docker = new DockerStateRunner();
  const controller = new AbortController();
  docker.onCreate = () => controller.abort();
  try {
    await assert.rejects(() => runner(docker).run({
      executable: "ffmpeg", arguments: [], cwd, timeoutMs: 1_000,
      maximumCapturedOutputBytes: 4_096, signal: controller.signal,
    }), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_PROCESS_CANCELLED");
    const create = docker.calls.find((call) => call.arguments[0] === "create");
    assert.ok(create);
    assert.equal(create.signal, undefined);
    assert.equal(docker.calls.some((call) => call.arguments[0] === "start"), false);
    assert.equal(docker.containers.size, 0);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("an unproven orphan keeps the first scenario failed and is isolated before the next", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner(); docker.blockRemovals = true;
  try {
    await assert.rejects(() => runPinned(runner(docker), cwd), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_RESULT_UNCERTAIN");
    const orphanName = launchedName(docker.calls); const beforeReconciliation = docker.calls.length;
    docker.blockRemovals = false;
    await runPinned(runner(docker), cwd);
    assert.equal(docker.containers.size, 0);
    assert(docker.calls.slice(beforeReconciliation).some((call) => call.arguments.join("|") === `rm|-f|${orphanName}`));
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("scenario isolation never removes an active approved MediaPilot runtime from another process", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner(); docker.blockRemovals = true;
  docker.containers.set(activeOtherProcessId, `${videoFfmpegDockerContainerNamePrefixes.smoke}other-process`);
  try {
    await assert.rejects(() => runPinned(runner(docker), cwd), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_RESULT_UNCERTAIN");
    docker.blockRemovals = false;
    await runPinned(runner(docker), cwd);
    assert.equal(docker.containers.get(activeOtherProcessId), `${videoFfmpegDockerContainerNamePrefixes.smoke}other-process`);
    assert(!docker.calls.some((call) => call.arguments.join("|") === `rm|-f|${activeOtherProcessId}`));
  } finally { await rm(cwd, { recursive: true, force: true }); }
});

test("scenario isolation never removes foreign MediaPilot-looking or non-MediaPilot containers", async () => {
  const cwd = await workspace(); const docker = new DockerStateRunner(); docker.blockRemovals = true;
  docker.containers.set(foreignMediaPilotId, "mpf-unapproved-runtime");
  docker.containers.set(foreignContainerId, "postgres-test");
  try {
    await assert.rejects(() => runPinned(runner(docker), cwd), (error: unknown) => error instanceof SegmentRenderError && error.code === "SEGMENT_RENDER_RESULT_UNCERTAIN");
    docker.blockRemovals = false;
    await runPinned(runner(docker), cwd);
    assert.equal(docker.containers.get(foreignMediaPilotId), "mpf-unapproved-runtime");
    assert.equal(docker.containers.get(foreignContainerId), "postgres-test");
    assert(!docker.calls.some((call) => call.arguments.join("|") === `rm|-f|${foreignMediaPilotId}`));
    assert(!docker.calls.some((call) => call.arguments.join("|") === `rm|-f|${foreignContainerId}`));
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
