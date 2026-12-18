import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// OWNER-authorized CI qualification only. No production socket is mounted inside
// the disposable daemon; every prune/rmi below executes through docker exec there.
assert.equal(process.env.CI, "true", "Retention qualification requires CI");
assert.equal(process.env.GITHUB_ACTIONS, "true", "Use the existing GitHub CI");
assert.equal(process.env.MEDIAPILOT_INTEGRATION_TESTS, "1");
assert.notEqual(process.env.NODE_ENV, "production");
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted", "Require GitHub-hosted CI");
assert.equal(process.env.GITHUB_REPOSITORY, "mediapilot-factory-org/mediapilot-factory-public", "Require the public development repository");
assert.ok(!process.env.DOCKER_CONTEXT && (!process.env.DOCKER_HOST || process.env.DOCKER_HOST === "unix:///var/run/docker.sock"), "Require the job-local Docker socket");

const image = "docker.io/jrottenberg/ffmpeg:8.1.2-ubuntu2404@sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1";
const digest = "sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1";
const daemonImage = "docker.io/library/docker:29.6.1-dind";
const id = randomUUID();
const daemonName = `mpf-retention-qualification-${id}`;
const ownerLabel = `mediapilot.retention-qualification=${id}`;
const reservationName = "mpf-ffmpeg-runtime-retention";
const unrelatedImage = "mpf-retention-unrelated:fixture";
const cancellationProbe = process.argv.includes("--cancellation-probe");
const deadline = Date.now() + 8 * 60_000;
let created = false;
let qualified = false;
let anonymousVolumes = [];
const interrupted = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => interrupted.abort(new Error(`Qualification interrupted by ${signal}`)));
}

async function command(args, { input, allowFailure = false, timeout = 90_000, finalizing = false } = {}) {
  const remaining = finalizing ? timeout : Math.min(timeout, deadline - Date.now());
  assert.ok(remaining > 0, "Isolated qualification exceeded its time budget");
  const result = await new Promise((resolve) => {
    const child = spawn("docker", args, { timeout: remaining,
      signal: finalizing ? undefined : interrupted.signal, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let failure;
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 4 * 1024 * 1024) { failure = new Error("Qualification output limit"); child.kill("SIGKILL"); }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 4 * 1024 * 1024) { failure = new Error("Qualification error output limit"); child.kill("SIGKILL"); }
    });
    child.once("error", (error) => { failure = error; });
    child.once("close", (status) => resolve({ stdout, stderr, status, error: failure }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
  if (result.error || (!allowFailure && result.status !== 0)) {
    throw new Error(`Docker qualification command failed (${args.slice(0, 3).join(" ")}): ${result.stderr || result.error?.message || result.status}`);
  }
  return result;
}

async function inner(args, options) {
  return await command(["exec", ...(options?.input === undefined ? [] : ["--interactive"]),
    "--env", "DOCKER_HOST=unix:///var/run/docker.sock", daemonName,
    "docker", "--host", "unix:///var/run/docker.sock", ...args], options);
}

async function inspectImage() {
  const result = await inner(["image", "inspect", "--format", "{{json .}}", image], { allowFailure: true });
  if (result.status !== 0) return null;
  const value = JSON.parse(result.stdout);
  assert.equal(value.Os, "linux");
  assert.equal(value.Architecture, "amd64");
  assert.ok(value.RepoDigests?.some((ref) => ref === `jrottenberg/ffmpeg@${digest}`));
  return value;
}

async function reservation() {
  return JSON.parse((await inner(["container", "inspect", "--format", "{{json .}}", reservationName])).stdout);
}

async function assertNeverStarted(expectedId) {
  const value = await reservation();
  assert.equal(value.State.Status, "created");
  assert.equal(value.State.Running, false);
  assert.equal(value.State.StartedAt, "0001-01-01T00:00:00Z");
  assert.equal(value.Image, expectedId);
  assert.equal(value.Config.Image, image);
  assert.equal(value.HostConfig.NetworkMode, "none");
  assert.equal(Object.keys(value.HostConfig.PortBindings ?? {}).length, 0);
  assert.equal(value.Mounts.length, 0);
  assert.equal(value.Config.Labels?.["coolify.managed"], undefined);
}

async function pullExact() {
  await inner(["pull", "--platform", "linux/amd64", image], { timeout: 150_000 });
  const value = await inspectImage();
  assert.ok(value, "The exact canonical image reference must resolve");
  return value.Id;
}

async function createReservation() {
  await inner(["create", "--name", reservationName, "--platform", "linux/amd64",
    "--label", "mediapilot.purpose=ffmpeg-runtime-retention",
    "--network", "none", "--read-only", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges:true", "--pids-limit", "16",
    "--entrypoint", "/bin/true", image]);
}

// Cleanup commands use synthetic names and execute only on the disposable inner daemon.
const cleanupCommands = [
  String.raw`docker rmi 'fixture-legacy-app:fixture-legacy-revision' 2>/dev/null || true`,
  String.raw`docker ps -a --filter status=created --filter status=exited --filter status=dead --filter label=coolify.managed=true --format '{{.ID}} coolify.proxy={{.Label "coolify.proxy"}} coolify.type={{.Label "coolify.type"}}' | grep -v -E 'coolify\.proxy=true |coolify\.type=(database|application|service)$' | awk '{print $1}' | xargs -r docker rm`,
  String.raw`docker image prune -f && docker images --digests --format '{{if eq .Tag "<none>"}}{{.Repository}}@{{.Digest}}{{else}}{{.Repository}}:{{.Tag}}{{end}}' | grep -v '<none>' | grep -v -E '^(fixture-protected-app|fixture-legacy-app|fixture-service-app)[_:@].+' | grep -v -E '(^|/)coollabsio/coolify-helper:1\.0\.19$' | xargs -r -I {} sh -c 'docker inspect --format "{{index .Config.Labels \"coolify.managed\"}}" "{}" 2>/dev/null | grep -q true || docker rmi "{}" 2>/dev/null' || true`,
  String.raw`docker builder prune -af`,
  String.raw`docker run --rm -v $HOME/.docker/buildx:/root/.docker/buildx -v /var/run/docker.sock:/var/run/docker.sock docker.io/coollabsio/coolify-helper:1.0.19 bash -c 'exec 9>/root/.docker/buildx/coolify-railpack.lock; if flock -s 9; then :; else exit $?; fi; exec 8>/root/.docker/buildx/coolify-railpack-bootstrap.lock; flock -x 8; DOCKER_CONFIG=/root/.docker docker buildx inspect --bootstrap coolify-railpack >/dev/null 2>&1; flock -u 8; docker buildx prune --builder coolify-railpack -af; status=$?; if flock -n -x 9; then DOCKER_CONFIG=/root/.docker docker buildx stop coolify-railpack >/dev/null 2>&1; fi; exit $status' 2>/dev/null || true`,
  String.raw`docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '(^|/)coollabsio/(coolify-helper|coolify-realtime|sentinel):' | grep -v -E ':<none>$|(^|/)coollabsio/coolify-helper:1\.0\.19$' | xargs -r docker rmi 2>/dev/null || true`,
];

async function cleanup() {
  assert.equal(JSON.parse((await inner(["info", "--format", "{{json .ID}}"])).stdout), innerDaemonId);
  for (const script of cleanupCommands) {
    const result = await command(["exec", "--env", "DOCKER_HOST=unix:///var/run/docker.sock", daemonName,
      "sh", "-c", script], { timeout: 90_000 });
    console.log(JSON.stringify({ cleanupCommand: script, output: result.stdout.trim() }));
  }
}

const host = JSON.parse((await command(["info", "--format", "{{json .}}"], { timeout: 15_000 })).stdout);
assert.ok(host.ID, "The hosted Docker daemon must have a real identity");
let innerDaemonId;
try {
  await command(["pull", "--platform", "linux/amd64", daemonImage], { timeout: 120_000 });
  const helper = JSON.parse((await command(["image", "inspect", "--format", "{{json .}}", daemonImage])).stdout);
  console.log(JSON.stringify({ qualificationDaemonImage: daemonImage, repoDigests: helper.RepoDigests }));
  // Auto-remove plus an in-container expiry also bounds cleanup after SIGKILL
  // (which no JavaScript signal handler/finally can intercept).
  const expiry = `(sleep ${cancellationProbe ? 15 : 540}; kill -TERM 1) & exec /usr/local/bin/dockerd-entrypoint.sh "$@"`;
  await command(["run", "--detach", "--rm", "--privileged", "--name", daemonName, "--label", ownerLabel,
    "--cpus", "2", "--memory", "2g", "--pids-limit", "512", "--network", "bridge",
    "--env", "DOCKER_TLS_CERTDIR=", "--entrypoint", "sh", daemonImage,
    "-c", expiry, "retention-expiry", "dockerd",
    "--host=unix:///var/run/docker.sock", "--iptables=false", "--ip6tables=false",
    "--bridge=none", "--ip-forward=false", "--ip-masq=false"], { timeout: 30_000 });
  created = true;
  const outer = JSON.parse((await command(["container", "inspect", "--format", "{{json .}}", daemonName])).stdout);
  // Record owned volumes before assertions so an isolation failure is verifiable too.
  anonymousVolumes = outer.Mounts.filter((mount) => mount.Type === "volume" && mount.Destination === "/var/lib/docker").map((mount) => mount.Name);
  assert.equal(outer.HostConfig.NetworkMode, "bridge");
  assert.equal(Object.keys(outer.HostConfig.PortBindings ?? {}).length, 0);
  assert.equal(outer.HostConfig.Binds, null);
  assert.ok(outer.Mounts.every((mount) => mount.Type === "volume" && mount.Destination === "/var/lib/docker"));
  assert.equal(outer.HostConfig.PidMode, "");
  assert.equal(outer.HostConfig.AutoRemove, true);
  anonymousVolumes = outer.Mounts.map((mount) => mount.Name);
  let daemon;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await inner(["info", "--format", "{{json .}}"], { allowFailure: true, timeout: 5_000 });
    if (result.status === 0) { daemon = JSON.parse(result.stdout); break; }
    await delay(500, undefined, { signal: interrupted.signal });
  }
  assert.ok(daemon, "The isolated daemon did not become available");
  assert.equal(daemon.ServerVersion, "29.6.1");
  assert.equal(daemon.OSType, "linux");
  assert.equal(daemon.Architecture, "x86_64");
  assert.equal(daemon.Driver, "overlayfs", "Match production's containerd image store");
  assert.notEqual(daemon.ID, host.ID);
  innerDaemonId = daemon.ID;
  assert.equal((await inner(["ps", "--all", "--quiet"])).stdout.trim(), "");
  console.log(JSON.stringify({ isolatedDaemon: daemon.ID, version: daemon.ServerVersion, driver: daemon.Driver, platform: "linux/amd64", productionAccess: false }));
  if (cancellationProbe) {
    console.log(JSON.stringify({ cancellationProbeReady: true, daemonName, anonymousVolumes }));
    await delay(60_000, undefined, { signal: interrupted.signal });
    throw new Error("The cancellation probe was not interrupted");
  }

  await pullExact();
  await cleanup();
  assert.equal(await inspectImage(), null, "Baseline must reproduce the actual runtime deletion");
  console.log("RETENTION_BASELINE_DELETION_REPRODUCED");

  const imageId = await pullExact();
  await createReservation();
  await assertNeverStarted(imageId);
  // A real unrelated disposable image proves general image cleanup remains active.
  await inner(["image", "import", "--platform", "linux/amd64", "-", unrelatedImage], { input: Buffer.alloc(1024) });
  await cleanup();
  assert.equal((await inspectImage())?.Id, imageId);
  await assertNeverStarted(imageId);
  assert.notEqual((await inner(["image", "inspect", unrelatedImage], { allowFailure: true })).status, 0);
  console.log("RETENTION_EXACT_DIGEST_PRESERVED_UNRELATED_IMAGE_REMOVED_CONTAINER_NEVER_STARTED");

  await inner(["container", "prune", "--force"]);
  assert.notEqual((await inner(["container", "inspect", reservationName], { allowFailure: true })).status, 0);
  await cleanup();
  assert.equal(await inspectImage(), null);
  console.log("RETENTION_RISK_BROAD_STOPPED_CONTAINER_PRUNE_REMOVES_PROTECTION");

  const forcedImageId = await pullExact();
  await createReservation();
  await assertNeverStarted(forcedImageId);
  await inner(["image", "rm", "--force", image]);
  assert.equal(await inspectImage(), null, "Force removal can remove the required canonical reference");
  await assertNeverStarted(forcedImageId);
  console.log("RETENTION_RISK_FORCED_IMAGE_REMOVAL_BREAKS_CANONICAL_DIGEST_AVAILABILITY");
  qualified = true;
} finally {
  const owned = await command(["container", "inspect", "--format", "{{json .}}", daemonName], { allowFailure: true, finalizing: true });
  if (owned.status === 0) {
    assert.equal(JSON.parse(owned.stdout).Config.Labels?.["mediapilot.retention-qualification"], id);
    await command(["rm", "--force", "--volumes", daemonName], { timeout: 30_000, finalizing: true });
    assert.notEqual((await command(["container", "inspect", daemonName], { allowFailure: true, finalizing: true })).status, 0);
  } else {
    assert.ok(!created || interrupted.signal.aborted, "The created daemon disappeared before scoped cleanup");
  }
  for (const volume of anonymousVolumes) {
    assert.notEqual((await command(["volume", "inspect", volume], { allowFailure: true, finalizing: true })).status, 0);
  }
  console.log("RETENTION_ISOLATED_DAEMON_AND_OWN_ANONYMOUS_VOLUME_REMOVED");
}
if (qualified) console.log(JSON.stringify({ result: "PASS", productionMutations: 0, permanentServicesCreated: 0, reservationEverStarted: false, testedImage: image, dockerVersion: "29.6.1" }));

