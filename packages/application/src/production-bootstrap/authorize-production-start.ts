import { canonicalizeJsonValue } from "../prompt/prompt-content-hash.js";
import { dossierContentHash } from "../editorial/editorial-dossier.js";
import { DomainError, editorialReviewUuid } from "@mediapilot/domain";
import { verifyEditorialReviewSnapshot, type EditorialReviewSnapshot, type EditorialReviewActor } from "../editorial-review/editorial-review.js";
import { parseApprovedStoryboardV1 } from "../media-production/approved-storyboard.js";
import { isPiperSiwisQualificationV1, type PiperSiwisQualificationV1 } from "../voice/piper-siwis-qualification.js";
import { isSupertonicF1QualificationV1, type SupertonicF1QualificationV1 } from "../voice/supertonic-f1-qualification.js";

export interface ProductionStartCommandV1 {
 readonly commandId:string; readonly workspaceId:string; readonly channelProfileId:string; readonly storyId:string;
 readonly expectedStoryVersion:number; readonly expectedFactsVersion:number;
 readonly reviewSetId:string; readonly expectedReviewHead:string; readonly expectedSetHash:string;
 readonly dossierHash:string; readonly storyboardHash:string;
 readonly previousKickoffReceiptId?:string; readonly storyboardJson?:string;
 readonly previousEditorialDossierContentHash?:string;
 readonly editorialDossierContentHash:string; readonly sourceDossier:unknown;
 readonly thumbnailPresentationProfile?:Readonly<{profileId:string;profileVersion:string;contentHash:string}>;
 readonly voiceQualification?: PiperSiwisQualificationV1 | SupertonicF1QualificationV1;
 readonly maximumMinor:number; readonly currency:string; readonly reason:string;
}
export interface ProductionStartReceiptV1 {readonly status:"AUTHORIZED"|"EXISTING";readonly commandId:string;readonly kickoffReceiptId:string;readonly runtimeCreatedByCommand:false}
export interface ProductionStartRepository {authorize(command:ProductionStartCommandV1,actor:EditorialReviewActor):Promise<ProductionStartReceiptV1>}
export function productionStartFailure(code:"PRODUCTION_START_INVALID"|"PRODUCTION_START_CONFLICT"|"PRODUCTION_START_NOT_ALLOWED"="PRODUCTION_START_INVALID"):never {
 throw new DomainError(code,"Production start authority is missing, changed or invalid.");
}
export function parseProductionStartCommandV1(value:unknown):ProductionStartCommandV1 {
 const keys=["commandId","workspaceId","channelProfileId","storyId","expectedStoryVersion","expectedFactsVersion","reviewSetId","expectedReviewHead","expectedSetHash","dossierHash","storyboardHash","editorialDossierContentHash","sourceDossier","maximumMinor","currency","reason"];
 if(value && typeof value==="object") {
  for (const optional of ["thumbnailPresentationProfile","previousKickoffReceiptId","storyboardJson","previousEditorialDossierContentHash","voiceQualification"]) {
   if (Object.hasOwn(value,optional)) keys.push(optional);
  }
 }
 if(!value || typeof value!=="object" || Array.isArray(value) || Object.keys(value).sort().join(",")!==keys.sort().join(",")) return productionStartFailure();
 const c=value as ProductionStartCommandV1;
 if (Object.hasOwn(c,"voiceQualification") && !isPiperSiwisQualificationV1(c.voiceQualification) &&
     !isSupertonicF1QualificationV1(c.voiceQualification)) return productionStartFailure();
 if(Object.hasOwn(c,"thumbnailPresentationProfile")) {
  const ref=c.thumbnailPresentationProfile;
  if(!ref || typeof ref!=="object" || Array.isArray(ref) || Object.keys(ref).sort().join(",")!=="contentHash,profileId,profileVersion" ||
    [ref.profileId,ref.profileVersion].some(v=>typeof v!=="string" || !v.length || v!==v.trim() || v.length>256) ||
    typeof ref.contentHash!=="string" || !/^[0-9a-f]{64}$/u.test(ref.contentHash)) return productionStartFailure();
 }
 try {for(const id of [c.commandId,c.workspaceId,c.channelProfileId,c.storyId,c.reviewSetId])editorialReviewUuid(id);} catch {return productionStartFailure();}
 for(const hash of [c.expectedReviewHead,c.expectedSetHash,c.dossierHash,c.storyboardHash,c.editorialDossierContentHash])if(typeof hash!=="string"||!/^[0-9a-f]{64}$/u.test(hash))return productionStartFailure();
 if (Object.hasOwn(c,"previousEditorialDossierContentHash")) {
  if (typeof c.previousEditorialDossierContentHash!=="string" || !/^[0-9a-f]{64}$/u.test(c.previousEditorialDossierContentHash) ||
      c.previousEditorialDossierContentHash===c.editorialDossierContentHash || !c.previousKickoffReceiptId || typeof c.storyboardJson!=="string") return productionStartFailure();
 }
 if (Object.hasOwn(c,"previousKickoffReceiptId")) {
  try { editorialReviewUuid(c.previousKickoffReceiptId); } catch { return productionStartFailure(); }
  if (typeof c.storyboardJson !== "string") return productionStartFailure();
 }
 if (Object.hasOwn(c,"storyboardJson")) {
  try {
   const storyboard = parseApprovedStoryboardV1(c.storyboardJson,c.storyboardHash);
   if (storyboard.dossierHash !== undefined && storyboard.dossierHash !== c.dossierHash) return productionStartFailure();
  } catch { return productionStartFailure(); }
 }
 for(const n of [c.expectedStoryVersion,c.expectedFactsVersion,c.maximumMinor])if(!Number.isSafeInteger(n)||n<1)return productionStartFailure();
 if(typeof c.currency!=="string"||!/^[A-Z]{3}$/u.test(c.currency)||typeof c.reason!=="string"||!c.reason.length||c.reason!==c.reason.trim()||c.reason.length>10000||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(c.reason))return productionStartFailure();
 const { storyboardJson: _storyboard, ...commandEnvelope } = c;
 if(!c.sourceDossier || typeof c.sourceDossier!=="object" || Array.isArray(c.sourceDossier) || dossierContentHash(c.sourceDossier)!==c.dossierHash || (c.sourceDossier as Record<string,unknown>).contentHash!==c.dossierHash || Buffer.byteLength(canonicalizeJsonValue(commandEnvelope),"utf8")>131072)return productionStartFailure();
 return Object.freeze(JSON.parse(canonicalizeJsonValue(c)) as ProductionStartCommandV1);
}
export function assertProductionStartReviewV1(command:ProductionStartCommandV1,raw:EditorialReviewSnapshot):void {
 const snapshot=verifyEditorialReviewSnapshot({workspaceId:command.workspaceId,channelProfileId:command.channelProfileId,reviewSetId:command.reviewSetId},raw);
 if(snapshot.set.variety || snapshot.setHash!==command.expectedSetHash || snapshot.head!==command.expectedReviewHead || snapshot.set.dossierHash!==command.dossierHash || snapshot.set.storyboardHash!==command.storyboardHash) return productionStartFailure("PRODUCTION_START_CONFLICT");
 for(const p of snapshot.set.proposals)if(snapshot.history.filter(d=>d.proposalId===p.id).at(-1)?.decision!=="ACCEPT")return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
}

/** Only contextual target/hash may differ from the retained reviewed source envelope. */
export function assertProductionStartDossierV1(c:ProductionStartCommandV1,value:unknown):void {
 const imported=value as Record<string,unknown>,source=c.sourceDossier as Record<string,unknown>;
 if(!imported || !source || source.contentHash!==c.dossierHash || dossierContentHash(source)!==c.dossierHash || imported.contentHash!==c.editorialDossierContentHash || dossierContentHash(imported)!==c.editorialDossierContentHash)return productionStartFailure("PRODUCTION_START_CONFLICT");
 const {target:_sourceTarget,contentHash:_sourceHash,...sourceContent}=source;
 const {target:rawTarget,contentHash:_importedHash,...importedContent}=imported;
 const t=rawTarget as Record<string,unknown>;
 if(!t || t.workspaceId!==c.workspaceId || t.channelProfileId!==c.channelProfileId || t.storyId!==c.storyId || t.storyVersion!==c.expectedStoryVersion || t.factsVersion!==c.expectedFactsVersion || canonicalizeJsonValue(sourceContent)!==canonicalizeJsonValue(importedContent))return productionStartFailure("PRODUCTION_START_CONFLICT");
}
