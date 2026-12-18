import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";

import { resolveDockerSocketPath } from "./docker-socket-path.mjs";

const workflowUrl = new URL("../.github/workflows/ci.yml", import.meta.url);
const workflow = readFileSync(workflowUrl, "utf8");

const workflowDirectory = new URL("../.github/workflows/", import.meta.url);
const workflows = readdirSync(workflowDirectory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, source: readFileSync(new URL(name, workflowDirectory), "utf8") }));

function assertHostedRunners(records) {
  const selectors = records.flatMap(({ name, source }) =>
    [...source.matchAll(/^\s*runs-on:\s*([^\n]*)$/gm)].map((match) => ({ name, value: match[1].trim() })),
  );
  assert.equal(selectors.length, 9, "all nine job selectors must be inspected");
  for (const selector of selectors) {
    assert.equal(selector.value, "ubuntu-24.04", selector.name + ": only GitHub-hosted ubuntu-24.04 is authorized");
  }
}

test("all jobs across the public workflow use GitHub-hosted ubuntu-24.04", () => {
  assert.deepEqual(workflows.map(({ name }) => name).sort(), ["ci.yml"]);
  assertHostedRunners(workflows);
});

test("routing guard refuses VPS, dynamic, fallback and multiline selectors in the public workflow", () => {
  for (const name of workflows.map((entry) => entry.name)) {
    for (const forbidden of ["[self-hosted, Linux, X64, mediapilot-ci]", "ubuntu-latest", "\${{ vars.RUNNER }}", "\n      - self-hosted"]) {
      const mutated = workflows.map((entry) => entry.name === name
        ? { ...entry, source: entry.source.replace("runs-on: ubuntu-24.04", "runs-on: " + forbidden) }
        : entry);
      assert.throws(() => assertHostedRunners(mutated));
    }
  }
});

test("public PR workflows use read-only tokens, pinned actions and no persisted checkout credentials", () => {
  for (const { source } of workflows) {
    assert.doesNotMatch(source, /^\s*(?:pull_request_target|workflow_run):/m);
    assert.doesNotMatch(source, /\bsecrets\.[A-Za-z_]/);
    assert.doesNotMatch(source, /^\s*[-a-z]+: write$/m);
    for (const match of source.matchAll(/uses: ([^#\s]+)/g)) {
      assert.match(match[1], /^actions\/[a-z-]+@[a-f0-9]{40}$/);
    }
    const checkouts = [...source.matchAll(/uses: actions\/checkout@[a-f0-9]{40}[^\n]*\n        with:\n          persist-credentials: false/g)];
    assert.equal(checkouts.length, [...source.matchAll(/uses: actions\/checkout@/g)].length);
  }
});

test("confidentiality checks the exact contributor commit using trusted base policies", () => {
  const section = workflow.split("\n  confidentiality:\n")[1].split("\n  gate:\n")[0];
  assert.match(section, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/u);
  assert.match(section, /git show "\$BASE_SHA:scripts\/check-public-confidentiality\.mjs"/u);
  assert.match(section, /git show "\$\{\{ github\.event\.pull_request\.base\.sha \}\}:\.gitleaks\.toml"/u);
});

test("CI retains all full integration and media time budgets", () => {
  const section = workflow.split("\n  media:\n")[1].split("\n  secret_scan_exact:\n")[0];
  assert.match(section, /timeout-minutes: 42/);
  assert.match(section, /--kill-after=30s 18m env MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT=1/);
  assert.match(section, /--kill-after=30s 16m pnpm --filter @mediapilot\/video-ffmpeg evidence:s9-exit/);
  assert.match(workflow, /MEDIAPILOT_CI_HTTPS_APT: "1"/);
  assert.match(workflow, /QUALITY_RESULT: \$\{\{ needs\.quality\.result \}\}/);
  assert.match(workflow, /CONFIDENTIALITY_RESULT: \$\{\{ needs\.confidentiality\.result \}\}/);
  assert.match(workflow, /MEDIA_RESULT: \$\{\{ needs\.media\.result \}\}/);
});

test("classify pins the required Node.js version before executing repository scripts", () => {
  const classify = workflow.split("  classify:")[1].split("\n  docs:")[0];
  const setup = classify.search(/uses: actions\/setup-node@[a-f0-9]{40}/);
  assert.ok(setup >= 0 && setup < classify.indexOf("run: node --test"));
  assert.match(classify, /node-version: 24\.18\.0/);
});

test("integration verification mounts the rootless Docker socket selected by DOCKER_HOST", () => {
  assert.equal(
    resolveDockerSocketPath("unix:///home/ghrunner/.docker/run/docker.sock"),
    "/home/ghrunner/.docker/run/docker.sock",
  );
});

test("integration verification retains the GitHub-hosted Docker socket default", () => {
  assert.equal(resolveDockerSocketPath(undefined), "/var/run/docker.sock");
});

test("integration verification rejects non-Unix Docker endpoints", () => {
  assert.throws(
    () => resolveDockerSocketPath("tcp://docker.example.test:2376"),
    /DOCKER_HOST must use an absolute Unix socket path/,
  );
});

test("MinIO Client provisioning uses the pinned release binary with verified SHA-256", () => {
  assert.match(
    workflow,
    /https:\/\/github\.com\/minio\/mc\/releases\/download\/RELEASE\.2025-04-16T18-13-26Z\/mc\.linux-amd64\.RELEASE\.2025-04-16T18-13-26Z/,
  );
  assert.match(workflow, /ac90da87a35641be5a0ac75d49de5161ddb47d629b5ba01261b0ae9e00aea15f/);
  assert.match(workflow, /sha256sum --check/);
  assert.doesNotMatch(workflow, /(?:quay\.io\/minio\/mc|minio\/mc):RELEASE\.2025-04-16T18-13-26Z/);
});


test('actual documentation router handles governance-only changes while code, evidence and renames retain full qualification',()=>{
 const repo=mkdtempSync(join(tmpdir(),'mpf-docs-scope-'));
 const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const put=(file,text)=>{const path=join(repo,file);mkdirSync(resolve(path,'..'),{recursive:true});writeFileSync(path,text);};
 const commit=()=>{git('add','.');git('-c','user.name=Scope Test','-c','user.email=scope@example.invalid','commit','--quiet','-m','fixture');return git('rev-parse','HEAD');};
 const step=workflow.split('- name: Determine documentation-only scope')[1].split('- name: Determine quality scope')[0];
 const shell=step.slice(step.indexOf('run: |')+7).split('\n').map(line=>line.replace(/^          /,'')).join('\n');
 const bash=process.platform==='win32'?resolve(git('--exec-path'),'../../../usr/bin/bash.exe'):'bash';
 const classify=(base,head)=>execFileSync(bash,['-c',shell],{cwd:repo,encoding:'utf8',env:{...process.env,BASE_SHA:base,HEAD_SHA:head,GITHUB_OUTPUT:'.git/scope-result.txt'}}).includes('DOCS_ONLY=true');
 try {
  git('init','--quiet');put('apps/core-api/src/scope-fixture.ts','export const value=1;\n');const base=commit();
  put('AGENTS.md','governance\n');put('.github/PULL_REQUEST_TEMPLATE.md','review\n');put('ops/g03/README.md','native backup docs\n');const docs=commit();const results=[classify(base,docs)];
  put('apps/core-api/src/scope-fixture.ts','export const value=2;\n');const mixed=commit();results.push(classify(base,mixed));
  mkdirSync(join(repo,'docs'),{recursive:true});git('mv','apps/core-api/src/scope-fixture.ts','docs/moved-runtime.ts');const renamed=commit();results.push(classify(mixed,renamed));
  put('docs/evidence/scope.json','{}\n');const evidence=commit();results.push(classify(renamed,evidence));
  put('ops/g03/vps/backup.sh','echo fixture\n');const unknown=commit();results.push(classify(evidence,unknown));
  assert.deepEqual(results,[true,false,false,false,false]);
 } finally {
  assert.ok(resolve(repo).startsWith(resolve(tmpdir())+sep));
  rmSync(repo,{recursive:true,force:true});
 }
});
