import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("#307 exact candidate tree passes Gitleaks without weakening coverage or PRE-S11",async()=>{
  if(process.env.GITHUB_ACTIONS!=="true" || process.env.GITHUB_EVENT_NAME!=="pull_request") return;
  const event=JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH!,"utf8")) as {
    pull_request:{head:{sha:string;ref:string};base:{sha:string}};
  };
  if(event.pull_request.head.ref!=="codex/307-s10bis-s11-private-connection") return;
  const head=event.pull_request.head.sha,base=event.pull_request.base.sha;
  assert.match(head,/^[0-9a-f]{40}$/);assert.match(base,/^[0-9a-f]{40}$/);
  const git=(...args:string[])=>execFileSync("git",args,{stdio:["ignore","pipe","pipe"],maxBuffer:64*1024*1024});
  const root=git("rev-parse","--show-toplevel").toString("utf8").trim();
  assert.equal(git("rev-parse","HEAD^{tree}").toString(),git("rev-parse",head+"^{tree}").toString());
  assert.equal(git("diff","--check",base,head).toString(),"");
  for(const path of ["packages/db/src/dag-progression/postgres-durable-dag-progression.repository.ts",
    "packages/application/src/dag-progression/progress-pre-s11-workflow.ts",
    "apps/scheduler/src/handlers/pre-s11-production-worker-composition.ts","packages/db/migrations",".gitleaksignore"]) {
    assert.equal(git("diff","--name-only",base,head,"--",path).toString(),"",path+" must remain unchanged.");
  }
  const scratch=await mkdtemp(join(tmpdir(),"mpf-307-candidate-"));
  try {
    execFileSync("tar",["-x","-C",scratch],{input:git("archive",head),stdio:["pipe","ignore","ignore"]});
    try {
      execFileSync("docker",["run","--rm","--volume",scratch+":/scan:ro","zricethezav/gitleaks:v8.30.0",
        "dir","--redact=100","/scan"],{cwd:root,stdio:"ignore",timeout:120000});
    } catch {assert.fail("Exact candidate Gitleaks scan failed; sensitive scanner output withheld.");}
    console.info("#307 exact candidate "+head+": full-tree Gitleaks v8.30.0 PASS; PRE-S11 progressor/handlers and migrations unchanged.");
  } finally {await rm(scratch,{recursive:true,force:true});}
});
