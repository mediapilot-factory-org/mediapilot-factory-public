import { rehydrateThumbnailPresentationProfileV1 } from "@mediapilot/domain";
import { createHash, randomUUID } from "node:crypto";
import { assertProductionStartReviewV1,assertProductionStartDossierV1,canonicalizeJsonValue,editorialRevisionTargetKey,dossierContentHash,officialFrenchMvpVoiceProfileKey,parseProductionStartCommandV1,productionStartFailure,
 type ProductionStartRepository,type ProductionStartCommandV1,type ProductionStartReceiptV1,type EditorialReviewActor,type PiperSiwisQualificationV1 } from "@mediapilot/application";
import type { Pool,PoolClient,QueryResultRow } from "pg";
import { PostgresEditorialReviewRepository } from "../editorial/postgres-editorial-review.repository.js";
import { readProductionVoiceProfileKey } from "../media-production/postgres-tts-runtime-authority.reader.js";
const hash=(value:unknown)=>createHash("sha256").update(canonicalizeJsonValue(value),"utf8").digest("hex");
export interface StartAuthorization {schemaVersion:"production-start.v1";command:ProductionStartCommandV1;actorId:string;correlationId:string;kickoffReceiptId:string;authorizedAt:string}
interface StoredStartRow extends QueryResultRow {evidence:unknown;authorization_hash:string;authorized_by:string;kickoff_receipt_id:string;command_id:string;authorized_at:Date}
interface ReceiptScope {id:string;workspace_id:string;channel_profile_id:string;story_id:string;strategy_version_id:string;template_version_id:string;correlation_id:string;previous_kickoff_receipt_id:string|null}
export function readProductionStartAuthorization(row:StoredStartRow):StartAuthorization {
 const a=row.evidence as StartAuthorization;
 if(!a || a.schemaVersion!=="production-start.v1" || hash(a)!==row.authorization_hash || a.actorId!==row.authorized_by || a.kickoffReceiptId!==row.kickoff_receipt_id || a.command.commandId!==row.command_id || new Date(row.authorized_at).toISOString()!==a.authorizedAt) return productionStartFailure("PRODUCTION_START_CONFLICT");
 parseProductionStartCommandV1(a.command);return a;
}
export class PostgresProductionStartRepository implements ProductionStartRepository {
 public constructor(private readonly pool:Pool,private readonly supertonicEnabled=false){}
 public async authorize(value:ProductionStartCommandV1,actor:EditorialReviewActor):Promise<ProductionStartReceiptV1> {
  const command=parseProductionStartCommandV1(value),client=await this.pool.connect();
  try {
   await client.query("BEGIN");
   const member=await client.query<{production_start_paused_at: Date | null}>(`SELECT c.production_start_paused_at FROM workspace_memberships m JOIN users u ON u.id=m.user_id
    JOIN workspaces w ON w.id=m.workspace_id JOIN channel_profiles c ON c.workspace_id=w.id
    WHERE m.workspace_id=$1 AND c.id=$2 AND m.user_id=$3 AND m.role='OWNER' AND u.status='ACTIVE' AND w.status='ACTIVE' AND c.status='ACTIVE'
    FOR SHARE OF m,u,w,c`,[command.workspaceId,command.channelProfileId,actor.actorId]);
   if(member.rowCount!==1)return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
   const receiptResult=await client.query(`SELECT r.*,s.facts_version FROM story_approved_kickoff_receipts r
    JOIN stories s ON s.id=r.story_id AND s.workspace_id=r.workspace_id AND s.channel_profile_id=r.channel_profile_id
    WHERE r.workspace_id=$1 AND r.channel_profile_id=$2 AND r.story_id=$3 AND r.story_version=$4
     AND s.status='APPROVED' AND s.version=$4 AND s.facts_version=$5
     AND s.frozen_strategy_version_id=r.strategy_version_id AND s.frozen_template_version_id=r.template_version_id
     AND (($6::uuid IS NULL AND r.previous_kickoff_receipt_id IS NULL) OR r.id=$6)
    FOR UPDATE OF r FOR SHARE OF s`,[command.workspaceId,command.channelProfileId,command.storyId,command.expectedStoryVersion,command.expectedFactsVersion,command.previousKickoffReceiptId??null]);
   const receipt=receiptResult.rows[0];if(receiptResult.rowCount!==1)return productionStartFailure("PRODUCTION_START_CONFLICT");
   const isSuccessor=command.previousKickoffReceiptId!==undefined;
   const previous=(await client.query<StoredStartRow>(`
    SELECT a.* FROM production_start_authorizations a JOIN story_approved_kickoff_receipts r ON r.id=a.kickoff_receipt_id
    WHERE a.command_id=$2 OR ($3 AND r.previous_kickoff_receipt_id=$1) OR (NOT $3 AND r.id=$1)
   `,[receipt.id,command.commandId,isSuccessor])).rows;
   if(previous.length) {
    if(previous.length!==1)return productionStartFailure("PRODUCTION_START_CONFLICT");
    const old=readProductionStartAuthorization(previous[0]!);
    if(old.actorId!==actor.actorId || canonicalizeJsonValue(old.command)!==canonicalizeJsonValue(command))return productionStartFailure("PRODUCTION_START_CONFLICT");
    await client.query("COMMIT");return {status:"EXISTING",commandId:command.commandId,kickoffReceiptId:old.kickoffReceiptId,runtimeCreatedByCommand:false};
   }
   if(member.rows[0]!.production_start_paused_at !== null || !command.thumbnailPresentationProfile) {
    return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
   }
   if(command.voiceQualification?.use === "COMMERCIAL_NARRATION" && !this.supertonicEnabled) {
    return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
   }
   await assertAdmittedVoiceProfile(client,command);
   if(!isSuccessor&&(await client.query("SELECT id FROM production_runs WHERE kickoff_receipt_id=$1",[receipt.id])).rowCount!==0)return productionStartFailure("PRODUCTION_START_CONFLICT");
   await client.query("SELECT review_set_id FROM editorial_review_heads WHERE review_set_id=$1 FOR SHARE",[command.reviewSetId]);
   const snapshot=await new PostgresEditorialReviewRepository(this.pool).readWithClient(client,{workspaceId:command.workspaceId,channelProfileId:command.channelProfileId,reviewSetId:command.reviewSetId});
   if(!snapshot)return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
   assertProductionStartReviewV1(command,snapshot);
   const revised=command.previousEditorialDossierContentHash!==undefined;
   if (isSuccessor && !revised && command.voiceQualification?.use === "COMMERCIAL_NARRATION") {
    return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
   }
   if (isSuccessor && !revised && command.voiceQualification?.use === "INTERNAL_QUALIFICATION") {
    const interrupted=await readPiperProductionSuccessor(client,command);
    if (!interrupted || interrupted.kickoffReceiptId!==receipt.id || interrupted.storyboardHash!==command.storyboardHash ||
        interrupted.storyboardJson!==command.storyboardJson ||
        canonicalizeJsonValue(interrupted.thumbnailPresentationProfile)!==canonicalizeJsonValue(command.thumbnailPresentationProfile)) {
     return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
    }
    if (interrupted.generationStatus==="CREATING") {
     const fenced=await client.query(`UPDATE audio_master_generations SET status='INVALID', lease_owner=NULL, lease_expires_at=NULL,
       invalid_at=clock_timestamp(), invalid_code='PIPER_SUPERSEDED_BY_OWNER', updated_at=clock_timestamp(), version=version+1
       WHERE id=$1 AND workspace_id=$2 AND production_run_id=$3 AND status='CREATING'
        AND artifact_id IS NULL AND lease_expires_at<=clock_timestamp()`,[interrupted.generationId,command.workspaceId,interrupted.productionRunId]);
     if (fenced.rowCount!==1) return productionStartFailure("PRODUCTION_START_CONFLICT");
    }
   }
   const importCorrelation=await assertImportedDossier(client,command,revised?undefined:receipt.correlation_id);
   if (revised) await assertRevisionImport(client,command,receipt,importCorrelation);
   if (isSuccessor) await assertPriorApprovedScript(client,command,receipt.id,receipt.correlation_id);
   const reference=command.thumbnailPresentationProfile;
   if(reference) {
    const selected=await client.query("SELECT profile_snapshot FROM thumbnail_presentation_profiles WHERE workspace_id=$1 AND channel_profile_id=$2 AND profile_id=$3 AND profile_version=$4 AND content_hash=$5 AND status='PUBLISHED' FOR SHARE",[command.workspaceId,command.channelProfileId,reference.profileId,reference.profileVersion,reference.contentHash]);
    if(selected.rowCount!==1)return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
    const profile=rehydrateThumbnailPresentationProfileV1(selected.rows[0].profile_snapshot);
    if(profile.workspaceId!==command.workspaceId || profile.channelProfileId!==command.channelProfileId || profile.profileId!==reference.profileId || profile.profileVersion!==reference.profileVersion || profile.contentHash!==reference.contentHash)return productionStartFailure("PRODUCTION_START_CONFLICT");
   }
   const now=(await client.query("SELECT clock_timestamp() AS now")).rows[0].now as Date;
   const kickoffReceiptId=isSuccessor?randomUUID():receipt.id;
   if (isSuccessor) {
    // The new receipt keeps the approved editorial lineage but belongs to its own runtime.
    await client.query(`INSERT INTO story_approved_kickoff_receipts (
      id, outbox_event_id, workspace_id, channel_profile_id, story_id, story_version,
      correlation_id, approved_by, strategy_version_id, template_version_id, previous_kickoff_receipt_id
     ) SELECT $2, outbox_event_id, workspace_id, channel_profile_id, story_id, story_version,
      $3::uuid, approved_by, strategy_version_id, template_version_id, id
     FROM story_approved_kickoff_receipts WHERE id=$1`,[receipt.id,kickoffReceiptId,importCorrelation]);
   }
   const evidence:StartAuthorization={schemaVersion:"production-start.v1",command,actorId:actor.actorId,correlationId:actor.correlationId,kickoffReceiptId,authorizedAt:now.toISOString()};
   await client.query(`INSERT INTO production_start_authorizations(kickoff_receipt_id,command_id,authorized_by,authorized_at,authorization_hash,evidence)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`,[kickoffReceiptId,command.commandId,actor.actorId,now,hash(evidence),JSON.stringify(evidence)]);
   await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
    VALUES(gen_random_uuid(),$1,'USER',$2,'PRODUCTION_START_AUTHORIZED','STORY',$3,$4,$5::jsonb)`,[command.workspaceId,actor.actorId,command.storyId,actor.correlationId,JSON.stringify({commandId:command.commandId,kickoffReceiptId,reviewSetId:command.reviewSetId,reviewHead:command.expectedReviewHead,storyboardHash:command.storyboardHash,maximumMinor:command.maximumMinor,currency:command.currency,...(isSuccessor?{previousKickoffReceiptId:receipt.id}:{}),...(reference?{thumbnailPresentationProfile:reference}:{}),runtimeCreatedByCommand:false})]);
   await client.query("COMMIT");return {status:"AUTHORIZED",commandId:command.commandId,kickoffReceiptId,runtimeCreatedByCommand:false};
  }catch(error){try{await client.query("ROLLBACK");}catch{}if(error && typeof error==="object" && "code" in error && error.code==="23505")return productionStartFailure("PRODUCTION_START_CONFLICT");throw error;}finally{client.release();}
 }
}
/** Called only before creating a new runtime; historical replay never depends on a new grant. */
export async function assertProductionStartForBootstrap(client:PoolClient,pool:Pool,receipt:ReceiptScope):Promise<string> {
 const row=(await client.query<StoredStartRow>("SELECT * FROM production_start_authorizations WHERE kickoff_receipt_id=$1 FOR SHARE",[receipt.id])).rows[0];
 if(!row)return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
 const a=readProductionStartAuthorization(row),c=a.command;
 if(c.workspaceId!==receipt.workspace_id || c.channelProfileId!==receipt.channel_profile_id || c.storyId!==receipt.story_id)return productionStartFailure("PRODUCTION_START_CONFLICT");
 if ((c.previousKickoffReceiptId??null)!==(receipt.previous_kickoff_receipt_id??null)) return productionStartFailure("PRODUCTION_START_CONFLICT");
 if (!c.voiceQualification) await assertAdmittedVoiceProfile(client,c);
 const story=await client.query(`SELECT id FROM stories WHERE id=$1 AND workspace_id=$2 AND channel_profile_id=$3 AND status='APPROVED'
   AND version=$4 AND facts_version=$5 AND frozen_strategy_version_id=$6 AND frozen_template_version_id=$7 FOR SHARE`,[c.storyId,c.workspaceId,c.channelProfileId,c.expectedStoryVersion,c.expectedFactsVersion,receipt.strategy_version_id,receipt.template_version_id]);
 if(story.rowCount!==1)return productionStartFailure("PRODUCTION_START_CONFLICT");
 await client.query("SELECT review_set_id FROM editorial_review_heads WHERE review_set_id=$1 FOR SHARE",[c.reviewSetId]);
 const snapshot=await new PostgresEditorialReviewRepository(pool).readWithClient(client,{workspaceId:c.workspaceId,channelProfileId:c.channelProfileId,reviewSetId:c.reviewSetId});
 if(!snapshot)return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
 assertProductionStartReviewV1(c,snapshot);
 await assertImportedDossier(client,c,receipt.correlation_id);
 if (c.previousKickoffReceiptId) {
  const prior=(await client.query<ReceiptScope>("SELECT * FROM story_approved_kickoff_receipts WHERE id=$1 FOR SHARE",[c.previousKickoffReceiptId])).rows[0];
  if(!prior)return productionStartFailure("PRODUCTION_START_CONFLICT");
  if(c.previousEditorialDossierContentHash!==undefined)await assertRevisionImport(client,c,prior,receipt.correlation_id);
  await assertPriorApprovedScript(client,c,c.previousKickoffReceiptId,prior.correlation_id);
 }
 return a.actorId;
}

async function assertAdmittedVoiceProfile(client:PoolClient,command:ProductionStartCommandV1):Promise<void> {
 const profile=await readProductionVoiceProfileKey(client,command.workspaceId,command.channelProfileId);
 if (command.voiceQualification !== undefined) {
  if (profile !== command.voiceQualification.profileKey) return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
  return;
 }
 if (profile !== null && profile !== officialFrenchMvpVoiceProfileKey) return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
}

/** A new Piper production requires proof the predecessor’s lease ended before any recoverable artefact. */
export async function readPiperProductionSuccessor(
 database: Pool | PoolClient,
 scope: { workspaceId: string; channelProfileId: string; storyId: string; editorialDossierContentHash: string; previousKickoffReceiptId?: string },
): Promise<Readonly<{ productionRunId: string; kickoffReceiptId: string; storyboardHash: string; storyboardJson: string;
 thumbnailPresentationProfile: NonNullable<ProductionStartCommandV1["thumbnailPresentationProfile"]>;
 generationId: string; generationStatus: "CREATING" | "INVALID" }> | undefined> {
 const { rows }=await database.query<StoredStartRow & { production_run_id: string; generation_id: string; generation_status: "CREATING" | "INVALID" }>(`
  SELECT grant_row.*, production.id AS production_run_id, generation.id AS generation_id, generation.status AS generation_status
  FROM production_runs production
  JOIN story_approved_kickoff_receipts receipt ON receipt.id=production.kickoff_receipt_id
   AND receipt.workspace_id=production.workspace_id AND receipt.channel_profile_id=production.channel_profile_id
   AND receipt.story_id=production.story_id
  JOIN production_start_authorizations grant_row ON grant_row.kickoff_receipt_id=receipt.id
  JOIN audio_master_generations generation ON generation.production_run_id=production.id AND generation.workspace_id=production.workspace_id
   AND generation.workflow_run_id=production.workflow_run_id AND generation.artifact_id IS NULL
   AND generation.status IN ('CREATING','INVALID') AND (generation.lease_expires_at IS NULL OR generation.lease_expires_at<=clock_timestamp())
  JOIN step_runs voice ON voice.id=generation.step_run_id AND voice.workflow_run_id=production.workflow_run_id
   AND voice.step_key='media.generate_voice'
   AND ((voice.status IN ('BLOCKED','FAILED') AND voice.error_code IN ('VOICE_PROVIDER_RECONCILIATION_REQUIRED','AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT'))
     OR (voice.status='RUNNING' AND voice.lease_expires_at<=clock_timestamp() AND EXISTS (
       SELECT 1 FROM job_attempts active WHERE active.step_run_id=voice.id AND active.attempt_number=voice.attempt_count
        AND active.status='ACTIVE' AND active.recovery_policy='RECONCILE_BEFORE_REPLAY' AND active.replay_authorized_at IS NULL)))
  JOIN provider_runs provider ON provider.audio_master_generation_id=generation.id AND provider.production_run_id=production.id
   AND provider.workspace_id=production.workspace_id AND provider.provider_type='TTS_NATIVE' AND provider.provider_name='piper-siwis'
   AND provider.metadata->>'startAuthorizationHash'=grant_row.authorization_hash
   AND (provider.status='STARTED' OR (provider.status='SUCCEEDED' AND generation.provider_run_id=provider.id))
  WHERE production.workspace_id=$1 AND production.channel_profile_id=$2 AND production.story_id=$3
   AND grant_row.evidence#>>'{command,editorialDossierContentHash}'=$4
   AND ($5::uuid IS NULL OR receipt.id=$5)
   AND NOT EXISTS (SELECT 1 FROM story_approved_kickoff_receipts successor WHERE successor.previous_kickoff_receipt_id=receipt.id)
   AND NOT EXISTS (SELECT 1 FROM job_attempts pending WHERE pending.step_run_id=voice.id
     AND pending.status IN ('ACTIVE','QUEUED') AND pending.replay_authorized_at IS NOT NULL)
  LIMIT 2 FOR SHARE OF generation,voice`,[scope.workspaceId,scope.channelProfileId,scope.storyId,scope.editorialDossierContentHash,scope.previousKickoffReceiptId??null]);
 const stored=rows[0];
 if (!stored || rows.length!==1) return undefined;
 const { command }=readProductionStartAuthorization(stored);
 if (command.voiceQualification?.use!=="INTERNAL_QUALIFICATION" || !command.storyboardJson || !command.thumbnailPresentationProfile ||
     command.workspaceId!==scope.workspaceId || command.channelProfileId!==scope.channelProfileId ||
     command.storyId!==scope.storyId || command.editorialDossierContentHash!==scope.editorialDossierContentHash) return undefined;
 return Object.freeze({ productionRunId: stored.production_run_id, kickoffReceiptId: stored.kickoff_receipt_id,
  storyboardHash: command.storyboardHash, storyboardJson: command.storyboardJson,
  thumbnailPresentationProfile: command.thumbnailPresentationProfile, generationId: stored.generation_id, generationStatus: stored.generation_status,
 });
}

export async function readNativeProductionStartQualification(
 database: Pool | PoolClient,
 scope: { workspaceId: string; channelProfileId: string; productionRunId: string },
): Promise<(NonNullable<ProductionStartCommandV1["voiceQualification"]> & { productionRunId: string; startAuthorizationHash: string }) | null> {
 const { rows } = await database.query<StoredStartRow & { story_id: string; story_version: number }>(`
  SELECT grant_row.*, receipt.story_id, receipt.story_version
  FROM production_runs production
  JOIN story_approved_kickoff_receipts receipt ON receipt.id=production.kickoff_receipt_id
   AND receipt.workspace_id=production.workspace_id AND receipt.channel_profile_id=production.channel_profile_id
   AND receipt.story_id=production.story_id
  JOIN production_start_authorizations grant_row ON grant_row.kickoff_receipt_id=receipt.id
  WHERE production.id=$1 AND production.workspace_id=$2 AND production.channel_profile_id=$3
 `,[scope.productionRunId,scope.workspaceId,scope.channelProfileId]);
 const stored=rows[0];
 if (!stored) return null;
 const { command }=readProductionStartAuthorization(stored);
 if (command.workspaceId!==scope.workspaceId || command.channelProfileId!==scope.channelProfileId ||
     command.storyId!==stored.story_id || command.expectedStoryVersion!==stored.story_version) {
  return productionStartFailure("PRODUCTION_START_CONFLICT");
 }
 return command.voiceQualification ? Object.freeze({ ...command.voiceQualification,
  productionRunId: scope.productionRunId, startAuthorizationHash: stored.authorization_hash,
 }) : null;
}

export async function readPiperProductionStartQualification(
 database: Pool | PoolClient,
 scope: { workspaceId: string; channelProfileId: string; productionRunId: string },
): Promise<(PiperSiwisQualificationV1 & { productionRunId: string; startAuthorizationHash: string }) | null> {
 const qualification = await readNativeProductionStartQualification(database, scope);
 return qualification?.use === "INTERNAL_QUALIFICATION" ? qualification : null;
}

async function assertPriorApprovedScript(client:PoolClient,command:ProductionStartCommandV1,receiptId:string,correlationId:string):Promise<void> {
 const result=await client.query(`
   SELECT script.id
   FROM production_runs production
   JOIN workflow_runs workflow ON workflow.id=production.workflow_run_id
     AND workflow.production_run_id=production.id AND workflow.workspace_id=production.workspace_id
   JOIN step_runs review ON review.workflow_run_id=workflow.id
     AND review.step_key='review.script' AND review.status='SUCCEEDED'
   JOIN script_versions script ON script.id::text=review.output_ref->>'scriptVersionId'
     AND script.story_id=production.story_id AND script.status='APPROVED'
     AND script.story_version=$5 AND script.facts_version=$6
     AND script.output_hash=review.output_ref->>'outputHash'
   JOIN script_review_decisions approval ON approval.script_version_id=script.id
     AND approval.workspace_id=production.workspace_id AND approval.decision='APPROVE'
     AND approval.reviewer_id=script.approved_by AND approval.correlation_id=workflow.correlation_id
   JOIN provider_runs provider ON provider.id=script.provider_run_id
     AND provider.workspace_id=production.workspace_id AND provider.status='SUCCEEDED'
     AND provider.operation='script.generate-version' AND provider.provider_type='EDITORIAL_IMPORT'
     AND provider.metadata->>'correlationId'=workflow.correlation_id::text
     AND provider.metadata->>'contentHash'=$7 AND provider.metadata->>'inputHash'=script.input_hash
     AND provider.metadata->>'promptVersion'=script.prompt_version_id::text
   JOIN editorial_generation_claims claim ON claim.id::text=provider.metadata->>'claimId'
     AND claim.workspace_id=production.workspace_id AND claim.story_id=production.story_id
     AND claim.route='IMPORT' AND claim.status='COMPLETE'
     AND claim.script_version_id=script.id AND claim.content_hash=$7
   WHERE production.kickoff_receipt_id=$1 AND production.workspace_id=$2
     AND production.story_id=$3 AND workflow.correlation_id=$4
   FOR SHARE OF script, approval, provider, claim
  `,[receiptId,command.workspaceId,command.storyId,correlationId,command.expectedStoryVersion,command.expectedFactsVersion,command.previousEditorialDossierContentHash??command.editorialDossierContentHash]);
 if (result.rowCount!==1) return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
}

async function assertImportedDossier(client:PoolClient,c:ProductionStartCommandV1,expectedCorrelationId:string|undefined):Promise<string> {
 const result=await client.query("SELECT dossier FROM editorial_dossiers WHERE workspace_id=$1 AND story_id=$2 AND content_hash=$3 FOR SHARE",[c.workspaceId,c.storyId,c.editorialDossierContentHash]);
 if(result.rowCount!==1)return productionStartFailure("PRODUCTION_START_NOT_ALLOWED");
 assertProductionStartDossierV1(c,result.rows[0].dossier);
 const correlationId=result.rows[0].dossier.target.correlationId;
 if(typeof correlationId!=="string" || (expectedCorrelationId!==undefined && correlationId!==expectedCorrelationId))return productionStartFailure("PRODUCTION_START_CONFLICT");
 const conflict=await client.query(`SELECT id FROM provider_runs WHERE workspace_id=$1 AND operation='script.generate-version'
  AND metadata->>'correlationId'=$2 AND (provider_type<>'EDITORIAL_IMPORT' OR metadata->>'contentHash' IS DISTINCT FROM $3)`,[c.workspaceId,correlationId,c.editorialDossierContentHash]);
 if(conflict.rowCount!==0)return productionStartFailure("PRODUCTION_START_CONFLICT");
 return correlationId;
}

/** Explicit correction lineage; a new review never approves its predecessor or vice versa. */
async function assertRevisionImport(client:PoolClient,c:ProductionStartCommandV1,previous:ReceiptScope,correlationId:string):Promise<void> {
 const parentHash=c.previousEditorialDossierContentHash;
 if(!parentHash || correlationId===previous.correlation_id)return productionStartFailure("PRODUCTION_START_CONFLICT");
 await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["editorial-correlation:"+c.workspaceId+":"+correlationId]);
 const collisions=await client.query("SELECT r.id FROM story_approved_kickoff_receipts r LEFT JOIN production_start_authorizations a ON a.kickoff_receipt_id=r.id WHERE r.workspace_id=$1 AND r.correlation_id=$2 AND a.command_id IS DISTINCT FROM $3::uuid",[c.workspaceId,correlationId,c.commandId]);
 if(collisions.rowCount!==0)return productionStartFailure("PRODUCTION_START_CONFLICT");
 const old=(await client.query<StoredStartRow>("SELECT * FROM production_start_authorizations WHERE kickoff_receipt_id=$1 FOR SHARE",[previous.id])).rows[0];
 if(!old || readProductionStartAuthorization(old).command.editorialDossierContentHash!==parentHash)return productionStartFailure("PRODUCTION_START_CONFLICT");
 const rows=await client.query("SELECT target_key,parent_target_key,dossier,content_hash FROM editorial_dossiers WHERE workspace_id=$1 AND story_id=$2 AND content_hash=ANY($3::text[]) FOR SHARE",[c.workspaceId,c.storyId,[parentHash,c.editorialDossierContentHash]]);
 const parent=rows.rows.find(r=>r.content_hash===parentHash),next=rows.rows.find(r=>r.content_hash===c.editorialDossierContentHash);
 if(rows.rowCount!==2 || !parent || !next || dossierContentHash(parent.dossier)!==parentHash ||
    next.parent_target_key!==parent.target_key || next.target_key!==editorialRevisionTargetKey(next.dossier) || next.dossier.editorialId!==parent.dossier.editorialId ||
    next.dossier.revision!==parent.dossier.revision+1 || next.dossier.target.correlationId!==correlationId)return productionStartFailure("PRODUCTION_START_CONFLICT");
 const audits=await client.query("SELECT after_summary FROM audit_logs WHERE workspace_id=$1 AND action='EDITORIAL_DOSSIER_REVISION_IMPORTED' AND resource_id=$2 FOR SHARE",[c.workspaceId,next.target_key]);
 if(audits.rowCount!==1 || audits.rows[0].after_summary.parentContentHash!==parentHash ||
    audits.rows[0].after_summary.parentTargetKey!==parent.target_key || audits.rows[0].after_summary.contentHash!==c.editorialDossierContentHash ||
    audits.rows[0].after_summary.targetKey!==next.target_key)return productionStartFailure("PRODUCTION_START_CONFLICT");
}
