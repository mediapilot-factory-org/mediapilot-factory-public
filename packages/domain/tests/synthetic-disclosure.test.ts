import assert from "node:assert/strict";
import test from "node:test";
import {assertSyntheticDisclosureDecisionV1,recordSyntheticDisclosureDecisionV1,rehydrateSyntheticDisclosureDecisionV1} from "../src/policy-engine/synthetic-disclosure.js";
const binding={workspaceId:"workspace",channelProfileId:"channel",productionRunId:"production",finalMediaIdentity:"final-media",finalMediaSha256:"a".repeat(64),productionReviewDecisionId:"review",decidedBy:"reviewer"};
const at="2026-10-01T00:00:00.000Z";
const request={decision:"REQUIRED",reasons:["Realistic altered event assessed by a human."],mediaTypes:["VIDEO"],provider:null,model:null,validUntil:null};
test("human REQUIRED and NOT_REQUIRED map explicitly; TTS never infers either choice",()=>{
 for(const decision of ["REQUIRED","NOT_REQUIRED"] as const){
  const d=recordSyntheticDisclosureDecisionV1({...request,decision,mediaTypes:["AUDIO"]},binding,at);
  assert.equal(d.containsSyntheticMedia,decision==="REQUIRED");
  assert.equal(assertSyntheticDisclosureDecisionV1(d,binding,new Date(at)).contentHash,d.contentHash);
  assert.deepEqual(rehydrateSyntheticDisclosureDecisionV1(JSON.parse(JSON.stringify(d))),d);
 }
});
test("REVIEW and absent/UNKNOWN/malformed decisions cannot authorize an external effect",()=>{
 const unresolved=recordSyntheticDisclosureDecisionV1({...request,decision:"REVIEW"},binding,at);
 for(const d of [unresolved,undefined,null,{}, {...unresolved,decision:"UNKNOWN"}])
  assert.throws(()=>assertSyntheticDisclosureDecisionV1(d,binding,new Date(at)),{code:"SYNTHETIC_DISCLOSURE_INVALID"});
 for(const r of [{...request,decision:"UNKNOWN"},{...request,decidedBy:"forged"},{...request,reasons:[]},{...request,mediaTypes:["TEXT"]},{...request,validUntil:at}])
  assert.throws(()=>recordSyntheticDisclosureDecisionV1(r,binding,at));
});
test("every authority binding, decision version and hash is enforced",()=>{
 const d=recordSyntheticDisclosureDecisionV1(request,binding,at);
 for(const key of Object.keys(binding) as (keyof typeof binding)[])
  assert.throws(()=>assertSyntheticDisclosureDecisionV1(d,{...binding,[key]:key==="finalMediaSha256"?"b".repeat(64):"another"},new Date(at)));
 for(const mutation of [{decision:"NOT_REQUIRED"},{containsSyntheticMedia:false},{ruleVersion:"other"},{contentHash:"b".repeat(64)},{reasons:["different"]},{decidedBy:"forged"},{mediaTypes:["IMAGE"]}])
  assert.throws(()=>assertSyntheticDisclosureDecisionV1({...d,...mutation},binding,new Date(at)));
 // JSONB key order cannot change the meaning/hash of the human snapshot.
 assert.deepEqual(rehydrateSyntheticDisclosureDecisionV1(Object.fromEntries(Object.entries(d).reverse())),d);
});
test("explicit human expiry is enforced at its exact boundary; no arbitrary automatic TTL",()=>{
 const d=recordSyntheticDisclosureDecisionV1({...request,validUntil:"2026-10-02T00:00:00.000Z"},binding,at);
 assertSyntheticDisclosureDecisionV1(d,binding,new Date("2026-10-01T23:59:59.999Z"));
 assert.throws(()=>assertSyntheticDisclosureDecisionV1(d,binding,new Date(d.validUntil!)));
 assert.throws(()=>assertSyntheticDisclosureDecisionV1(d,binding,new Date("2026-09-30")));
 const indefinite=recordSyntheticDisclosureDecisionV1(request,binding,at);
 assertSyntheticDisclosureDecisionV1(indefinite,binding,new Date("2099-01-01"));
});
