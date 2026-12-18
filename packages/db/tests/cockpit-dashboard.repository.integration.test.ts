import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Pool } from "pg";
import { createDatabasePool, PostgresCockpitRepository } from "../src/index.js";

const url = process.env.DATABASE_URL;
if (!url || process.env.MEDIAPILOT_DB_TESTS !== "1" || !new URL(url).pathname.endsWith("_test")) {
  throw new Error("Cockpit dashboard integrations require a disposable _test database.");
}

test("the dashboard uses exact counts, dates, status proofs and calendar periods", async () => {
  const pool = createDatabasePool({connectionString:url,maxConnections:1});
  const client = await pool.connect();
  // Share the test transaction while serializing queries from the overview's concurrent reads.
  let pending: Promise<unknown> = Promise.resolve();
  const repo = new PostgresCockpitRepository({
    query: (sql: string, values: readonly unknown[]) => {
      const result = pending.then(() => client.query(sql, [...values]));
      pending = result.catch(() => undefined);
      return result;
    },
  } as unknown as Pool);
  const workspace=randomUUID(), other=randomUUID(), channel=randomUUID(), paused=randomUUID(), foreign=randomUUID(), actor=randomUUID();
  const stamp=new Date("2026-02-01T10:00:00Z");
  const ready=randomUUID(), published=randomUUID(), divergent=randomUUID(), review=randomUUID(), external=randomUUID();
  const digest="a".repeat(64), externalId="ABcDef12345", youtubeChannel="UC"+"A".repeat(22);
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role=replica");
    for (const id of [workspace,other]) await client.query(
      "INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'Fixture',$2,'ACTIVE','Europe/Paris')",
      [id,"fixture-"+id]);
    for (const [id,owner,name,pausedAt] of [[channel,workspace,"Histoire IA",null],[paused,workspace,"Sciences",stamp],[foreign,other,"Histoire IA externe",null]] as const) {
      await client.query(`INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level,production_start_paused_at)
        VALUES($1,$2,$3,$4,'science','fr','Europe/Paris','ACTIVE',1,$5)`,[id,owner,name,"fixture-"+id,pausedAt]);
    }
    await client.query("UPDATE channel_profiles SET provisioning_settings=$2 WHERE id=$1", [channel, {
      schemaVersion:"channel-provisioning-draft.v1",proposedHandle:"fixture-test",description:"Fixture",
      expectedYoutubeChannelId:null,settings:{releasesPerMonth:4,budget:{currency:"USD",targetMinor:10,maximumMinor:15}},
    }]);
    for (const [id,owner,profile,title,status] of [
      [ready,workspace,channel,"Apollo Prête","APPROVED"],[published,workspace,channel,"Apollo Publiée","APPROVED"],
      [divergent,workspace,paused,"Apollo Divergente","APPROVED"],[review,workspace,paused,"L’électronique 100%","READY_FOR_REVIEW"],
      [external,other,foreign,"Apollo Autre espace","DRAFT"],
    ]) {
      await client.query(`INSERT INTO stories(id,workspace_id,channel_profile_id,title,angle,audience,summary,status,risk_level,approved_by,approved_at,
          frozen_strategy_version_id,frozen_template_version_id)
        VALUES($1,$2,$3,$4,'Angle','Public','Résumé',$5,'LOW',
          CASE WHEN $5='APPROVED' THEN $6::uuid END,CASE WHEN $5='APPROVED' THEN now() END,
          CASE WHEN $5='APPROVED' THEN $7::uuid END,CASE WHEN $5='APPROVED' THEN $8::uuid END)`,
      [id,owner,profile,title,status,actor,randomUUID(),randomUUID()]);
    }
    for(const [story,profile,runStatus,workflowStatus] of [
      [ready,channel,"COMPLETED","SUCCEEDED"],[published,channel,"COMPLETED","SUCCEEDED"],
      [divergent,paused,"RUNNING","RUNNING"],
    ]) {
      const run=randomUUID(), workflow=randomUUID(), artifact=randomUUID(), render=randomUUID();
      await client.query(`INSERT INTO production_runs(id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,workflow_run_id)
        VALUES($1,$2,$3,$4,'YOUTUBE_LONG',$5,$6,$7,$8)`,[run,workspace,story,profile,runStatus,randomUUID(),randomUUID(),workflow]);
      await client.query(`INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,correlation_id,started_at,finished_at)
        VALUES($1,$2,$3,$4,$5,$6,now(),CASE WHEN $5='SUCCEEDED' THEN now() END)`,[workflow,workspace,randomUUID(),run,workflowStatus,randomUUID()]);
      const key="workspaces/"+workspace+"/"+artifact+".mp4";
      const metadata={artifactId:"final-media-video-v1",generationKey:"demo-key",finalMediaIdentity:"demo-media",scriptVersionId:randomUUID(),voiceConfigVersion:"fixture"};
      await client.query(`INSERT INTO artifacts(id,workspace_id,production_run_id,artifact_type,object_key,mime_type,size_bytes,sha256,duration_ms,metadata,status,created_at,ready_at)
        VALUES($1,$2,$3,'VIDEO_MASTER',$4,'video/mp4',200,$5,500000,$6,'READY',$7,$7)`,
      [artifact,workspace,run,key,digest,metadata,stamp]);
      await client.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,attempt_count,max_attempts,output_ref,started_at,finished_at)
        VALUES($1,$2,'render.video','SUCCEEDED',1,1,$3,now(),now())`,[render,workflow,{
        ...metadata,artifactId:artifact,objectKey:key,sha256:story===divergent?"b".repeat(64):digest,sizeBytes:200,durationMs:500000,
      }]);
      if (story===ready) continue;
      const publication=randomUUID();
      await client.query(`INSERT INTO publications(id,workspace_id,production_run_id,story_id,channel_profile_id,platform_connection_id,artifact_id,external_channel_id,status,title,privacy_status,external_video_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'READY','Apollo Publiée','PRIVATE',$9)`,
      [publication,workspace,run,story,profile,randomUUID(),artifact,youtubeChannel,externalId]);
      await client.query(`INSERT INTO publication_attempts(id,publication_id,step_run_id,attempt_number,idempotency_key,status,
         transport_scope_verified,external_video_id,bytes_uploaded,confirmed_channel_id,confirmed_privacy_status,started_at,finished_at,updated_at)
       VALUES($1,$2,$3,1,$4,'CONFIRMED',true,$5,200,$6,'private',$7,$7,$7)`,
      [randomUUID(),publication,randomUUID(),"youtube-upload.v1:"+(story===published ? digest : "c".repeat(64)),
        story===published ? externalId : "ABcDef12346",youtubeChannel,stamp]);
    }
    await client.query(`WITH boundary AS (SELECT date_trunc('month', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris' AS start)
       INSERT INTO cost_ledger_entries(id,workspace_id,cost_type,amount_minor,currency,status,occurred_at)
       SELECT gen_random_uuid(),$1,type,amount,'USD','CONFIRMED',occurred
       FROM boundary CROSS JOIN LATERAL (VALUES ('STORAGE',3,start),('STORAGE',7,start-interval '1 second'),
         ('FIXED_ALLOCATION',250,start),('STORAGE',100,start-interval '2 months')) sample(type,amount,occurred)`,[workspace]);
    const dashboard=await repo.overview(workspace);
    assert.equal(dashboard.activeChannels,1);
    assert.equal(dashboard.runningProductions,1);
    assert.equal(dashboard.videosToReview,1);
    assert.equal((dashboard.latestVideos as unknown[]).length,4);
    const current=dashboard.currentMonth as {timeZone:string;startAt:string;costs:{minorUnits:string}[]};
    const last=dashboard.lastCalendarMonth as typeof current;
    assert.equal(current.timeZone,"Europe/Paris");
    assert.equal(current.costs[0]?.minorUnits,"3");
    assert.equal(last.costs[0]?.minorUnits,"7");
    const previousCostAge = Date.parse(dashboard.readAt as string) - (Date.parse(current.startAt) - 1000);
    assert.equal((dashboard.costs as {minorUnits:string}[])[0]?.minorUnits,previousCostAge <= 30*86_400_000 ? "10" : "3");
    const page={offset:0,limit:10};
    const all=await repo.videos(workspace,page);
    assert.equal(all.find(x=>x.id===published)?.displayStatus,"PUBLISHED");
    assert.equal(all.find(x=>x.id===published)?.publicationVisibility,"PRIVATE");
    assert.deepEqual(all.find(x=>x.id===published)?.date,stamp);
    assert.deepEqual(all.find(x=>x.id===ready)?.date,stamp);
    assert.equal(all.find(x=>x.id===divergent)?.publishedAt,null);
    assert.equal(all.find(x=>x.id===ready)?.durationMs,500000);
    assert.equal(all.find(x=>x.id===ready)?.displayStatus,"READY");
    assert.equal(all.find(x=>x.id===divergent)?.durationMs,null);
    assert.equal(all.find(x=>x.id===divergent)?.displayStatus,"IN_PRODUCTION");
    assert.deepEqual((await repo.videos(workspace,{...page,status:"PUBLISHED"})).map(r=>r.id),[published]);
    assert.deepEqual((await repo.videos(workspace,{...page,status:"READY"})).map(r=>r.id),[ready]);
    assert.equal((await repo.videos(workspace,{...page,q:"histoire ia",channelId:channel})).length,2);
    assert.deepEqual((await repo.videos(workspace,{...page,q:"%"})).map(r=>r.id),[review]);
    assert.deepEqual(await repo.videos(workspace,{...page,channelId:foreign}),[]);
    const work=await repo.agentWork(workspace,page);
    assert.equal(work.length,3);
    assert.ok(work.every(row=>row.stepKey==="render.video" && row.stepStatus==="SUCCEEDED"));
    assert.ok(work.every(row=>row.attemptId===null));
    assert.equal((await repo.agentWork(workspace,{...page,channelId:channel})).length,2);
    assert.equal((await repo.agentWork(workspace,{...page,channelId:paused})).length,1);
    assert.deepEqual(await repo.agentWork(workspace,{...page,channelId:foreign}),[]);
    assert.deepEqual(await repo.agentWork(other,{...page,channelId:channel}),[]);
    const first=await repo.agentWork(workspace,{limit:1,offset:0});
    const second=await repo.agentWork(workspace,{limit:1,offset:1});
    assert.notEqual(first[0]?.stepId,second[0]?.stepId);
    const profiles=await repo.channels(workspace,page);
    const profile=profiles.find(row=>row.id===channel);
    assert.equal(profile?.niche,"science");
    assert.equal(profile?.language,"fr");
    assert.equal(profile?.videoCount,2);
    assert.equal(profile?.releasesPerMonth,4);
    assert.equal(profile?.targetMinor,10);
    assert.equal(profile?.maximumMinor,15);
    assert.deepEqual(profile?.lastPublicationAt,stamp);
    assert.equal(profiles.find(row=>row.id===paused)?.lastPublicationAt,null);
    assert.equal(profiles.find(row=>row.id===paused)?.releasesPerMonth,null);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  }
});
