import { parseProductionStartCommandV1, type ProductionStartRepository, type WorkspaceBrowserScope } from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance } from "fastify";
import { ApiAccess,ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { assertCockpitActionWorkspace, authenticateCockpitAction } from "../../security/cockpit-action-auth.js";
import type { EditorialBrowserAuth } from "../../security/editorial-browser-auth.js";
export function registerProductionStartRoutes(app:FastifyInstance,deps:{access:ApiAccess;repository:ProductionStartRepository;cockpitAuth?:EditorialBrowserAuth<WorkspaceBrowserScope>}):void {
 const prefixes=deps.cockpitAuth?["/api/v1","/api/v1/cockpit"]:["/api/v1"];
 for(const prefix of prefixes)app.post<{Params:{id:string};Body:unknown}>(prefix+"/stories/:id/start-production",{logLevel:"silent",bodyLimit:1_048_576},async(request,reply)=>{
  reply.header("cache-control","no-store");
  try {
   const {actor,cockpitWorkspaceId}=await authenticateCockpitAction(request,deps.access,deps.cockpitAuth);
   const body=request.body;
   const command=parseProductionStartCommandV1(body && typeof body==="object" && !Array.isArray(body)?{...body,storyId:request.params.id}:body);
   if(Object.hasOwn(body as object,"storyId"))throw new DomainError("PRODUCTION_START_INVALID","Story identity belongs to the route.");
   assertCockpitActionWorkspace(cockpitWorkspaceId,command.workspaceId);
   await deps.access.requireWorkspaceRole({actor,workspaceId:command.workspaceId,allowedRoles:["OWNER"]});
   await deps.access.requireChannelRole({actor,workspaceId:command.workspaceId,channelProfileId:command.channelProfileId,allowedRoles:["OWNER"]});
   const correlationId=deps.access.requireCorrelationId(request.headers["x-correlation-id"]);
   const receipt=await deps.repository.authorize(command,{actorId:actor.userId,correlationId});
   return reply.status(receipt.status==="AUTHORIZED"?201:200).send(receipt);
  }catch(error){
   if(error instanceof ApiAccessError)return sendApiAccessError(reply,error);
   if(error instanceof DomainError)return reply.status(error.code==="PRODUCTION_START_CONFLICT"?409:error.code==="PRODUCTION_START_NOT_ALLOWED"?403:422).send({error:{code:error.code,message:error.message}});
   return reply.status(503).send({error:{code:"PRODUCTION_START_UNAVAILABLE",message:"Production start authority is unavailable."}});
  }
 });
}
