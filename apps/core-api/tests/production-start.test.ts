import { dossierContentHash } from "@mediapilot/application";
import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { FakeApiActorRepository,testActorId,testAuthorization } from "./fake-api-actor.js";
const workspaceId="11111111-1111-4111-8111-111111111111",channelProfileId="11111111-1111-4111-8111-111111111112",storyId="11111111-1111-4111-8111-111111111113";
const sourceDossier={schemaVersion:"editorial-dossier.v1",script:{hook:"Reviewed"},target:{storyId:"offline"},contentHash:""};sourceDossier.contentHash=dossierContentHash(sourceDossier);
const body={workspaceId,channelProfileId,commandId:"11111111-1111-4111-8111-111111111114",expectedStoryVersion:2,expectedFactsVersion:1,reviewSetId:"11111111-1111-4111-8111-111111111115",expectedReviewHead:"1".repeat(64),expectedSetHash:"2".repeat(64),dossierHash:sourceDossier.contentHash,sourceDossier,editorialDossierContentHash:"5".repeat(64),storyboardHash:"4".repeat(64),maximumMinor:50,currency:"EUR",reason:"Démarrage autorisé pour cette cible exacte"};
const url=`/api/v1/stories/${storyId}/start-production`,headers={authorization:testAuthorization,"x-correlation-id":"11111111-1111-4111-8111-111111111116"};
test("only a distinct authenticated OWNER production-start command reaches durable authorization",async()=>{
 const inputs:any[]=[];
 const repository={async authorize(command:any,actor:any){inputs.push({command,actor});return {status:"AUTHORIZED" as const,commandId:command.commandId,kickoffReceiptId:"11111111-1111-4111-8111-111111111117",runtimeCreatedByCommand:false as const};}};
 for(const role of ["VIEWER","OWNER"] as const){
  const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(role),productionStartRepository:repository});
  try {
   assert.equal((await app.inject({method:"POST",url,payload:body})).statusCode,401);
   const response=await app.inject({method:"POST",url,headers,payload:body});
   assert.equal(response.statusCode,role==="OWNER"?201:403);
   if(role==="OWNER"){assert.equal(response.json().runtimeCreatedByCommand,false);assert.equal(inputs[0].actor.actorId,testActorId);assert.equal(inputs[0].actor.correlationId,headers["x-correlation-id"]);assert.equal(inputs[0].command.storyId,storyId);assert.equal(inputs[0].command.maximumMinor,50);}
  }finally{await app.close();}
 }
 assert.equal(inputs.length,1);
});
test("malformed or caller-injected start authority never reaches persistence",async()=>{
 let calls=0;const repository={async authorize(){calls++;throw Error("must not reach");}};
 const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository("OWNER"),productionStartRepository:repository});
 try {
  for(const patch of [{sourceDossier:{}},{editorialDossierContentHash:"invalid"},{actorId:testActorId},{approved:true},{maximumMinor:0},{maximumMinor:1.5},{currency:"eur"},{expectedStoryVersion:0},{expectedReviewHead:null},{storyboardHash:"bad"},{reviewSetId:"other"},{reason:" "}]) assert.equal((await app.inject({method:"POST",url,headers,payload:{...body,...patch}})).statusCode,422);
  assert.equal(calls,0);
 }finally{await app.close();}
});
