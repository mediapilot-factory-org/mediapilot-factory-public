import { assertRenderVideoRecoveryRequestV1, type RenderVideoRecoveryRepository } from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

export function registerRenderVideoRecoveryRoutes(
  app: FastifyInstance,
  dependencies: Readonly<{ access: ApiAccess; repository: RenderVideoRecoveryRepository }>,
): void {
  app.post<{Params:{workflowRunId:string;stepRunId:string};Body:unknown}>(
    "/api/v1/workflows/:workflowRunId/steps/:stepRunId/video-recovery",
    async (request, reply) => {
      try {
        const actor=await dependencies.access.authenticate(request.headers.authorization);
        if(request.body===null || typeof request.body!=="object" || Array.isArray(request.body)) {
          throw new DomainError("RENDER_VIDEO_RECOVERY_INVALID","Recovery body must be an object.");
        }
        const body=request.body as Record<string,unknown>;
        const keys=["workspaceId","expectedVersion","reason"];
        if(Object.keys(body).length!==keys.length || Object.keys(body).some(key=>!keys.includes(key))) {
          throw new DomainError("RENDER_VIDEO_RECOVERY_INVALID","Recovery body fields are invalid.");
        }
        const input={workspaceId:body["workspaceId"] as string,workflowRunId:request.params.workflowRunId,
          stepRunId:request.params.stepRunId,expectedVersion:body["expectedVersion"] as number,
          reason:body["reason"] as string,requestedBy:actor.userId,
          correlationId:dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]),now:new Date()};
        assertRenderVideoRecoveryRequestV1(input);
        await dependencies.access.requireWorkspaceRole({actor,workspaceId:input.workspaceId,allowedRoles:["OWNER","OPERATOR"]});
        const result=await dependencies.repository.recover(input);
        return reply.send({...result,retryTriggered:true});
      } catch(error) {
        if(error instanceof ApiAccessError) return sendApiAccessError(reply,error);
        if(error instanceof DomainError) {
          const status=error.code==="RENDER_VIDEO_RECOVERY_CONFLICT"?409:
            error.code==="RENDER_VIDEO_RECOVERY_NOT_ALLOWED"?403:422;
          return reply.status(status).send({error:{code:error.code,message:error.message}});
        }
        throw error;
      }
    });
}