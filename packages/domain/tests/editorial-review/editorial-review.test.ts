import assert from "node:assert/strict";
import test from "node:test";
import * as review from "../../src/editorial-review/editorial-review.js";
const id="22222222-2222-4222-8222-222222222222";
const input={id,workspaceId:id,channelProfileId:id,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:[{id:"p1",kind:"RETOUCH",title:"Title",detail:"Detail",advice:"FAVORABLE",adviceSource:"Prepared evidence"}]};
test("favorable advice prepares an immutable set with no OWNER decision",()=>{
 const mutable=structuredClone(input);
 const value=review.parseEditorialReviewSet(mutable);
 assert.equal(value.proposals[0]?.advice,"FAVORABLE");
 assert.deepEqual(review.verifyEditorialReviewHistory(value,[]),[]);
 mutable.proposals[0]!.title="Changed";
 assert.equal(value.proposals[0]?.title,"Title");
});
test("invalid hashes, duplicate proposals and unknown fields fail closed",()=>{
 for(const value of [{...input,dossierHash:"bad"},{...input,proposals:[input.proposals[0],input.proposals[0]]},{...input,approved:true}]) assert.throws(()=>review.parseEditorialReviewSet(value));
});
test("decisions bind individual proposal, exact hashes, previous head and authenticated actor",()=>{
 const set=review.parseEditorialReviewSet(input);
 let history: review.EditorialReviewDecision[]=[];
 for(const decision of ["ACCEPT","CORRECT","REJECT"] as const){
 const command=review.parseEditorialReviewCommand({commandId:crypto.randomUUID(),proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:history.at(-1)?.hash??null,decision,reason:"Explicit OWNER reason"});
 const record=review.createEditorialReviewDecision(set,history,command,id,"2026-11-04T12:00:00.000Z");
 history=[...history,record];
 assert.equal(review.verifyEditorialReviewHistory(set,history).at(-1)?.decision,decision);
 }
 assert.throws(()=>review.verifyEditorialReviewHistory(set,[{...history[0]!,reason:"Altered"},...history.slice(1)]));
 const stale=review.parseEditorialReviewCommand({commandId:crypto.randomUUID(),proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Reason"});
 assert.throws(()=>review.createEditorialReviewDecision(set,history,stale,id,"2026-11-04T12:00:00.000Z"),{code:"EDITORIAL_REVIEW_CONFLICT"});
});
test("unknown decisions and empty reasons fail closed",()=>{
 const base={commandId:id,proposalId:"p1",dossierHash:input.dossierHash,storyboardHash:input.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Reason"};
 for(const command of [{...base,decision:"PASS"},{...base,reason:""},{...base,actorId:id}]) assert.throws(()=>review.parseEditorialReviewCommand(command));
});


test("exact target binding rejects unknown proposals and changed dossier/storyboard hashes",()=>{
 const set=review.parseEditorialReviewSet(input);
 const base={commandId:crypto.randomUUID(),proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Explicit reason"};
 for(const change of [{proposalId:"unknown"},{dossierHash:"c".repeat(64)},{storyboardHash:"c".repeat(64)}]){
 const command=review.parseEditorialReviewCommand({...base,...change});
 assert.throws(()=>review.createEditorialReviewDecision(set,[],command,id,"2026-11-04T12:00:00.000Z"),{code:"EDITORIAL_REVIEW_TARGET_MISMATCH"});
 }
});
test("history rejects unknown fields, reordered records, duplicate commands and changed proposal content",()=>{
 const set=review.parseEditorialReviewSet(input);
 const command=review.parseEditorialReviewCommand({commandId:crypto.randomUUID(),proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Reason"});
 const first=review.createEditorialReviewDecision(set,[],command,id,"2026-11-04T12:00:00.000Z");
 const second=review.createEditorialReviewDecision(set,[first],{...command,commandId:crypto.randomUUID(),expectedHead:first.hash},id,"2026-11-04T12:01:00.000Z");
 for(const history of [[{...first,extra:true}],[second,first],[first,first]]) assert.throws(()=>review.verifyEditorialReviewHistory(set,history),{code:"EDITORIAL_REVIEW_INTEGRITY_FAILED"});
 const changed=review.parseEditorialReviewSet({...set,proposals:[{...set.proposals[0]!,detail:"Changed proposal"}]});
 assert.throws(()=>review.verifyEditorialReviewHistory(changed,[first]),{code:"EDITORIAL_REVIEW_INTEGRITY_FAILED"});
});
test("readable multiline detail and OWNER justification remain exact in the immutable chain",()=>{
 const set=review.parseEditorialReviewSet({...input,proposals:[{...input.proposals[0]!,detail:"First paragraph\nSecond paragraph"}]});
 const command=review.parseEditorialReviewCommand({commandId:crypto.randomUUID(),proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"CORRECT",reason:"First reason\nSecond reason"});
 const decision=review.createEditorialReviewDecision(set,[],command,id,"2026-11-04T12:00:00.000Z");
 assert.equal(decision.reason,"First reason\nSecond reason");
 assert.equal(review.verifyEditorialReviewHistory(set,[decision])[0]?.hash,decision.hash);
});
