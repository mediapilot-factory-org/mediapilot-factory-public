import { thumbnailObjectKeyV1 } from "@mediapilot/application";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { composeThumbnailVariantsV1, officialThumbnailTemplateV1, createThumbnailPresentationProfileV1 } from "@mediapilot/domain";
import { createDatabasePool, PostgresThumbnailCandidateSetRepository, PostgresThumbnailPresentationProfileRepository } from "../src/index.js";
import { runMigrations, defaultMigrationsDirectory } from "../src/migrations/migration-runner.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedCurrentAuthorityPair } from "./helpers/story-authority-fixture.js";

const migration = "0056_thumbnail_profile_versions";
const raw = process.env.DATABASE_URL;
if (!raw || process.env.MEDIAPILOT_DB_TESTS !== "1" || process.env.MEDIAPILOT_DB_SEED !== "1") throw new Error("Disposable PostgreSQL test authority required");
const base = new URL(raw);
if (!["localhost", "127.0.0.1"].includes(base.hostname) || !base.pathname.endsWith("_test")) throw new Error("Loopback _test database required");

async function fixture(run: (input: { pool: ReturnType<typeof createDatabasePool>; url: string; legacy: string; insertProduction: (hash?: string) => Promise<string> }) => Promise<void>) {
  const name = "thumbnail_versions_" + randomUUID().replaceAll("-", "") + "_test";
  const admin = createDatabasePool({ connectionString: raw! });
  const legacy = await mkdtemp(join(tmpdir(), "mpf-profile-migrations-"));
  let pool: ReturnType<typeof createDatabasePool> | undefined;
  try {
    for (const file of await readdir(defaultMigrationsDirectory)) if (/^00[0-5][0-9]_.*\.(up|down)\.sql$/u.test(file) && file < "0056_") await copyFile(join(defaultMigrationsDirectory, file), join(legacy, file));
    await admin.query('CREATE DATABASE "' + name + '"');
    const target = new URL(raw!); target.pathname = "/" + name;
    const url = target.toString();
    await runMigrations({ connectionString: url, direction: "up", migrationsDirectory: legacy });
    await seedPilotProfile({ connectionString: url });
    pool = createDatabasePool({ connectionString: url });
    const p = pool;
    const strategyVersionId = randomUUID(), templateVersionId = randomUUID();
    await seedCurrentAuthorityPair(p, { workspaceId: PILOT_FIXTURES.workspace.id, channelProfileId: PILOT_FIXTURES.channelProfile.id, actorId: PILOT_FIXTURES.owner.id, strategyVersionId, templateVersionId, versionNumber: 1 });
    const insertProduction = async (hash?: string) => {
      const id = randomUUID();
      await p.query("INSERT INTO production_runs(id,workspace_id,story_id,channel_profile_id,format_type,status,strategy_version_id,template_version_id,requested_by" + (hash === undefined ? "" : ",thumbnail_presentation_profile_hash") + ") VALUES($1,$2,$3,$4,'YOUTUBE_LONG','COMPLETED',$5,$6,$7" + (hash === undefined ? "" : ",$8") + ")", [id, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.story.id, PILOT_FIXTURES.channelProfile.id, strategyVersionId, templateVersionId, PILOT_FIXTURES.owner.id, ...(hash === undefined ? [] : [hash])]);
      return id;
    };
    for (const direction of ["up", "down"]) await copyFile(join(defaultMigrationsDirectory, migration + "." + direction + ".sql"), join(legacy, migration + "." + direction + ".sql"));
    await run({ pool: p, url, legacy, insertProduction });
  } finally {
    await pool?.end();
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()", [name]);
    await admin.query('DROP DATABASE IF EXISTS "' + name + '"');
    await admin.end();
    await rm(legacy, { recursive: true, force: true });
  }
}
const scope = { workspaceId: PILOT_FIXTURES.workspace.id, channelProfileId: PILOT_FIXTURES.channelProfile.id };
function profile(version: string) {
  return createThumbnailPresentationProfileV1({ ...scope, profileId: "prestige-test", profileVersion: version, foreground: "#ffffff", background: "#111827", status: "PUBLISHED", titleSource: "APPROVED_STORY_TITLE", rightsUseContext: { platform: "YOUTUBE", territory: version === "1" ? "EU" : "FR", transformations: version === "1" ? [] : ["CROP", "PAN_ZOOM", "RESIZE"], attributionApplied: true }, publishedAt: "2026-11-09T00:00:00.000Z" });
}

test("0056 preserves historical profile bytes, pins old productions and selects only an explicit immutable version", async () => fixture(async ({ pool, url, legacy, insertProduction }) => {
  const profiles = new PostgresThumbnailPresentationProfileRepository(pool);
  const v1 = await profiles.provision(profile("1"));
  const oldId = await insertProduction();
  const beforeProfile = (await pool.query("SELECT to_jsonb(p) AS value FROM thumbnail_presentation_profiles p")).rows[0].value;
  const beforeProduction = (await pool.query("SELECT to_jsonb(p) AS value FROM production_runs p WHERE id=$1", [oldId])).rows[0].value;
  assert.deepEqual((await runMigrations({ connectionString: url, migrationsDirectory: legacy, direction: "up" })).applied, [migration]);
  assert.deepEqual((await pool.query("SELECT to_jsonb(p) AS value FROM thumbnail_presentation_profiles p")).rows[0].value, beforeProfile);
  const after = (await pool.query("SELECT to_jsonb(p) AS value FROM production_runs p WHERE id=$1", [oldId])).rows[0].value;
  assert.equal(after.thumbnail_presentation_profile_hash, v1.contentHash);
  delete after.thumbnail_presentation_profile_hash;
  assert.deepEqual(after, beforeProduction);
  const v2 = await profiles.provision(profile("2"));
  assert.equal(v2.profileVersion, "2");
  assert.notEqual(v2.contentHash, v1.contentHash);
  assert.deepEqual(await profiles.findExactlyOne({ ...scope, profileId: "prestige-test", profileVersion: "1" }), v1);
  assert.deepEqual(await profiles.findExactlyOne({ ...scope, contentHash: v2.contentHash }), v2);
  assert.equal(await profiles.findExactlyOne({ ...scope, contentHash: "0".repeat(64) }), null);
  assert.equal(await profiles.findExactlyOne({ ...scope, workspaceId: randomUUID(), contentHash: v2.contentHash }), null);
  await assert.rejects(profiles.findExactlyOne(scope), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  await assert.rejects(profiles.findExactlyOne({ ...scope, profileId: "prestige-test" }), { code: "THUMBNAIL_INVALID" });
  await assert.rejects(insertProduction("0".repeat(64)), { code: "23503" });
  const newId = await insertProduction(v2.contentHash);
  assert.equal((await pool.query("SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1", [oldId])).rows[0].thumbnail_presentation_profile_hash, v1.contentHash);
  assert.equal((await pool.query("SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1", [newId])).rows[0].thumbnail_presentation_profile_hash, v2.contentHash);
  assert.deepEqual(await profiles.findForProduction({ ...scope, productionRunId: oldId }), v1);
  assert.deepEqual(await profiles.findForProduction({ ...scope, productionRunId: newId }), v2);
  assert.equal(await profiles.findForProduction({ ...scope, workspaceId: randomUUID(), productionRunId: oldId }), null);
  await assert.rejects(pool.query("UPDATE production_runs SET thumbnail_presentation_profile_hash=$2 WHERE id=$1", [oldId, v2.contentHash]), /immutable/u);
  await assert.rejects(pool.query("UPDATE thumbnail_presentation_profiles SET profile_version='3' WHERE profile_version='1'"), /immutable/u);
  await assert.rejects(pool.query("DELETE FROM thumbnail_presentation_profiles WHERE profile_version='1'"), /immutable/u);
  await assert.rejects(profiles.provision(createThumbnailPresentationProfileV1({ ...v1, foreground: "#eeeeee" })), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  assert.deepEqual((await pool.query("SELECT to_jsonb(p) AS value FROM thumbnail_presentation_profiles p WHERE profile_version='1'")).rows[0].value, beforeProfile);
  await assert.rejects(runMigrations({ connectionString: url, migrationsDirectory: legacy, direction: "down" }), /0056.*preserv/u);
  assert.equal((await pool.query("SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1")).rows[0].name, migration);
}));

test("0056 safe rollback and re-upgrade retain a single historical authority; unselected new production cannot silently gain a default", async () => fixture(async ({ pool, url, legacy, insertProduction }) => {
  const profiles = new PostgresThumbnailPresentationProfileRepository(pool);
  const v1 = await profiles.provision(profile("1"));
  const id = await insertProduction();
  await runMigrations({ connectionString: url, migrationsDirectory: legacy, direction: "up" });
  assert.equal((await runMigrations({ connectionString: url, migrationsDirectory: legacy, direction: "down" })).rolledBack, migration);
  assert.deepEqual(await profiles.findExactlyOne(scope), v1);
  await runMigrations({ connectionString: url, migrationsDirectory: legacy, direction: "up" });
  assert.equal((await pool.query("SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1", [id])).rows[0].thumbnail_presentation_profile_hash, v1.contentHash);
  const unselected = await insertProduction();
  assert.equal((await pool.query("SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1", [unselected])).rows[0].thumbnail_presentation_profile_hash, null);
  assert.equal(await profiles.findForProduction({ ...scope, productionRunId: unselected }), null);
  await assert.rejects(runMigrations({ connectionString: url, migrationsDirectory: legacy, direction: "down" }), /0056.*preserv/u);
}));

test("0056 rollback preserves an explicit missing selection even when its scope has no profile", async () => fixture(async ({ pool, url, legacy, insertProduction }) => {
 await runMigrations({connectionString:url,migrationsDirectory:legacy,direction:"up"});
 const id=await insertProduction();
 assert.equal((await pool.query("SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1",[id])).rows[0].thumbnail_presentation_profile_hash,null);
 await assert.rejects(runMigrations({connectionString:url,migrationsDirectory:legacy,direction:"down"}),/0056.*preserv/u);
 assert.equal((await pool.query("SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1")).rows[0].name,migration);
 assert.equal(await new PostgresThumbnailPresentationProfileRepository(pool).findForProduction({...scope,productionRunId:id}),null);
}));

for(const reference of ["exact","missing"] as const) test("0056 candidate-first historical reference is "+reference+" and never replaced by the sole profile", async () => fixture(async ({pool,url,legacy,insertProduction})=>{
 const profiles=new PostgresThumbnailPresentationProfileRepository(pool);
 const v1=await profiles.provision(profile("1"));
 const id=await insertProduction(),workflowRunId=randomUUID(),stepRunId=randomUUID();
 const definition=(await pool.query("SELECT id FROM workflow_definitions ORDER BY id LIMIT 1")).rows[0].id;
 await pool.query("INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,current_stage,correlation_id)VALUES($1,$2,$3,$4,'PENDING','media.thumbnail',$5)",[workflowRunId,scope.workspaceId,definition,id,randomUUID()]);
 await pool.query("UPDATE production_runs SET workflow_run_id=$2 WHERE id=$1",[id,workflowRunId]);
 await pool.query("INSERT INTO step_runs(id,workflow_run_id,step_key,status,max_attempts)VALUES($1,$2,'media.thumbnail','BLOCKED',1)",[stepRunId,workflowRunId]);
 const variants=composeThumbnailVariantsV1({schemaVersion:"thumbnail-request.v1",...scope,template:officialThumbnailTemplateV1,title:"HISTORICAL",foreground:v1.foreground,background:v1.background,visual:{mode:"TEMPLATE_ONLY",useContext:v1.rightsUseContext}});
 const candidate={schemaVersion:"thumbnail-candidate-set.v1" as const,...scope,productionRunId:id,workflowRunId,stepRunId,storyId:PILOT_FIXTURES.story.id,title:"HISTORICAL",presentationProfileId:v1.profileId,presentationProfileHash:reference==="exact"?v1.contentHash:"0".repeat(64),templateHash:officialThumbnailTemplateV1.contentHash,variants:variants.map(variant=>({variant,objectKey:thumbnailObjectKeyV1(scope.workspaceId,scope.channelProfileId,variant),sha256:variant.svgSha256,bytes:variant.svgBytes}))};
 await new PostgresThumbnailCandidateSetRepository(pool).persist(candidate);
 const before=(await pool.query("SELECT candidate_snapshot FROM thumbnail_candidate_sets WHERE production_run_id=$1",[id])).rows[0].candidate_snapshot;
 if(reference==="exact"){
  await runMigrations({connectionString:url,migrationsDirectory:legacy,direction:"up"});
  assert.equal((await pool.query("SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1",[id])).rows[0].thumbnail_presentation_profile_hash,v1.contentHash);
 } else {
  await assert.rejects(runMigrations({connectionString:url,migrationsDirectory:legacy,direction:"up"}),{code:"23503"});
  assert.equal((await pool.query("SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1")).rows[0].name,"0055_explicit_production_start");
 }
 assert.deepEqual((await pool.query("SELECT candidate_snapshot FROM thumbnail_candidate_sets WHERE production_run_id=$1",[id])).rows[0].candidate_snapshot,before);
}));
