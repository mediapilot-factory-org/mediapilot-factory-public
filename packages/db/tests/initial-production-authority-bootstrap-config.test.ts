import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import type { Pool } from "pg";
import { academyRuntimeMigrationNames, assertAcademyRuntimeMigrationLedger, bootstrapInitialProductionAuthority, InitialProductionAuthorityBootstrapError } from "../src/initial-bootstrap/initial-production-authority-bootstrap.js";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import {
  assertStrongBootstrapBearerToken,
  parseInitialProductionBootstrapEnvironment,
  readInitialProductionBootstrapBearerToken,
} from "../src/initial-bootstrap/initial-production-authority-bootstrap-config.js";

const token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abCDef";

function environment(): Record<string, string> {
  return {
    MEDIAPILOT_INITIAL_PRODUCTION_BOOTSTRAP: "1",
    MEDIAPILOT_BOOTSTRAP_EXPECTED_DATABASE: "mediapilot_production",
    MEDIAPILOT_BOOTSTRAP_OCCURRED_AT: "2026-08-28T08:00:00.000Z",
    MEDIAPILOT_BOOTSTRAP_WORKSPACE_ID: "81000000-0000-4000-8000-000000000001",
    MEDIAPILOT_BOOTSTRAP_WORKSPACE_NAME: "MediaPilot Production",
    MEDIAPILOT_BOOTSTRAP_WORKSPACE_SLUG: "mediapilot-production",
    MEDIAPILOT_BOOTSTRAP_WORKSPACE_TIMEZONE: "Europe/Paris",
    MEDIAPILOT_BOOTSTRAP_USER_ID: "81000000-0000-4000-8000-000000000002",
    MEDIAPILOT_BOOTSTRAP_USER_EMAIL: "owner@example.test",
    MEDIAPILOT_BOOTSTRAP_USER_DISPLAY_NAME: "Production Owner",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_ID: "81000000-0000-4000-8000-000000000003",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_NAME: "Primary Channel",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_SLUG: "primary-channel",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_NICHE: "Verified explainers",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_LANGUAGE: "fr-FR",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_COUNTRY: "FR",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_TIMEZONE: "Europe/Paris",
    MEDIAPILOT_BOOTSTRAP_CHANNEL_AUTOMATION_LEVEL: "0",
    MEDIAPILOT_BOOTSTRAP_STRATEGY_VERSION_ID: "81000000-0000-4000-8000-000000000004",
    MEDIAPILOT_BOOTSTRAP_STRATEGY_VERSION_NUMBER: "1",
    MEDIAPILOT_BOOTSTRAP_STRATEGY_CONTENT_JSON: JSON.stringify({
      editorialLanguage: "fr-FR",
      targetAudience: "Adultes recherchant une information vérifiée.",
      editorialPromise: "Expliquer clairement sans spéculation.",
      contentPillars: ["Faits vérifiés", "Contexte utile"],
      editorialStyle: "Clair, sobre et précis.",
      editorialConstraints: ["Distinguer les faits des hypothèses."],
    }),
    MEDIAPILOT_BOOTSTRAP_TEMPLATE_VERSION_ID: "81000000-0000-4000-8000-000000000005",
    MEDIAPILOT_BOOTSTRAP_TEMPLATE_VERSION_NUMBER: "1",
    MEDIAPILOT_BOOTSTRAP_TEMPLATE_CONTENT_JSON: JSON.stringify({
      templateVersion: "1.0.0",
      canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
      duration: {
        formatClass: "STANDARD",
        minimumDesiredMs: 510_000,
        targetMs: 555_000,
        maximumDesiredMs: 600_000,
        audioMasterAuthoritative: true,
      },
      maximumConcurrentAssets: 8,
      zones: [
        { name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
        { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 500_000, maximumDurationMs: 570_000 },
        { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
      ],
    }),
    MEDIAPILOT_BOOTSTRAP_CREDENTIAL_ID: "81000000-0000-4000-8000-000000000006",
    MEDIAPILOT_BOOTSTRAP_CREDENTIAL_LABEL: "S10BIS-019 acceptance operator",
  };
}

test("bootstrap secret is accepted only through one bounded non-interactive source", async () => {
  assert.equal(assertStrongBootstrapBearerToken(`${token}\n`), token);
  assert.throws(
    () => assertStrongBootstrapBearerToken("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    /high-entropy/,
  );
  await assert.rejects(
    readInitialProductionBootstrapBearerToken(environment(), Readable.from([token])),
    /Exactly one/,
  );
  const env = { ...environment(), MEDIAPILOT_BOOTSTRAP_TOKEN_STDIN: "1" };
  assert.equal(
    await readInitialProductionBootstrapBearerToken(env, Readable.from([`${token}\n`])),
    token,
  );
});

test("bootstrap environment is explicit, bounded and does not accept raw-token variables", () => {
  const parsed = parseInitialProductionBootstrapEnvironment(environment(), token);
  assert.equal(parsed.workspace.slug, "mediapilot-production");
  assert.equal(parsed.user.email, "owner@example.test");
  assert.equal("status" in parsed.channel, false);
  assert.equal(parsed.credential.rawBearerToken, token);

  assert.throws(
    () => parseInitialProductionBootstrapEnvironment(
      { ...environment(), MEDIAPILOT_INITIAL_PRODUCTION_BOOTSTRAP: "0" },
      token,
    ),
    /required/,
  );
  assert.throws(
    () => parseInitialProductionBootstrapEnvironment(
      { ...environment(), MEDIAPILOT_BOOTSTRAP_USER_EMAIL: "OWNER@example.test" },
      token,
    ),
    /normalized/,
  );
});


// Exercise the real bootstrap entry point until it has validated the migration
// ledger. Only the PostgreSQL transport is simulated; no bootstrap writes occur.
interface LedgerRow {name:string;checksum:string}
const ledgerAccepted=new Error("Migration authority accepted before business reads");
async function readMigrationLedger(newline:"LF"|"CRLF"):Promise<LedgerRow[]>{
 const directory=new URL("../migrations/",import.meta.url);
 const names=(await readdir(directory)).filter(name=>name.endsWith(".up.sql")).sort();
 return Promise.all(names.map(async name=>{
  const lf=(await readFile(new URL(name,directory),"utf8")).replaceAll("\r\n","\n");
  // Preserve all older accepted LF digests; exercise both encodings for the later migrations.
  const bytes=newline==="CRLF" && ["0032_render_video_recovery.up.sql","0033_render_video_continuation.up.sql","0034_render_video_subtitle_continuation.up.sql","0035_s10bis019_final_manual_retry_budget.up.sql","0036_s10bis019_warning_acceptance_retry_budget.up.sql","0037_s10bis019_subtitle_timeout_retry_budget.up.sql","0038_s10bis019_subtitle_stderr_retry_budget.up.sql","0039_s10bis019_subtitle_fontselect_retry_budget.up.sql","0041_s10bis019_quality_retry_after_rights_schema.up.sql","0053_editorial_review_decisions.up.sql","0054_editorial_browser_auth.up.sql","0055_explicit_production_start.up.sql","0056_thumbnail_profile_versions.up.sql","0057_production_start_successors.up.sql","0058_editorial_dossier_revisions.up.sql","0059_youtube_oauth_audit_expiry.up.sql","0060_cockpit_browser_auth.up.sql","0061_channel_provisioning_drafts.up.sql","0063_channel_private_test_receipts.up.sql","0063z_piper_internal_voice_receipts.up.sql","0068_supertonic_f1_voice_receipts.up.sql","0069_specialist_workflow_scope.up.sql","0074_academy_codex_verified_admission.up.sql"].includes(name)?lf.replaceAll("\n","\r\n"):lf;
  return {name:name.slice(0,-7),checksum:createHash("sha256").update(bytes,"utf8").digest("hex")};
 }));
}
async function invokeBootstrapLedger(rows:readonly LedgerRow[]):Promise<unknown>{
 const client={
  async query(sql:string){
   if(sql.includes("current_database()")) return {rows:[{database_name:"mediapilot_production"}]};
   if(sql.includes("to_regclass('public.schema_migrations')")) return {rows:[{table_name:"schema_migrations"}]};
   if(sql.includes("SELECT name, checksum FROM schema_migrations")) return {rows};
   if(sql.includes("information_schema.tables")) throw ledgerAccepted;
   if(sql==="ROLLBACK" || sql.startsWith("BEGIN ") || sql.includes("pg_advisory_")) return {rows:[]};
   throw new Error("Unexpected query before migration authority validation");
  },
  release(){},
 };
 const pool={async connect(){return client;}} as unknown as Pool;
 try {await bootstrapInitialProductionAuthority(pool,parseInitialProductionBootstrapEnvironment(environment(),token));return undefined;}
 catch(error){return error;}
}
test("bootstrap recognizes the exact published ledger with LF and CRLF checksums",async()=>{
 for(const newline of ["LF","CRLF"] as const){
  const rows=await readMigrationLedger(newline);
  assert.equal(rows.length,70);assert.equal(rows.at(-1)?.name,"0078_academy_collective_exam_admission");
  assert.equal(await invokeBootstrapLedger(rows),ledgerAccepted,newline);
 }
});
test("the opt-in Academy runtime validates its exact authority migrations and accepts earlier private lineage",async()=>{
 for(const newline of ["LF","CRLF"] as const){
  const rows=await readMigrationLedger(newline);
  assert.doesNotThrow(()=>assertAcademyRuntimeMigrationLedger(rows));
  assert.doesNotThrow(()=>assertAcademyRuntimeMigrationLedger(rows.filter(row=>academyRuntimeMigrationNames.some(name=>name===row.name))));
  assert.throws(()=>assertAcademyRuntimeMigrationLedger(rows.filter(row=>row.name!=="0078_academy_collective_exam_admission")),/MIGRATION_LEDGER_INVALID/);
  assert.throws(()=>assertAcademyRuntimeMigrationLedger(rows.map(row=>row.name==="0076_academy_vps_attestation_provider"?{...row,checksum:"0".repeat(64)}:row)),/MIGRATION_LEDGER_INVALID/);
 }
});
test("bootstrap rejects absent, altered or unknown migration authority while preserving older digest checks",async()=>{
 const rows=await readMigrationLedger("LF");
 for(const invalid of [rows.slice(0,-1),rows.slice(0,-2),rows.slice(0,-3),rows.slice(0,-4),rows.map(row=>row.name==="0074_academy_codex_verified_admission"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0069_specialist_workflow_scope"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0063z_piper_internal_voice_receipts"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0068_supertonic_f1_voice_receipts"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0063_channel_private_test_receipts"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0061_channel_provisioning_drafts"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0060_cockpit_browser_auth"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0059_youtube_oauth_audit_expiry"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0058_editorial_dossier_revisions"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0057_production_start_successors"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0056_thumbnail_profile_versions"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0055_explicit_production_start"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0054_editorial_browser_auth"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0053_editorial_review_decisions"?{...row,checksum:"0".repeat(64)}:row),rows.map(row=>row.name==="0052_editorial_dossiers"?{...row,checksum:"0".repeat(64)}:row),[...rows,{name:"0064_unknown",checksum:"a".repeat(64)}]]){
  const error=await invokeBootstrapLedger(invalid);
  assert.ok(error instanceof InitialProductionAuthorityBootstrapError);
  assert.equal(error.code,"BOOTSTRAP_MIGRATION_AUTHORITY_INVALID");
 }
});

