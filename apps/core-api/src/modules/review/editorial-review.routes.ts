import { createHash } from "node:crypto";
import { EditorialReviewAuthority, parseApprovedStoryboardV1, type CockpitRepository, type EditorialDossier,
  type EditorialReviewRepository, type EditorialReviewScope } from "@mediapilot/application";
import { DomainError, editorialReviewFailure, editorialReviewUuid, parseEditorialReviewSet, type EditorialReviewProposal } from "@mediapilot/domain";
import type { FastifyInstance, FastifyReply,FastifyRequest } from "fastify";
import type { AuthenticatedApiActor, WorkspaceBrowserScope } from "@mediapilot/application";
import { EditorialBrowserAuth,hasEditorialSessionCookie } from "../../security/editorial-browser-auth.js";
import { browserRequest } from "./editorial-browser-auth.routes.js";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { editorialReviewPage } from "./editorial-review.page.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
function exact(value:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!value || typeof value!=="object" || Array.isArray(value) || Object.keys(value).sort().join(",")!==[...keys].sort().join(",")) return editorialReviewFailure();
  return value as Record<string,unknown>;
}
function failure(reply:FastifyReply,error:unknown):FastifyReply {
  if(error instanceof ApiAccessError) return sendApiAccessError(reply,error);
  if(error instanceof DomainError) return reply.status(error.code==="EDITORIAL_REVIEW_CONFLICT"?409:error.code==="EDITORIAL_REVIEW_INTEGRITY_FAILED"?503:422).send({error:{code:error.code,message:error.message}});
  return reply.status(503).send({error:{code:"EDITORIAL_REVIEW_AUTHORITY_UNAVAILABLE",message:"Editorial review authority is unavailable."}});
}
function cockpitReviewSet(scope:EditorialReviewScope,dossier:EditorialDossier,storyboardJson:unknown) {
  if(typeof storyboardJson!=="string")return editorialReviewFailure();
  const storyboardHash=createHash("sha256").update(storyboardJson,"utf8").digest("hex");
  let storyboard;
  try { storyboard=parseApprovedStoryboardV1(storyboardJson,storyboardHash); }
  catch { return editorialReviewFailure(); }
  if(storyboard.dossierHash!==undefined && storyboard.dossierHash!==dossier.contentHash)return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
  const script=[dossier.script.hook,...dossier.script.sections.map(s=>s.heading+"\n"+s.narration),dossier.script.conclusion].join("\n\n");
  const proposals:EditorialReviewProposal[]=[];
  const scriptParts=(script.match(/[\s\S]{1,8000}/gu)??[]).map(part=>part.trim()).filter(Boolean);
  for(const [index,detail] of scriptParts.entries()) proposals.push({
    id:"script-"+(index+1),kind:"JUSTIFICATION",title:"Script · Partie "+(index+1),detail,advice:"REVIEW",adviceSource:"Dossier importé dans Core",
  });
  const units=storyboard.units.map((unit,index)=>{
    const shots=unit.scene.shots.map(shot=>(shot.durationMs/1000).toFixed(2)+" s").join(" / ");
    const layout=unit.scene.layout==="PANELS_SIMULTANEOUS"?"panneaux simultanés":"plans successifs";
    return (index+1)+". "+layout+" · "+shots+(unit.scene.graphic?" · animation documentaire":"")+
      (unit.scene.photoTransition?" · fondu au noir":"")+"\n"+unit.narration.slice(0,320);
  });
  for(let offset=0;offset<units.length;offset+=20) proposals.push({
    id:"storyboard-"+(offset+1),kind:"JUSTIFICATION",title:"Storyboard · Scènes "+(offset+1)+" à "+Math.min(offset+20,units.length),
    detail:units.slice(offset,offset+20).join("\n\n"),advice:"REVIEW",adviceSource:"Storyboard remis par l’OWNER",
  });
  return parseEditorialReviewSet({id:scope.reviewSetId,workspaceId:scope.workspaceId,channelProfileId:scope.channelProfileId,
    dossierHash:dossier.contentHash,storyboardHash,proposals});
}
export function registerEditorialReviewRoutes(app:FastifyInstance,deps:{access:ApiAccess;repository:EditorialReviewRepository;
  browserAuth?:EditorialBrowserAuth;cockpitAuth?:EditorialBrowserAuth<WorkspaceBrowserScope>;cockpitRepository?:CockpitRepository}):void {
  const authority=new EditorialReviewAuthority(deps.repository);
  const settings={bodyLimit:3_000_000,logLevel:"silent" as const};
  const headers=(reply:FastifyReply)=>reply.header("cache-control","no-store").header("referrer-policy","no-referrer").header("x-content-type-options","nosniff");
  async function authenticate(request:FastifyRequest,write:boolean):Promise<AuthenticatedApiActor>{
    if(request.routeOptions.url?.startsWith("/api/v1/cockpit/")) {
      const {actor}=await authenticateCockpitAction(request,deps.access,deps.cockpitAuth,write);
      if(!write && request.headers["sec-fetch-site"]!=="same-origin") throw new ApiAccessError("API_AUTHORIZATION_DENIED","The review must be read from the cockpit.");
      return actor;
    }
    if(request.headers.authorization!==undefined && hasEditorialSessionCookie(request.headers.cookie))throw new ApiAccessError("API_AUTHORIZATION_DENIED","Ambiguous browser and technical identities.");
    if(request.headers.authorization===undefined&&deps.browserAuth)return deps.browserAuth.authenticate({...browserRequest(request),scope:deps.browserAuth.scope,write});
    return deps.access.authenticate(request.headers.authorization);
  }
  async function authorize(request:FastifyRequest,actor:AuthenticatedApiActor,scope:EditorialReviewScope){
    if(request.routeOptions.url?.startsWith("/api/v1/cockpit/"))assertCockpitActionWorkspace(deps.cockpitAuth?.scope.workspaceId,scope.workspaceId);
    else if(request.headers.authorization===undefined&&deps.browserAuth)deps.browserAuth.assertScope(scope);
    await deps.access.requireWorkspaceRole({actor,...scope,allowedRoles:["OWNER"]});
    await deps.access.requireChannelRole({actor,...scope,allowedRoles:["OWNER"]});
    return actor;
  }
  app.get("/editorial-review",{logLevel:"silent"},async(_request,reply)=>{
    const page=editorialReviewPage();return headers(reply).header("content-security-policy",page.csp).type("text/html; charset=utf-8").send(page.html);
  });
  app.post("/api/v1/editorial-review-sets",settings,async(request,reply)=>{
    headers(reply);
    try {
      if(request.headers.authorization!==undefined&&hasEditorialSessionCookie(request.headers.cookie))throw new ApiAccessError("API_AUTHORIZATION_DENIED","Ambiguous browser and technical identities.");
      await deps.access.authenticate(request.headers.authorization);
      const set=parseEditorialReviewSet(request.body),actor=await deps.access.authenticate(request.headers.authorization);
      await deps.access.requireWorkspaceRole({actor,workspaceId:set.workspaceId,allowedRoles:["OWNER"]});
      await deps.access.requireChannelRole({actor,workspaceId:set.workspaceId,channelProfileId:set.channelProfileId,allowedRoles:["OWNER"]});
      const correlationId=deps.access.requireCorrelationId(request.headers["x-correlation-id"]);
      const status=await authority.prepare(set,{actorId:actor.userId,correlationId});
      return reply.status(status==="CREATED"?201:200).send({status,reviewSetId:set.id,validationStatus:"PENDING_REVIEW",executionStarted:false});
    } catch(error){return failure(reply,error);}
  });
  app.post<{Params:{id:string}}>("/api/v1/cockpit/videos/:id/editorial-review",settings,async(request,reply)=>{
    headers(reply);
    try {
      if(!deps.cockpitAuth || !deps.cockpitRepository?.editorialInputs) {
        return reply.status(503).send({error:{code:"EDITORIAL_REVIEW_AUTHORITY_UNAVAILABLE",message:"Editorial review authority is unavailable."}});
      }
      const { workspaceId }=deps.cockpitAuth.scope;
      const actor=await deps.cockpitAuth.authenticate({...browserRequest(request),scope:{workspaceId},write:true});
      const body=exact(request.body,["channelProfileId","dossierHash","reviewSetId","storyboardJson"]);
      const scope={workspaceId,channelProfileId:editorialReviewUuid(body.channelProfileId),reviewSetId:editorialReviewUuid(body.reviewSetId)};
      const storyId=editorialReviewUuid(request.params.id);
      if(typeof body.dossierHash!=="string" || !/^[0-9a-f]{64}$/u.test(body.dossierHash))return editorialReviewFailure();
      await authorize(request,actor,scope);
      const inputs=await deps.cockpitRepository.editorialInputs(workspaceId,storyId,body.dossierHash);
      if(!inputs || inputs.dossier.contentHash!==body.dossierHash || inputs.dossier.target.storyId!==storyId ||
        inputs.dossier.target.workspaceId!==workspaceId || inputs.dossier.target.channelProfileId!==scope.channelProfileId) {
        return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
      }
      const set=cockpitReviewSet(scope,inputs.dossier,body.storyboardJson);
      const correlationId=deps.access.requireCorrelationId(request.headers["x-correlation-id"]);
      const status=await authority.prepare(set,{actorId:actor.userId,correlationId});
      return reply.status(status==="CREATED"?201:200).send({status,reviewSetId:set.id,validationStatus:"PENDING_REVIEW",executionStarted:false});
    }catch(error){return failure(reply,error);}
  });
  const prefixes=deps.cockpitAuth?["/api/v1","/api/v1/cockpit"]:["/api/v1"];
  for(const prefix of prefixes)app.get<{Params:{reviewSetId:string}}>(prefix+"/editorial-review-sets/:reviewSetId",{logLevel:"silent"},async(request,reply)=>{
    headers(reply);
    try {
      const actor=await authenticate(request,false);
      const query=exact(request.query,["workspaceId","channelProfileId"]);
      const scope={workspaceId:editorialReviewUuid(query.workspaceId),channelProfileId:editorialReviewUuid(query.channelProfileId),reviewSetId:editorialReviewUuid(request.params.reviewSetId)};
      await authorize(request,actor,scope);
      const snapshot=await authority.read(scope);
      if(snapshot===null) return reply.status(404).send({error:{code:"EDITORIAL_REVIEW_NOT_FOUND",message:"Editorial review not found."}});
      return reply.send({...snapshot,validationStatus:"PENDING_REVIEW",executionStarted:false});
    }catch(error){return failure(reply,error);}
  });
  for(const prefix of prefixes)app.post<{Params:{reviewSetId:string}}>(prefix+"/editorial-review-sets/:reviewSetId/decisions",settings,async(request,reply)=>{
    headers(reply);
    try {
      const principal=await authenticate(request,true);
      const body=exact(request.body,["workspaceId","channelProfileId","command"]);
      const scope={workspaceId:editorialReviewUuid(body.workspaceId),channelProfileId:editorialReviewUuid(body.channelProfileId),reviewSetId:editorialReviewUuid(request.params.reviewSetId)};
      const actor=await authorize(request,principal,scope),correlationId=deps.access.requireCorrelationId(request.headers["x-correlation-id"]);
      const decision=await authority.decide(scope,body.command,{actorId:actor.userId,correlationId});
      return reply.status(201).send(decision);
    }catch(error){return failure(reply,error);}
  });
}
