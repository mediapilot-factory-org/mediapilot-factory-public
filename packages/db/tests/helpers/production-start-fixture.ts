import { PostgresThumbnailPresentationProfileRepository } from "../../src/production-review/postgres-production-review-evidence.repository.js";
import { createThumbnailPresentationProfileV1 } from "@mediapilot/domain";
import { readFileSync } from "node:fs";
import { dossierContentHash,editorialTargetKey } from "@mediapilot/application";
import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { editorialReviewHash,parseEditorialReviewSet } from "@mediapilot/domain";
import { PostgresEditorialReviewRepository } from "../../src/editorial/postgres-editorial-review.repository.js";
import { PostgresProductionStartRepository } from "../../src/production-bootstrap/postgres-production-start.repository.js";
import { PILOT_FIXTURES } from "../../src/seed/pilot-fixtures.js";
const tag="ADR-032 disposable integration fixture";
/** Explicit test OWNER decisions replace no production behavior or admission checks. */
export async function authorizeProductionStartFixture(pool:Pool,receiptId:string,authorize=true,promptVersionId?:string,thumbnailPresentationProfile?:Readonly<{profileId:string;profileVersion:string;contentHash:string}>,storyboardJson?:string) {
 const old=(await pool.query("SELECT evidence FROM production_start_authorizations WHERE kickoff_receipt_id=$1",[receiptId])).rows[0];
 if(old)return old.evidence.command;
 const r=(await pool.query(`SELECT r.*,s.version,s.facts_version FROM story_approved_kickoff_receipts r JOIN stories s ON s.id=r.story_id WHERE r.id=$1`,[receiptId])).rows[0];
 const reviews=new PostgresEditorialReviewRepository(pool),actor={actorId:PILOT_FIXTURES.owner.id,correlationId:r.correlation_id};
 const imported=(await pool.query(`SELECT dossier FROM editorial_dossiers WHERE workspace_id=$1 AND story_id=$2 AND target->>'storyVersion'=$3 AND target->>'factsVersion'=$4`,[r.workspace_id,r.story_id,String(r.version),String(r.facts_version)])).rows[0]?.dossier;
 const sourceDossier=imported??JSON.parse(readFileSync(new URL("../../../../docs/fixtures/storyboard/dossier.v2.json",import.meta.url),"utf8"));
 if(!imported){sourceDossier.editorialId=tag+":"+randomUUID();sourceDossier.contentHash=dossierContentHash(sourceDossier);}
 const dossier=imported??{...sourceDossier,target:{...sourceDossier.target,workspaceId:r.workspace_id,channelProfileId:r.channel_profile_id,storyId:r.story_id,storyVersion:r.version,factsVersion:r.facts_version,correlationId:actor.correlationId,...(promptVersionId?{promptVersionId}:{})}};
 dossier.contentHash=dossierContentHash(dossier);
 if(!imported)await pool.query(`INSERT INTO editorial_dossiers(target_key,workspace_id,story_id,target,dossier,content_hash,editorial_id,revision,imported_by)VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9)`,[editorialTargetKey(dossier.target),r.workspace_id,r.story_id,JSON.stringify(dossier.target),JSON.stringify(dossier),dossier.contentHash,dossier.editorialId,dossier.revision,actor.actorId]);
 const storyboardHash=storyboardJson===undefined?"b".repeat(64):createHash("sha256").update(storyboardJson,"utf8").digest("hex");
 const set=parseEditorialReviewSet({id:randomUUID(),workspaceId:r.workspace_id,channelProfileId:r.channel_profile_id,dossierHash:sourceDossier.contentHash,storyboardHash,proposals:[{id:"fixture",kind:"JUSTIFICATION",title:tag,detail:"Disposable exact editorial approval",advice:"REVIEW",adviceSource:tag}]});
 await reviews.prepare(set,actor);
 const scope={workspaceId:r.workspace_id,channelProfileId:r.channel_profile_id,reviewSetId:set.id};
 const decision=await reviews.decide(scope,{commandId:randomUUID(),proposalId:"fixture",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:tag},actor);
 if(authorize && thumbnailPresentationProfile===undefined) {
  const profiles=new PostgresThumbnailPresentationProfileRepository(pool);
  const profile=await profiles.findExactlyOne({workspaceId:r.workspace_id,channelProfileId:r.channel_profile_id}) ?? await profiles.provision(createThumbnailPresentationProfileV1({workspaceId:r.workspace_id,channelProfileId:r.channel_profile_id,profileId:"production-start-test-fixture",profileVersion:"1",status:"PUBLISHED",foreground:"#ffffff",background:"#111827",rightsUseContext:{platform:"YOUTUBE",territory:"EU",transformations:[],attributionApplied:true},titleSource:"APPROVED_STORY_TITLE",publishedAt:"2026-01-01T00:00:00.000Z"}));
  thumbnailPresentationProfile={profileId:profile.profileId,profileVersion:profile.profileVersion,contentHash:profile.contentHash};
 }
 const command={commandId:randomUUID(),workspaceId:r.workspace_id,channelProfileId:r.channel_profile_id,storyId:r.story_id,expectedStoryVersion:r.version,expectedFactsVersion:r.facts_version,reviewSetId:set.id,expectedReviewHead:decision.hash,expectedSetHash:editorialReviewHash(set),dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,sourceDossier,editorialDossierContentHash:dossier.contentHash,maximumMinor:50,currency:"USD",reason:tag,...(thumbnailPresentationProfile===undefined?{}:{thumbnailPresentationProfile}),...(storyboardJson===undefined?{}:{storyboardJson})};
 if(authorize)await new PostgresProductionStartRepository(pool).authorize(command,actor);return command;
}
/** Test-only cleanup of this helper's own evidence in a guarded disposable database. */
export async function clearProductionStartFixtures(pool:Pool):Promise<void> {
 const client=await pool.connect();
 try {
  await client.query("BEGIN");await client.query("SET LOCAL session_replication_role=replica");
  const sets=(await client.query("SELECT id FROM editorial_review_sets WHERE review_set#>>'{proposals,0,adviceSource}'=$1",[tag])).rows.map(r=>r.id);
  await client.query("DELETE FROM production_start_authorizations WHERE evidence#>>'{command,reason}'=$1",[tag]);
  for(const table of ["editorial_review_decisions","editorial_review_heads","editorial_review_sets"])await client.query(`DELETE FROM ${table} WHERE ${table==="editorial_review_sets"?"id":"review_set_id"}=ANY($1::uuid[])`,[sets]);
  await client.query("DELETE FROM editorial_dossiers WHERE editorial_id LIKE $1",[tag+":%"]);
  await client.query("COMMIT");
 }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
}
