import assert from "node:assert/strict";
import test from "node:test";
import { EditorialReviewAuthority, type EditorialReviewRepository } from "../../src/editorial-review/editorial-review.js";
import { parseEditorialReviewSet, editorialReviewHash } from "@mediapilot/domain";
const id="22222222-2222-4222-8222-222222222222";
const set=parseEditorialReviewSet({id,workspaceId:id,channelProfileId:id,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:[{id:"p1",kind:"RETOUCH",title:"Title",detail:"Detail",advice:"FAVORABLE",adviceSource:"Evidence"}]});
const scope={workspaceId:id,channelProfileId:id,reviewSetId:id};
test("reads verify durable content, history and head before exposing favorable advice",async()=>{
 const repo={async read(){return {set,setHash:editorialReviewHash(set),history:[],head:null,count:0};}} as unknown as EditorialReviewRepository;
 const result=await new EditorialReviewAuthority(repo).read(scope);
 assert.equal(result?.history.length,0);
 assert.equal(result?.set.proposals[0]?.advice,"FAVORABLE");
});
test("corrupt durable head and scope mismatch fail closed",async()=>{
 for(const change of [{head:"c".repeat(64)},{count:1},{setHash:"c".repeat(64)},{set:{...set,workspaceId:"33333333-3333-4333-8333-333333333333"}}]){
 const repo={async read(){return {set,setHash:editorialReviewHash(set),history:[],head:null,count:0,...change};}} as unknown as EditorialReviewRepository;
 await assert.rejects(()=>new EditorialReviewAuthority(repo).read(scope));
 }
});
