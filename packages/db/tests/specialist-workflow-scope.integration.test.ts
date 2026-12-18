import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createDatabasePool } from "../src/database.js";

const url = process.env.DATABASE_URL;
if (!url || process.env.MEDIAPILOT_DB_TESTS !== "1" || !new URL(url).pathname.endsWith("_test")) {
  throw new Error("Specialist scope integrations require a disposable _test database.");
}

test("B5a specialist scopes isolate two channels and another workspace; cannot dispatch or erase evidence", async () => {
  const pool = createDatabasePool({connectionString:url,maxConnections:1});
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const workspace=randomUUID(), foreign=randomUUID();
    for (const id of [workspace,foreign]) await client.query(
      "INSERT INTO workspaces(id,name,slug,status,default_timezone) VALUES($1,'B5a fixture',$2,'ACTIVE','Europe/Paris')",
      [id,"fixture-"+id]);
    const a=randomUUID(), b=randomUUID(), c=randomUUID();
    for (const [channel,owner] of [[a,workspace],[b,workspace],[c,foreign]]) {
      await client.query(`INSERT INTO channel_profiles(id,workspace_id,name,slug,niche,language,timezone,status,automation_level)
        VALUES($1,$2,'B5a fixture',$3,'science','fr','Europe/Paris','ACTIVE',1)`,[channel,owner,"fixture-"+channel]);
    }
    const def=randomUUID(), prodDef=randomUUID(), draft=randomUUID();
    for (const [id,key,status,version] of [[def,"specialist-mission","PUBLISHED",1],[prodDef,"fixture-production","PUBLISHED",1],[draft,"specialist-mission","DRAFT",2]]) {
      await client.query(`INSERT INTO workflow_definitions(id,key,version_number,status,graph,content_hash)
        VALUES($1,$2,$3,$4,'{"steps":[]}'::jsonb,$5)`,[id,key,version,status,randomUUID().replaceAll("-","").repeat(2)]);
    }
    const insert=(id:string,w:string,ch:string|null,d:string=def,scope="SPECIALIST_MISSION")=>client.query(
      `INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,correlation_id,workflow_scope,mission_channel_profile_id)
        VALUES($1,$2,$3,NULL,'PENDING',$4,$5,$6)`,[id,w,d,randomUUID(),scope,ch]);
    const wa=randomUUID(),wb=randomUUID(),wc=randomUUID();
    await insert(wa,workspace,a); await insert(wb,workspace,b); await insert(wc,foreign,c);
    const rows=await client.query(`SELECT id,workspace_id,mission_channel_profile_id,production_run_id,workflow_scope
      FROM workflow_runs WHERE id=ANY($1::uuid[]) ORDER BY id`,[[wa,wb,wc]]);
    assert.equal(rows.rowCount,3);
    for(const [id,w,ch] of [[wa,workspace,a],[wb,workspace,b],[wc,foreign,c]]) {
      const row=rows.rows.find(r=>r.id===id);
      assert.deepEqual(row,{id,workspace_id:w,mission_channel_profile_id:ch,production_run_id:null,workflow_scope:"SPECIALIST_MISSION"});
    }
    async function rejects(action:()=>Promise<unknown>,pattern:RegExp) {
      await client.query("SAVEPOINT b5a_invalid");
      try { await assert.rejects(action,pattern); }
      finally { await client.query("ROLLBACK TO SAVEPOINT b5a_invalid"); await client.query("RELEASE SAVEPOINT b5a_invalid"); }
    }
    await rejects(()=>insert(randomUUID(),workspace,c),/same workspace/);
    await rejects(()=>insert(randomUUID(),foreign,a),/same workspace/);
    await rejects(()=>insert(randomUUID(),workspace,a,prodDef),/own published workflow definition/);
    await rejects(()=>insert(randomUUID(),workspace,a,draft),/own published workflow definition/);
    await rejects(()=>insert(randomUUID(),workspace,null,def,"PRODUCTION"),/cannot be used for production/);
    await rejects(()=>client.query("UPDATE workflow_runs SET mission_channel_profile_id=$2 WHERE id=$1",[wa,b]),/scope and channel cannot be changed/);
    await rejects(()=>client.query("UPDATE workflow_runs SET workflow_scope='PRODUCTION' WHERE id=$1",[wa]),/scope and channel cannot be changed/);
    await rejects(()=>client.query("UPDATE workflow_runs SET status='RUNNING',started_at=now() WHERE id=$1",[wa]),/workflow_runs_mission_inactive_b5a/);
    await rejects(()=>client.query(`INSERT INTO step_runs(id,workflow_run_id,step_key,status,max_attempts)
      VALUES($1,$2,'academy.fixture','QUEUED',1)`,[randomUUID(),wa]),/Specialist step admission is not qualified/);
    const down=await readFile(new URL("../migrations/0069_specialist_workflow_scope.down.sql",import.meta.url),"utf8");
    await rejects(()=>client.query(down),/Cannot roll back 0069 while specialist mission workflows exist/);
    assert.equal((await client.query("SELECT id FROM workflow_runs WHERE id=ANY($1::uuid[])",[[wa,wb,wc]])).rowCount,3);
  } finally { await client.query("ROLLBACK"); client.release(); await pool.end(); }
});
