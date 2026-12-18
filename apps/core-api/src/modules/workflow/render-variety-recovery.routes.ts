import { assertRenderVarietyRecoveryRequestV1, type RenderVarietyRecoveryRepository } from "@mediapilot/application";
import type { RenderVarietyRecoveryResponse } from "@mediapilot/contracts";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

export function registerRenderVarietyRecoveryRoutes(app: FastifyInstance,
  dependencies: Readonly<{access:ApiAccess; repository:RenderVarietyRecoveryRepository}>): void {
  app.post<{Params:{workflowRunId:string;stepRunId:string};Body:unknown}>(
    "/api/v1/workflows/:workflowRunId/steps/:stepRunId/variety-recovery",async(request,reply)=>{
      try {
        const actor=await dependencies.access.authenticate(request.headers.authorization);
        if(request.body===null || typeof request.body!=="object" || Array.isArray(request.body)) {
          throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID","Recovery body must be an object.");
        }
        const body=request.body as Record<string,unknown>;
        const preparing=Object.hasOwn(body,"prepareReview");
        const reviewed=Object.hasOwn(body,"reviewSetId");
        if(preparing && reviewed) throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID","Preparation cannot grant recovery.");
        const keys=["workspaceId","expectedVersion","sourceSnapshotHash","reason",...(preparing?["prepareReview"]:reviewed?["reviewSetId"]:[])];
        if(Object.keys(body).length!==keys.length || Object.keys(body).some(key=>!keys.includes(key))) {
          throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID","Recovery body fields are invalid.");
        }
        const input={workspaceId:body["workspaceId"] as string,workflowRunId:request.params.workflowRunId,
          stepRunId:request.params.stepRunId,expectedVersion:body["expectedVersion"] as number,
          sourceSnapshotHash:body["sourceSnapshotHash"] as string,reason:body["reason"] as string,
          ...(reviewed?{reviewSetId:body["reviewSetId"] as string}:{}),
          requestedBy:actor.userId,correlationId:dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]),now:new Date()};
        assertRenderVarietyRecoveryRequestV1(input);
        await dependencies.access.requireWorkspaceRole({actor,workspaceId:input.workspaceId,allowedRoles:preparing||reviewed?["OWNER"]:["OWNER","OPERATOR"]});
        if(preparing) {
          const preparation=body["prepareReview"];
          if(!preparation || typeof preparation!=="object" || Array.isArray(preparation) || Object.keys(preparation).sort().join(",")!=="dossierHash,reviewSetId,storyboardHash") throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID","Invalid review preparation target.");
          const target=preparation as Record<string,unknown>;
          if(!dependencies.repository.prepareReview) throw new DomainError("RENDER_VARIETY_RECOVERY_NOT_ALLOWED","Review preparation is unavailable.");
          const prepared=await dependencies.repository.prepareReview({...input,reviewSetId:target["reviewSetId"] as string,dossierHash:target["dossierHash"] as string,storyboardHash:target["storyboardHash"] as string});
          return reply.status(prepared.status==="CREATED"?201:200).send({status:prepared.status,reviewSetId:prepared.set.id,validationStatus:"PENDING_REVIEW",executionStarted:false,retryTriggered:false,
            reviewUrl:"/editorial-review?"+new URLSearchParams({workspaceId:prepared.set.workspaceId,channelProfileId:prepared.set.channelProfileId,reviewSetId:prepared.set.id})});
        }
        const result=await dependencies.repository.authorize(input);
        const response:RenderVarietyRecoveryResponse={schemaVersion:result.schemaVersion,workspaceId:result.workspaceId,
          workflowRunId:result.workflowRunId,stepRunId:result.buildStepRunId,sourceSnapshotHash:result.sourceSnapshotHash,
          evidenceHash:result.evidenceHash,downgradedSceneIds:result.downgradedSceneIds,
          expectedFreezeHash:result.expectedFreezeHash,nextAttemptNumber:result.nextAttemptNumber,approvedAt:result.approvedAt,retryTriggered:false};
        return reply.send(response);
      } catch(error) {
        if(error instanceof ApiAccessError) return sendApiAccessError(reply,error);
        if(error instanceof DomainError) {
          const status=error.code==="RENDER_VARIETY_RECOVERY_CONFLICT"?409:
            error.code==="RENDER_VARIETY_RECOVERY_NOT_ALLOWED"?403:422;
          return reply.status(status).send({error:{code:error.code,message:error.message}});
        }
        throw error;
      }
    });
}
