import assert from "node:assert/strict";
import test from "node:test";
import { createCandidateAcademyPilotRecoveryRunner, createCollectiveAcademyRecoveryExecutor } from "../src/recovery/academy-pilot-recovery-composition.js";
import { randomUUID } from "node:crypto";
import type { AcademyExamRequest } from "@mediapilot/application";

type Input = Parameters<typeof createCandidateAcademyPilotRecoveryRunner>[2];
const empty = {selectedCount: 0, progressedCount: 0, queuedJobCount: 0, terminalizedCount: 0, failures: []};

test("candidate composition connects durable discovery to the existing runner without admitting or dispatching", async () => {
  const events: string[] = [];
  const controller = new AbortController();
  const client = {
    async query(sql: string, parameters: readonly unknown[]) {
      assert.match(sql, /workflow\.workflow_scope='SPECIALIST_MISSION'/);
      assert.match(sql, /ACADEMY_M0_ADMITTED/);
      assert.equal(parameters[0], 3);
      events.push("discovery"); return {rows: []};
    },
    release() { events.push("release"); },
  };
  const input: Input = {
    // Query spy only, never a qualified runtime or a proof of execution.
    pool: {async connect() { events.push("connect"); return client; }} as unknown as Input["pool"],
    authority: {async load() { return assert.fail("no admission or progression authority call"); }},
    academy: {
      batchSize: 3,
      onResult: result => { assert.deepEqual(result, empty); events.push("academy"); controller.abort(); },
      onError: error => assert.fail(String(error)),
    },
  };
  const runner = createCandidateAcademyPilotRecoveryRunner({
    async execute() { events.push("production"); return empty; },
  }, {batchSize: 20, pollIntervalMs: 1, sleep: async () => assert.fail()}, input);
  assert.deepEqual(events, []);
  await runner.run(controller.signal);
  assert.deepEqual(events, ["production","connect","discovery","release","academy"]);
  assert.throws(() => createCandidateAcademyPilotRecoveryRunner(
    {async execute() {return empty;}}, {batchSize: 20, pollIntervalMs: 1},
    {...input, academy: {...input.academy, batchSize: 101}},
  ), /BATCH_SIZE_INVALID/);
});

test("the shared recovery iteration drains both providers even when a separate source fails",async()=>{
  const events:string[]=[];
  const request:AcademyExamRequest={requestId:randomUUID(),workspaceId:randomUUID(),channelProfileId:randomUUID(),
    requestedBy:randomUUID(),correlationId:randomUUID(),examId:"ORPHEE-A",packetSha256:"a".repeat(64)};
  const vpsRequest={...request,requestId:randomUUID()};
  const executor=createCollectiveAcademyRecoveryExecutor({
    pilot:{async execute(){events.push("pilot");throw new Error("fixture M0 unavailable");}},
    cloudExams:{async listProgressable(limit){assert.equal(limit,5);events.push("cloud");return [request];},
      async progress(value){assert.equal(value,request);events.push("cloud-progress");return {status:"UNCHANGED"};}},
    vpsExams:{async listProgressable(limit){assert.equal(limit,5);events.push("vps");return [vpsRequest];},
      async progress(value){assert.equal(value,vpsRequest);events.push("vps-progress");return {status:"GRADED",decision:{status:"PASSED",scores:[]}};}},
    onSourceError(source){events.push("error:"+source);},
  });
  assert.deepEqual(await executor.execute({batchSize:5}),{selectedCount:2,progressedCount:1,queuedJobCount:0,terminalizedCount:1,failures:[]});
  assert.deepEqual(events,["pilot","error:M0","cloud","cloud-progress","vps","vps-progress"]);
  await assert.rejects(executor.execute({batchSize:101}),/BATCH_SIZE_INVALID/);
});
