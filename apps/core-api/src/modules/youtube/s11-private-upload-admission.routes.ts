import type { PostgresPublicationAttemptStore } from "@mediapilot/db";
import {
  StepExecutionError, isYoutubeUploadPrivacyStatus,
  type S11PrivateUploadAdmissionRepository, type S11PrivateUploadTarget, type S11UploadTargetV2,
} from "@mediapilot/application";
import type { FastifyInstance } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const sha=/^[0-9a-f]{64}$/u;
const ids=["workspaceId","channelProfileId","storyId","productionRunId","workflowRunId","stepRunId","platformConnectionId","artifactId"] as const;
const baseFields=[...ids,"externalChannelId","artifactSha256","privacyStatus"];
const v2Fields=[...baseFields,"metadataApprovalId","metadataApprovalHash","operationConsent","nonPrivateAuthorization"].sort().join(",");
const v1Fields=[...baseFields].sort().join(",");
function invalid(): never {
  throw new StepExecutionError({code:"S11_UPLOAD_ADMISSION_INVALID",classification:"PERMANENT",message:"Exact human-authorized upload target is required."});
}
function parse(value:unknown,v2:boolean):S11PrivateUploadTarget|S11UploadTargetV2 {
  if(!value || typeof value!=="object" || Array.isArray(value)) return invalid();
  const body=value as Record<string,unknown>;
  if(Object.keys(body).sort().join(",")!==(v2?v2Fields:v1Fields)
    || ids.some(key=>typeof body[key]!=="string" || !uuid.test(body[key] as string))
    || typeof body.externalChannelId!=="string" || !/^UC[A-Za-z0-9_-]{22}$/u.test(body.externalChannelId)
    || typeof body.artifactSha256!=="string" || !sha.test(body.artifactSha256)) return invalid();
  if (v2) {
    if (!isYoutubeUploadPrivacyStatus(body.privacyStatus)
      || typeof body.metadataApprovalId!=="string" || !uuid.test(body.metadataApprovalId)
      || typeof body.metadataApprovalHash!=="string" || !sha.test(body.metadataApprovalHash)
      || body.operationConsent!=="UPLOAD_EXACT_APPROVED_VIDEO"
      || body.nonPrivateAuthorization !== (body.privacyStatus !== "private")) return invalid();
  } else if (body.privacyStatus!=="private") return invalid();
  return body as unknown as S11PrivateUploadTarget|S11UploadTargetV2;
}
export function registerS11PrivateUploadAdmissionRoutes(app:FastifyInstance,dependencies:Readonly<{access:ApiAccess;repository:S11PrivateUploadAdmissionRepository}>):void {
  for (const [path,v2] of [
    ["/api/v1/youtube/private-upload-admissions",false],
    ["/api/v2/youtube/upload-admissions",true],
  ] as const) {
    app.post(path,{
      logLevel:"silent",bodyLimit:8192,
      errorHandler(_error,_request,reply) {
        return reply.header("cache-control","no-store").status(422).send({error:{code:"S11_UPLOAD_ADMISSION_INVALID",message:"Exact upload target is required."}});
      },
    },async(request,reply)=>{
      reply.header("cache-control","no-store");
      try {
        const actor=await dependencies.access.authenticate(request.headers.authorization);
        const body=parse(request.body,v2);
        await dependencies.access.requireChannelRole({actor,workspaceId:body.workspaceId,channelProfileId:body.channelProfileId,allowedRoles:["OWNER"]});
        const correlationId=dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]);
        const authorization=await dependencies.repository.admit({...body,actorId:actor.userId,correlationId,occurredAt:new Date()});
        return reply.status(201).send({
          stepRunId:authorization.stepRunId,jobId:authorization.jobId,
          authorizationHash:authorization.authorizationHash,privacyStatus:authorization.privacyStatus,
        });
      } catch(error) {
        if(error instanceof ApiAccessError) return sendApiAccessError(reply,error);
        const known=error instanceof StepExecutionError && ["S11_UPLOAD_ADMISSION_INVALID","S11_UPLOAD_ADMISSION_FORBIDDEN","S11_UPLOAD_ADMISSION_CONFLICT","YOUTUBE_OAUTH_REAUTH_REQUIRED","YOUTUBE_METADATA_APPROVAL_INVALID"].includes(error.code);
        const code=known ? (error as StepExecutionError).code : "S11_UPLOAD_ADMISSION_UNAVAILABLE";
        return reply.status(code==="S11_UPLOAD_ADMISSION_INVALID"||code==="YOUTUBE_METADATA_APPROVAL_INVALID"?422:code==="S11_UPLOAD_ADMISSION_FORBIDDEN"?403:code==="S11_UPLOAD_ADMISSION_UNAVAILABLE"?503:409)
          .send({error:{code,message:"Upload admission was not authorized."}});
      }
    });
  }
}

export function registerYoutubeStudioDisclosureRoute(app: FastifyInstance, dependencies: Readonly<{
  access: ApiAccess;
  repository: Pick<PostgresPublicationAttemptStore,"attestStudioDisclosure">;
}>):void {
  app.post("/api/v1/youtube/studio-disclosure-attestations",{logLevel:"silent",bodyLimit:1024},async(request,reply)=>{
    reply.header("cache-control","no-store");
    const invalid={error:{code:"YOUTUBE_STUDIO_ATTESTATION_INVALID",message:"Exact uploaded video and Studio declaration are required."}};
    try {
      const actor=await dependencies.access.authenticate(request.headers.authorization);
      const value=request.body;
      if(value===null || typeof value!=="object" || Array.isArray(value)) return reply.status(422).send(invalid);
      const payload=value as Record<string, unknown>;
      const fields=["workspaceId","channelProfileId","productionRunId","platformConnectionId"] as const;
      if(Object.keys(payload).sort().join(",") !== "channelProfileId,containsSyntheticMedia,platformConnectionId,productionRunId,videoId,workspaceId"
        || fields.some(key=>typeof payload[key]!=="string" || !uuid.test(payload[key] as string))
        || typeof payload.videoId!=="string" || !/^[A-Za-z0-9_-]{11}$/u.test(payload.videoId)
        || typeof payload.containsSyntheticMedia!=="boolean") return reply.status(422).send(invalid);
      const workspaceId=payload.workspaceId as string,channelProfileId=payload.channelProfileId as string;
      await dependencies.access.requireChannelRole({actor,workspaceId,channelProfileId,allowedRoles:["OWNER"]});
      const correlationId=dependencies.access.requireCorrelationId(request.headers["x-correlation-id"]);
      const receipt=await dependencies.repository.attestStudioDisclosure({
        actorId:actor.userId,correlationId,workspaceId,channelProfileId,
        productionRunId:payload.productionRunId as string,platformConnectionId:payload.platformConnectionId as string,
        videoId:payload.videoId,containsSyntheticMedia:payload.containsSyntheticMedia,
      });
      return reply.status(201).send({source:"YOUTUBE_STUDIO",...receipt});
    } catch(error) {
      if(error instanceof ApiAccessError) return sendApiAccessError(reply,error);
      if(error instanceof StepExecutionError && error.code==="YOUTUBE_PUBLICATION_IDENTITY_CONFLICT") {
        return reply.status(409).send({error:{code:error.code,message:"Studio attestation does not match an eligible uploaded video."}});
      }
      return reply.status(503).send({error:{code:"YOUTUBE_STUDIO_ATTESTATION_UNAVAILABLE",message:"Studio attestation could not be recorded."}});
    }
  });
}
