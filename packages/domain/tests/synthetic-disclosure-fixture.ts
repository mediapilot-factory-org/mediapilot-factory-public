import {recordSyntheticDisclosureDecisionV1} from "../src/policy-engine/synthetic-disclosure.js";

/** Explicit synthetic human decision for tests; never a production default. */
export function withSyntheticDisclosure<T extends {workspaceId:string;productionRunId:string;artifactSha256:string;channelProfileId?:string;productionReviewDecisionId?:string;finalMediaIdentity?:string;reviewerId?:string}>(
 authority:T,decision:"REQUIRED"|"NOT_REQUIRED"|"REVIEW"="NOT_REQUIRED",validUntil:string|null=null,
){
 const channelProfileId=authority.channelProfileId??"channel";
 const productionReviewDecisionId=authority.productionReviewDecisionId??"human-review";
 const finalMediaIdentity=authority.finalMediaIdentity??"approved-final-media";
 const syntheticDisclosure=recordSyntheticDisclosureDecisionV1({
  decision,reasons:["Explicit simulated editorial assessment."],mediaTypes:["AUDIO","VIDEO"],
  provider:null,model:null,validUntil,
 },{
  workspaceId:authority.workspaceId,channelProfileId,productionRunId:authority.productionRunId,
  finalMediaIdentity,finalMediaSha256:authority.artifactSha256,productionReviewDecisionId,decidedBy:authority.reviewerId??"reviewer",
 },"2026-10-01T00:00:00.000Z");
 return {...authority,channelProfileId,productionReviewDecisionId,finalMediaIdentity,syntheticDisclosure};
}
