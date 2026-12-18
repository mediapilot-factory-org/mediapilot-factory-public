import assert from "node:assert/strict";
import test from "node:test";

import {
  createAudioMasterGenerationKey,
  createVoiceSynthesisRequest,
  officialGoogleNeural2SsmlBillingPolicyV1,
  officialGoogleNeural2TtsPricingPolicyV1,
  officialGoogleNeural2TtsQuotaPolicyV1,
  RecordedTTSVoiceProvider,
  VoiceProviderError,
  type ExecuteMeasuredTTSInput,
  type TTSGenerationRuntimeAuthority,
} from "../../src/index.js";

const productionRunId="81000000-0000-4000-8000-000000000001";
const inputHash="a".repeat(64);
function request(scoped:boolean) {
  return createVoiceSynthesisRequest({
    input:{kind:"SSML",content:"<speak>Approved narration.</speak>"},
    config:{version:"voice-v1",profileKey:"main",languageCode:"fr-FR",speakingRate:1,pitchSemitones:0,volumeGainDb:0,audioEncoding:"WAV_PCM_S16LE",sampleRateHertz:24000},
    limits:{maxInputCharacters:1000,maxAudioBytes:10000,timeoutMs:1000,attemptNumber:1,maxAttempts:1},
    trace:{operationName:"media.generate_voice",correlationId:"approved-editorial-correlation",inputHash,
      scriptVersionId:"approved-script",voiceConfigVersion:"voice-v1",...(scoped?{productionRunId}:{})},
  });
}

test("recorded TTS resolves the acquired successor key and rejects foreign production authority before recording",async()=>{
  const reachedRecorder=new Error("Disposable recorder reached");
  const recorded:ExecuteMeasuredTTSInput[]=[];
  let selected:TTSGenerationRuntimeAuthority|null=null;
  const provider=new RecordedTTSVoiceProvider({
    async execute(input) {recorded.push(input);throw reachedRecorder;},
  },{
    async findForSynthesis(input) {
      assert.equal(input.generationKey,selected?.generationKey);
      return selected;
    },
  },{
    async resolve(){return {quotaScopeKey:"disposable-test",quotaPeriod:"2026-11",scopeAuthority:"DEDICATED"};},
  },{
    providerIdentity:{providerName:"GOOGLE",family:"NEURAL2",sku:"disposable-sku"},
    billingPolicy:officialGoogleNeural2SsmlBillingPolicyV1,
    pricingPolicy:officialGoogleNeural2TtsPricingPolicyV1,
    quotaPolicy:officialGoogleNeural2TtsQuotaPolicyV1,
  });
  for(const scoped of [false,true]) {
    const value=request(scoped);
    assert.equal(value.trace.productionRunId,scoped?productionRunId:undefined);
    selected={
      workspaceId:"disposable-workspace",productionRunId,generationId:"disposable-generation",
      generationKey:createAudioMasterGenerationKey({scriptVersionId:value.trace.scriptVersionId,voiceConfigVersion:value.trace.voiceConfigVersion,ssmlHash:inputHash,...(scoped?{productionRunId}:{})}),
      correlationId:value.trace.correlationId,scriptVersionId:value.trace.scriptVersionId,voiceConfigVersion:value.trace.voiceConfigVersion,
      voiceConfigHash:"b".repeat(64),ssmlHash:inputHash,
    };
    await assert.rejects(provider.synthesize(value),(error)=>error===reachedRecorder);
    assert.equal(recorded.at(-1)?.productionRunId,productionRunId);
    assert.equal(recorded.at(-1)?.request.trace.productionRunId,scoped?productionRunId:undefined);
  }
  assert.equal(recorded.length,2);
  selected={...selected!,productionRunId:"foreign-production"};
  await assert.rejects(provider.synthesize(request(true)),(error)=>error instanceof VoiceProviderError&&error.code==="TTS_GENERATION_AUTHORITY_UNAVAILABLE");
  assert.equal(recorded.length,2);
});
