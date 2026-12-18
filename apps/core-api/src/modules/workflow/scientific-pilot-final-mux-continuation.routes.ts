import { assertScientificPilotFinalMuxContinuationRequestV1, type ScientificPilotFinalMuxContinuationRepository } from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import type { FastifyInstance } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

export function registerScientificPilotFinalMuxContinuationRoutes(app:FastifyInstance,dependencies:Readonly<{access:ApiAccess;repository:ScientificPilotFinalMuxContinuationRepository}>):void {
  app.post<{Params:{workflowRunId:string;stepRunId:string};Body:unknown}>(
    "/api/v1/workflows/:workflowRunId/steps/:stepRunId/scientific-final-mux-continuation",
    {logLevel:"silent",bodyLimit:8192,errorHandler(_error,_request,reply){
      return reply.header("cache-control","no-store").status(422).send({error:{code:"RENDER_VIDEO_CONTINUATION_INVALID",message:"Exact continuation request is required."}});
    }},async(request,reply)=>{
      reply.header("cache-control","no-store");
      try {
        const actor=await dependencies.access.authenticate(request.headers.authorization);
        const body=request.body;
        if(!body || typeof body!=="object" || Array.isArray(body))throw new DomainError("RENDER_VIDEO_CONTINUATION_INVALID","Exact continuation request is required.");
        const value=body as Record<string,unknown>,fields=["workspaceId","expectedVersion","reason","sourceRevision","deploymentRevision"];
        if(Object.keys(value).length!==fields.length || Object.keys(value).some(key=>!fields.includes(key)))
          throw new DomainError("RENDER_VIDEO_CONTINUATION_INVALID","Exact continuation request is required.");
        const input={workspaceId:value.workspaceId as string,workflowRunId:request.params.workflowRunId,stepRunId:request.params.stepRunId,
          expectedVersion:value.expectedVersion as number,reason:value.reason as string,sourceRevision:value.sourceRevision as string,
          deploymentRevision:value.deploymentRevision as string,requestedBy:actor.userId,
          correlationId:dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]),now:new Date()};
        assertScientificPilotFinalMuxContinuationRequestV1(input);
        await dependencies.access.requireWorkspaceRole({actor,workspaceId:input.workspaceId,allowedRoles:["OWNER"]});
        const receipt=await dependencies.repository.admit(input);
        return reply.status(201).send({...receipt,continuationAdmitted:true});
      } catch(error) {
        if(error instanceof ApiAccessError)return sendApiAccessError(reply,error);
        if(error instanceof DomainError){
          const known=["RENDER_VIDEO_CONTINUATION_CONFLICT","RENDER_VIDEO_CONTINUATION_NOT_ALLOWED","RENDER_VIDEO_CONTINUATION_INVALID"];
          if(known.includes(error.code))return reply.status(error.code.endsWith("CONFLICT")?409:error.code.endsWith("NOT_ALLOWED")?403:422)
            .send({error:{code:error.code,message:"Scientific pilot continuation was not admitted."}});
        }
        return reply.status(503).send({error:{code:"SCIENTIFIC_PILOT_CONTINUATION_UNAVAILABLE",message:"Scientific pilot continuation is unavailable."}});
      }
    });
}
