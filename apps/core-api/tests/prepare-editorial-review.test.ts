import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";

const tool=resolve(import.meta.dirname,"../../../ops/editorial/prepare-review-set.mjs");
const workspaceId="22222222-2222-4222-8222-222222111111", channelProfileId="33333333-3333-4333-8333-333333111111", id="44444444-4444-4444-8444-444444111111";
const proposals={dossierHash:"1".repeat(64),storyboardHash:"2".repeat(64),proposals:[{id:"R04",kind:"RETOUCH",title:"Vue entière",detail:"Conserver la vue entière.",advice:"FAVORABLE",adviceSource:"SYNTHETIC TEST ONLY"}]};

test("preparation binds an explicit scope while leaving every favorable proposal undecided",()=>{
  const dir=mkdtempSync(resolve(tmpdir(),"mpf-review-test-")),source=resolve(dir,"source.json"),output=resolve(dir,"prepared.json");
  writeFileSync(source,JSON.stringify(proposals));
  execFileSync(process.execPath,[tool,source,workspaceId,channelProfileId,id,output]);
  assert.deepEqual(JSON.parse(readFileSync(output,"utf8")),{id,workspaceId,channelProfileId,...proposals});
});

test("preparation refuses to overwrite an existing review packet or accept injected scope",()=>{
  const dir=mkdtempSync(resolve(tmpdir(),"mpf-review-test-")),source=resolve(dir,"source.json"),output=resolve(dir,"prepared.json");
  writeFileSync(source,JSON.stringify(proposals));writeFileSync(output,"unchanged");
  const overwrite=spawnSync(process.execPath,[tool,source,workspaceId,channelProfileId,id,output]);
  assert.notEqual(overwrite.status,0);
  assert.match(overwrite.stderr.toString(),/EDITORIAL_REVIEW_PREPARATION_INVALID/);
  assert.equal(readFileSync(output,"utf8"),"unchanged");
  writeFileSync(source,JSON.stringify({...proposals,workspaceId:"99999999-9999-4999-8999-999999999999"}));
  const injected=spawnSync(process.execPath,[tool,source,workspaceId,channelProfileId,id,resolve(dir,"new.json")]);
  assert.notEqual(injected.status,0);
  assert.match(injected.stderr.toString(),/EDITORIAL_REVIEW_PREPARATION_INVALID/);
});
