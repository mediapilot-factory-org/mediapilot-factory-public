import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import {
  createVoiceSynthesisRequest, supertonicF1AudioMasterVoiceConfigV1, toVoiceSynthesisConfig,
  type ProductionObjectStorage, type VoiceSynthesisResult,
} from "@mediapilot/application";
import { S3ProductionObjectStorageError } from "@mediapilot/object-storage-s3";
import { RecordedNativeVoiceProvider } from "../../src/handlers/recorded-piper-voice-provider.js";
import { SupertonicVoiceCheckpoint } from "../../src/handlers/supertonic-voice-checkpoint.js";

test("the native receipt becomes successful only after one scoped PCM checkpoint, which is verified on recovery", async () => {
  const scope = { workspaceId: "workspace", channelProfileId: "channel", productionRunId: "production" };
  const receiptId = "receipt";
  const content = '<speak><mark name="first"/>Narration.</speak>';
  const config = toVoiceSynthesisConfig(supertonicF1AudioMasterVoiceConfigV1);
  const request = createVoiceSynthesisRequest({
    input: { kind:"SSML",content },config,
    limits:{maxInputCharacters:100,maxAudioBytes:100_000,timeoutMs:1_000,maxAttempts:1,attemptNumber:1},
    trace:{ operationName:"media.generate_voice",correlationId:"correlation",scriptVersionId:"script",
      inputHash:createHash("sha256").update(content).digest("hex"),voiceConfigVersion:config.version,productionRunId:scope.productionRunId },
  });
  const wav = Buffer.alloc(4844);
  wav.write("RIFF",0); wav.writeUInt32LE(wav.length-8,4); wav.write("WAVEfmt ",8); wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(24000,24); wav.writeUInt32LE(48000,28);
  wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write("data",36); wav.writeUInt32LE(wav.length-44,40);
  const result: VoiceSynthesisResult = {
    audio:{bytes:wav,durationMs:100,encoding:"WAV_PCM_S16LE",sampleRateHertz:24_000},timepoints:[{markName:"first",timeMs:0}],
    usage:{inputCharacters:request.inputCharacters,billableCharacters:0},metadata:{provider:"SUPERTONIC"},
  };
  const track: string[] = [];
  const stored: { bytes?: Buffer } = {};
  let receipt: { objectKey: string; sha256:string; sizeBytes:number } | null = null;
  let downloadAttempts = 0;
  let unavailableReads = 0;
  let interruptedStream = false;
  const storage: Pick<ProductionObjectStorage, "putIfAbsent" | "download"> = {
    async putIfAbsent({ body,...object }) {
      track.push("put");
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      stored.bytes = Buffer.concat(chunks);
      return {outcome:"CREATED",object};
    },
    async download(key) {
      assert.equal(key,receipt?.objectKey);
      downloadAttempts++;
      if (unavailableReads > 0) {
        unavailableReads--;
        throw new S3ProductionObjectStorageError("S3_PROVIDER_REJECTED", "Test storage outage.");
      }
      assert.ok(stored.bytes);
      if (interruptedStream) {
        interruptedStream = false;
        const partial = stored.bytes.subarray(0, 100);
        return Readable.from((async function* () {
          yield partial;
          throw Object.assign(new Error("Test socket reset after receiving data."), { code: "ECONNRESET" });
        })());
      }
      return Readable.from([stored.bytes]);
    },
  };
  const checkpoint = new SupertonicVoiceCheckpoint(storage, {
    async readSupertonicCheckpoint(at, id, actual) {
      assert.deepEqual(at,scope);
      assert.equal(id,receiptId);
      assert.equal(actual,request);
      return receipt ? { ...receipt,durationMs:100,timepoints:result.timepoints } : null;
    },
  }, scope);
  const recorder = new RecordedNativeVoiceProvider({
    async synthesize() { track.push("synthesize"); return result; },
  },{
    async start() { track.push("reserve"); return receiptId; },
    async finish(_scope,_id,outcome) {
      assert.ok("checkpoint" in outcome && outcome.checkpoint);
      track.push("commit");
      receipt = outcome.checkpoint;
    },
  },scope,"SUPERTONIC",checkpoint);
  await assert.rejects(checkpoint.read(receiptId,request),/No exact native voice checkpoint/u);
  assert.equal(await recorder.synthesize(request),result);
  assert.deepEqual(track,["reserve","synthesize","put","commit"]);
  unavailableReads = 1;
  const reconstructed = await checkpoint.read(receiptId,request);
  assert.equal(downloadAttempts,2);
  assert.deepEqual(Buffer.from(reconstructed.audio.bytes),wav);
  assert.deepEqual(reconstructed.timepoints,result.timepoints);
  interruptedStream = true;
  assert.deepEqual(Buffer.from((await checkpoint.read(receiptId,request)).audio.bytes),wav);
  assert.equal(downloadAttempts,4);
  assert.deepEqual(track,["reserve","synthesize","put","commit"]);
  assert.ok(stored.bytes);
  stored.bytes.writeInt16LE(20,44);
  await assert.rejects(checkpoint.read(receiptId,request),/bytes diverge/u);
  assert.equal(downloadAttempts,5);
  unavailableReads = 3;
  await assert.rejects(checkpoint.read(receiptId,request),{code:"S3_PROVIDER_REJECTED"});
  assert.equal(downloadAttempts,7);
  assert.deepEqual(track,["reserve","synthesize","put","commit"]);
});
