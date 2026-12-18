import {createHash} from "node:crypto";
import {DomainError} from "../errors.js";

export const syntheticDisclosureRuleVersionV1="ADR-021.2026-07-15" as const;
export interface SyntheticDisclosureRequestV1 {
 readonly decision:"REQUIRED"|"NOT_REQUIRED"|"REVIEW";
 readonly reasons:readonly string[];
 readonly mediaTypes:readonly ("AUDIO"|"IMAGE"|"VIDEO")[];
 readonly provider:string|null; readonly model:string|null;
 /** Explicit human limit when present; ADR-021 prescribes no automatic TTL. */
 readonly validUntil:string|null;
}
export interface SyntheticDisclosureBindingV1 {
 readonly workspaceId:string; readonly channelProfileId:string; readonly productionRunId:string;
 readonly finalMediaIdentity:string; readonly finalMediaSha256:string;
 readonly productionReviewDecisionId:string; readonly decidedBy:string;
}
export interface SyntheticDisclosureDecisionV1 extends SyntheticDisclosureRequestV1,SyntheticDisclosureBindingV1 {
 readonly schemaVersion:"synthetic-disclosure-decision.v1";
 readonly ruleVersion:typeof syntheticDisclosureRuleVersionV1;
 readonly decidedAt:string; readonly containsSyntheticMedia:boolean|null; readonly contentHash:string;
}
function invalid():never {
 throw new DomainError("SYNTHETIC_DISCLOSURE_INVALID","Exact human synthetic disclosure authority is invalid or unavailable.");
}
function object(value:unknown,keys:readonly string[]):Record<string,unknown>{
 if(value===null||typeof value!=="object"||Array.isArray(value)
  ||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return invalid();
 const names=Reflect.ownKeys(value);
 if(names.some(k=>typeof k!=="string")||names.length!==keys.length
  ||keys.some(k=>!Object.hasOwn(value,k)))return invalid();
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!("value" in d)||!d.enumerable)return invalid();}
 return value as Record<string,unknown>;
}
function text(value:unknown,max=128):string {
 if(typeof value!=="string"||value.length===0||value.length>max||value.trim()!==value
  ||/[\u0000-\u001f\u007f]/u.test(value))return invalid();
 return value;
}
function instant(value:unknown):string {
 const s=text(value,32);if(!Number.isFinite(Date.parse(s))||new Date(s).toISOString()!==s)return invalid();return s;
}
const requestKeys=["decision","reasons","mediaTypes","provider","model","validUntil"] as const;
const bindingKeys=["workspaceId","channelProfileId","productionRunId","finalMediaIdentity","finalMediaSha256","productionReviewDecisionId","decidedBy"] as const;
/** Records the existing ADR-021 human choice; does not infer a decision from a provider, TTS or QC. */
export function recordSyntheticDisclosureDecisionV1(request:unknown,binding:SyntheticDisclosureBindingV1,decidedAt:string):SyntheticDisclosureDecisionV1 {
 const raw=object(request,requestKeys);object(binding,bindingKeys);
 if(!["REQUIRED","NOT_REQUIRED","REVIEW"].includes(raw.decision as string))return invalid();
 if(!Array.isArray(raw.reasons)||raw.reasons.length<1||raw.reasons.length>10)return invalid();
 const reasons=raw.reasons.map(v=>text(v,512));if(new Set(reasons).size!==reasons.length)return invalid();
 if(!Array.isArray(raw.mediaTypes)||raw.mediaTypes.length<1||raw.mediaTypes.length>3
  ||raw.mediaTypes.some(v=>!["AUDIO","IMAGE","VIDEO"].includes(v))||new Set(raw.mediaTypes).size!==raw.mediaTypes.length)return invalid();
 const at=instant(decidedAt),until=raw.validUntil===null?null:instant(raw.validUntil);
 if(until!==null&&Date.parse(until)<=Date.parse(at))return invalid();
 if(typeof binding.finalMediaSha256!=="string"||!/^[0-9a-f]{64}$/u.test(binding.finalMediaSha256))return invalid();
 const payload={
  schemaVersion:"synthetic-disclosure-decision.v1" as const,ruleVersion:syntheticDisclosureRuleVersionV1,
  workspaceId:text(binding.workspaceId),channelProfileId:text(binding.channelProfileId),
  productionRunId:text(binding.productionRunId),finalMediaIdentity:text(binding.finalMediaIdentity,256),
  finalMediaSha256:binding.finalMediaSha256,productionReviewDecisionId:text(binding.productionReviewDecisionId),
  decidedBy:text(binding.decidedBy),decidedAt:at,decision:raw.decision as SyntheticDisclosureRequestV1["decision"],
  reasons:Object.freeze(reasons),mediaTypes:Object.freeze([...raw.mediaTypes].sort()) as SyntheticDisclosureRequestV1["mediaTypes"],
  provider:raw.provider===null?null:text(raw.provider),model:raw.model===null?null:text(raw.model),
  validUntil:until,containsSyntheticMedia:raw.decision==="REVIEW"?null:raw.decision==="REQUIRED",
 };
 return Object.freeze({...payload,contentHash:createHash("sha256").update(JSON.stringify(payload)).digest("hex")});
}
export function rehydrateSyntheticDisclosureDecisionV1(value:unknown):SyntheticDisclosureDecisionV1 {
 const raw=object(value,["schemaVersion","ruleVersion",...bindingKeys,"decidedAt",...requestKeys,"containsSyntheticMedia","contentHash"]);
 if(raw.schemaVersion!=="synthetic-disclosure-decision.v1"||raw.ruleVersion!==syntheticDisclosureRuleVersionV1)return invalid();
 const binding=Object.fromEntries(bindingKeys.map(k=>[k,raw[k]])) as unknown as SyntheticDisclosureBindingV1;
 const request=Object.fromEntries(requestKeys.map(k=>[k,raw[k]]));
 const decision=recordSyntheticDisclosureDecisionV1(request,binding,raw.decidedAt as string);
 if(raw.contentHash!==decision.contentHash||raw.containsSyntheticMedia!==decision.containsSyntheticMedia)return invalid();
 return decision;
}
export function assertSyntheticDisclosureDecisionV1(value:unknown,binding:SyntheticDisclosureBindingV1,at:Date):SyntheticDisclosureDecisionV1 {
 const decision=rehydrateSyntheticDisclosureDecisionV1(value);
 if(!Number.isFinite(at.getTime())||Date.parse(decision.decidedAt)>at.getTime()
  ||(decision.validUntil!==null&&Date.parse(decision.validUntil)<=at.getTime())
  ||decision.decision==="REVIEW"||typeof decision.containsSyntheticMedia!=="boolean"
  ||bindingKeys.some(k=>decision[k]!==binding[k]))return invalid();
 return decision;
}
