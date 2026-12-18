import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { createThumbnailPresentationProfileV1, rehydrateThumbnailPresentationProfileV1 } from "@mediapilot/domain";

/** Test-only presentation metadata for older migration fixtures. Grants no Asset Rights. */
export async function pinLegacyThumbnailMigrationFixture(client: Pick<PoolClient,"query">, productionRunId: string): Promise<void> {
 if(process.env.MEDIAPILOT_DB_TESTS!=="1" || !(await client.query<{name:string}>("SELECT current_database() AS name")).rows[0]?.name.endsWith("_test")) throw new Error("Disposable _test database required");
 const column=(await client.query<{present:boolean}>("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='production_runs' AND column_name='thumbnail_presentation_profile_hash') AS present")).rows[0]?.present;
 if(!column)return; // The older schema itself owns this historical fixture.
 const run=(await client.query("SELECT workspace_id,channel_profile_id,thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1",[productionRunId])).rows[0];
 if(!run)throw new Error("Historical production fixture is absent");
 if(run.thumbnail_presentation_profile_hash!==null)return;
 const existing=(await client.query("SELECT profile_snapshot FROM thumbnail_presentation_profiles WHERE workspace_id=$1 AND channel_profile_id=$2 AND status='PUBLISHED'",[run.workspace_id,run.channel_profile_id])).rows;
 if(existing.length>1)throw new Error("A legacy fixture must explicitly resolve profile ambiguity");
 const profile=existing.length===1 ? rehydrateThumbnailPresentationProfileV1(existing[0].profile_snapshot) : createThumbnailPresentationProfileV1({workspaceId:run.workspace_id,channelProfileId:run.channel_profile_id,profileId:"legacy-thumbnail-migration-fixture",profileVersion:"1",status:"PUBLISHED",foreground:"#ffffff",background:"#111827",rightsUseContext:{platform:"YOUTUBE",territory:"EU",transformations:[],attributionApplied:true},titleSource:"APPROVED_STORY_TITLE",publishedAt:"2026-01-01T00:00:00.000Z"});
 if(existing.length===0)await client.query("INSERT INTO thumbnail_presentation_profiles(id,workspace_id,channel_profile_id,profile_id,profile_version,content_hash,profile_snapshot,status,published_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,'PUBLISHED',$8)",[randomUUID(),profile.workspaceId,profile.channelProfileId,profile.profileId,profile.profileVersion,profile.contentHash,JSON.stringify(profile),profile.publishedAt]);
 await client.query("UPDATE production_runs SET thumbnail_presentation_profile_hash=$2 WHERE id=$1 AND thumbnail_presentation_profile_hash IS NULL",[productionRunId,profile.contentHash]);
}
