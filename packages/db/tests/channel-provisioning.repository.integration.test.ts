import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "pg";

import { createAiTechChannelDraftInput, createChannelProvisioningPack, YoutubeAccessTokenCipher, YoutubeRefreshTokenCipher, YOUTUBE_DATA_SCOPES } from "@mediapilot/application";

import { createDatabasePool, PostgresChannelPrivateTestRepository, PostgresChannelProvisioningRepository, PostgresYoutubeAuthorizedDataAccess, PostgresYoutubeConnectionRepository } from "../src/index.js";
import { seedCurrentAuthorityPair } from "./helpers/story-authority-fixture.js";
import { runMigrations } from "../src/migrations/migration-runner.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1" ||
  !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) {
  throw new Error("Channel provisioning integration tests require a disposable PostgreSQL _test database");
}

const name = `channel_provisioning_${process.pid}_${randomUUID().replaceAll("-","").slice(0,16)}_test`;
if (!/^channel_provisioning_[0-9]+_[0-9a-f]{16}_test$/u.test(name) ||
    new URL(databaseUrl).pathname.slice(1) === name) throw new Error("Unsafe disposable database name");
const target = new URL(databaseUrl);
target.pathname = "/" + name;
const connectionString = target.toString();

let pool: ReturnType<typeof createDatabasePool>;
let opened = false;
let repository: PostgresChannelProvisioningRepository;
let created = false;

async function modifyFixtureDatabase(operation: "CREATE" | "DROP"): Promise<void> {
  const adminUrl = new URL(databaseUrl!);
  adminUrl.pathname = "/postgres";
  const client = new Client({connectionString: adminUrl.toString()});
  try {
    await client.connect();
    await client.query(operation + ' DATABASE "' + name + '"');
  } finally {
    await client.end();
  }
}

const workspaceId = "76000000-0000-4000-8000-000000000001";
const foreignWorkspaceId = "76000000-0000-4000-8000-000000000002";
const actorId = "76000000-0000-4000-8000-000000000003";
const editorId = "76000000-0000-4000-8000-000000000004";
const channelProfileId = "76000000-0000-4000-8000-000000000005";
const copyId = "76000000-0000-4000-8000-000000000006";
const scope = { workspaceId, actorId, channelProfileId };
const draftInput = createAiTechChannelDraftInput({ name: "Fixture channel", slug: "fixture-channel" });

async function clearDrafts(): Promise<void> {
  await pool.query("DELETE FROM audit_logs WHERE workspace_id = ANY($1::uuid[])", [[workspaceId, foreignWorkspaceId]]);
  await pool.query("DELETE FROM channel_profiles WHERE workspace_id = ANY($1::uuid[])", [[workspaceId, foreignWorkspaceId]]);
}

test.before(async () => {
  await modifyFixtureDatabase("CREATE");
  created = true;
  await runMigrations({connectionString, direction:"up"});
  pool = createDatabasePool({connectionString, maxConnections:4});
  opened = true;
  repository = new PostgresChannelProvisioningRepository(pool);
  await pool.query(
    "INSERT INTO workspaces (id,name,slug,status,default_timezone) VALUES " +
    "($1,'C3 workspace','c3-workspace','ACTIVE','Europe/Paris'), " +
    "($2,'C3 foreign workspace','c3-foreign-workspace','ACTIVE','Europe/Paris')",
    [workspaceId, foreignWorkspaceId],
  );
  await pool.query(
    "INSERT INTO users (id,email,display_name,status) VALUES " +
    "($1,'c3-owner@example.test','C3 owner','ACTIVE'),($2,'c3-editor@example.test','C3 editor','ACTIVE')",
    [actorId, editorId],
  );
  await pool.query(
    "INSERT INTO workspace_memberships (workspace_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'EDITOR'),($4,$2,'OWNER')",
    [workspaceId, actorId, editorId, foreignWorkspaceId],
  );
});

test.after(async () => {
  try {
    if (opened) await pool.end();
  } finally {
    if (created) await modifyFixtureDatabase("DROP");
  }
});

test("C3 persists only scoped drafts and audits a concurrent retry and update once", async () => {
  const results = await Promise.all([repository.create(scope, draftInput), repository.create(scope, draftInput)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].status, "DRAFT");
  assert.equal(results[0].version, 1);
  assert.equal(await repository.get({ ...scope, workspaceId: foreignWorkspaceId }), null);
  await assert.rejects(repository.list({ ...scope, actorId: editorId }), { code: "CHANNEL_PROVISIONING_NOT_FOUND" });
  await assert.rejects(repository.create({ ...scope, channelProfileId: copyId }, draftInput), { code: "CHANNEL_PROVISIONING_CONFLICT" });

  const youtubeId = "UC1111111111111111111111";
  const updatedInput = { ...draftInput, expectedYoutubeChannelId: youtubeId, description: "Documentaires sur l’IA" };
  const writes = await Promise.allSettled([
    repository.update(scope, 1, updatedInput),
    repository.update(scope, 1, { ...updatedInput, description: "Édition concurrente" }),
  ]);
  assert.equal(writes.filter((write) => write.status === "fulfilled").length, 1);
  assert.equal(writes.filter((write) => write.status === "rejected").length, 1);
  const current = await repository.get(scope);
  assert.equal(current?.version, 2);
  assert.equal(current?.expectedYoutubeChannelId, youtubeId);
  assert.equal(current?.status, "DRAFT");

  await assert.rejects(
    repository.copy({ ...scope, channelProfileId: copyId, workspaceId: foreignWorkspaceId }, channelProfileId,
      { name: "Copie refusée", slug: "copie-refusee" }),
    { code: "CHANNEL_PROVISIONING_NOT_FOUND" },
  );
  const copy = await repository.copy({ ...scope, channelProfileId: copyId }, channelProfileId,
    { name: "Autre chaîne", slug: "autre-chaine" });
  assert.equal(copy.expectedYoutubeChannelId, null);
  assert.equal(copy.description, null);
  assert.equal(copy.status, "DRAFT");
  assert.equal(copy.version, 1);
  assert.equal((await repository.list(scope)).length, 2);
  assert.equal(createChannelProvisioningPack(copy).profileVersion, 1);

  const audits = await pool.query("SELECT action, count(*)::int AS count FROM audit_logs WHERE workspace_id=$1 GROUP BY action ORDER BY action",
    [workspaceId]);
  assert.deepEqual(audits.rows, [
    { action: "CHANNEL_DRAFT_COPIED", count: 1 },
    { action: "CHANNEL_DRAFT_CREATED", count: 1 },
    { action: "CHANNEL_DRAFT_UPDATED", count: 1 },
  ]);
  const connections = await pool.query("SELECT id FROM platform_connections WHERE workspace_id = $1", [workspaceId]);
  assert.equal(connections.rowCount, 0);
});

test("C3 migration refuses rollback with drafts and can reapply without altering an existing ordinary profile", async () => {
  const migration = "0061_channel_provisioning_drafts";
  const privateTestMigration = "0063_channel_private_test_receipts";
  const piperMigration = "0063z_piper_internal_voice_receipts";
  await clearDrafts();
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, piperMigration);
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, privateTestMigration);
  await repository.create(scope, draftInput);
  await assert.rejects(runMigrations({ connectionString, direction: "down" }), /drafts prevent rollback/i);
  assert.equal((await repository.get(scope))?.name, draftInput.name);
  await clearDrafts();
  await pool.query(
    "INSERT INTO channel_profiles (id,workspace_id,name,slug,niche,language,timezone,status) " +
    "VALUES ($1,$2,'Legacy','c3-legacy','Technology','fr','Europe/Paris','ACTIVE')",
    [channelProfileId, workspaceId],
  );
  const readLegacy = () => pool.query("SELECT id, name, status, version FROM channel_profiles WHERE id = $1", [channelProfileId]);
  const before = (await readLegacy()).rows;
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, migration);
  assert.deepEqual((await readLegacy()).rows, before);
  assert.deepEqual((await runMigrations({ connectionString, direction: "up" })).applied, [migration, privateTestMigration, piperMigration, "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
  assert.deepEqual((await readLegacy()).rows, before);
  assert.equal(await repository.get(scope), null);
  await clearDrafts();
});

test("C3 private qualification binds a confirmed one-shot test before activation", async () => {
  const clean = new PostgresChannelPrivateTestRepository(pool);
  const channel = { ...scope, channelProfileId: randomUUID() };
  const draft = await repository.create(channel, { ...draftInput, slug: "c3-private-test", proposedHandle: "@c3-private" });
  assert.equal((await clean.inspect(channel)).availability, "UNCONNECTED");
  const keyRing = { activeKeyVersion: "fixture", keys: { fixture: Buffer.alloc(32, 7).toString("base64url") } };
  const credentials = new PostgresYoutubeConnectionRepository(pool);
  const at = new Date();
  const connection = {
    ...channel,
    externalChannelId: "UC1111111111111111111111",
    encryptedAccessToken: new YoutubeAccessTokenCipher(keyRing).encrypt("synthetic-access"),
    encryptedRefreshToken: new YoutubeRefreshTokenCipher(keyRing).encrypt("synthetic-refresh"),
    scopes: YOUTUBE_DATA_SCOPES,
    tokenExpiresAt: new Date(at.getTime() + 60 * 60 * 1000),
    verifiedAt: at,
    authorizationStartedAt: at,
    cockpit: { profileVersion: draft.version, proposedHandle: "@c3-private", expectedYoutubeChannelId: null },
  };
  await assert.rejects(credentials.createVerified({
    ...connection, cockpit: { ...connection.cockpit, profileVersion: draft.version + 1 },
  }));
  await credentials.createVerified(connection);
  assert.equal((await repository.get(channel))?.status, "ONBOARDING");
  assert.equal((await clean.inspect(channel)).availability, "AUTHORITIES_REQUIRED");
  const selected = await seedCurrentAuthorityPair(pool, {
    ...channel, strategyVersionId: randomUUID(), templateVersionId: randomUUID(), versionNumber: 1,
  });
  const expectedVersion = selected.channelVersion;
  await assert.rejects(clean.activate(channel, expectedVersion), { code: "CHANNEL_PROVISIONING_CONFLICT" });
  await assert.rejects(clean.admit({ ...channel, actorId: editorId }, expectedVersion), { code: "CHANNEL_PROVISIONING_NOT_FOUND" });
  const admissions = await Promise.all([clean.admit(channel, expectedVersion), clean.admit(channel, expectedVersion)]);
  assert.deepEqual(admissions[0], admissions[1]);
  const savedInput = { ...draftInput, slug: "c3-private-test", proposedHandle: "@c3-private",
    expectedYoutubeChannelId: connection.externalChannelId };
  await assert.rejects(repository.update(channel, expectedVersion, { ...savedInput, name: "Nom modifié pendant le test" }),
    { code: "CHANNEL_PROVISIONING_CONFLICT" });
  assert.equal((await repository.update(channel,expectedVersion,savedInput)).version,expectedVersion);
  assert.equal((await clean.inspect(channel)).availability,"AVAILABLE");
  const privateScope = {
    workspaceId: channel.workspaceId,
    channelProfileId: channel.channelProfileId,
    platformConnectionId: (await pool.query<{ id: string }>(
      "SELECT id FROM platform_connections WHERE workspace_id=$1 AND channel_profile_id=$2",
      [channel.workspaceId, channel.channelProfileId],
    )).rows[0]!.id,
    channelPrivateTestId: admissions[0].testId,
  };
  const authorized = new PostgresYoutubeAuthorizedDataAccess(pool);
  const simulate = async () => ({ status: 200 });
  const denied = { code: "YOUTUBE_DATA_ACCESS_BLOCKED" };
  await assert.rejects(authorized.withPrivateTestAccess(privateScope, simulate, "videos.insert"), denied);
  const before = await repository.inspectAuthorities(channel);
  assert.equal(before.canPublish, false);
  assert.equal(before.published?.template, null);
  await assert.rejects(repository.publishAuthorities(channel, expectedVersion, {
    templateVersion: "1.0.0", targetDurationMs: 600_000, maximumConcurrentAssets: 1, zones: [],
  }), { code: "CHANNEL_PROVISIONING_CONFLICT" });
  const claims = await Promise.all([clean.claim(), clean.claim()]);
  assert.equal(claims.filter((claim) => claim !== null).length, 1);
  assert.equal(await clean.claim(), null);
  await assert.rejects(clean.activate(channel, expectedVersion), { code: "CHANNEL_PROVISIONING_CONFLICT" });
  await assert.rejects(pool.query(
    "UPDATE channel_private_test_receipts SET status='CONFIRMED', finished_at=now() WHERE id=$1",
    [admissions[0].testId],
  ), { code: "23514" });
  await assert.rejects(authorized.withAccess(privateScope, simulate), denied);
  await assert.rejects(authorized.withPrivateTestAccess(privateScope, simulate, "videos.list"), denied);
  await assert.rejects(authorized.withPrivateTestAccess(privateScope, simulate, "upload.probe"), denied);
  await assert.rejects(authorized.withPrivateTestAccess(
    { ...privateScope, channelPrivateTestId: randomUUID() }, simulate, "videos.insert",
  ), denied);
  assert.deepEqual(await authorized.withPrivateTestAccess(privateScope, simulate, "videos.insert"), { status: 200 });
  assert.deepEqual(await authorized.withPrivateTestAccess(privateScope, simulate, "upload.chunk"), { status: 200 });
  const fixtureCommitment = "a".repeat(64);
  await clean.recordUploadIdentity(admissions[0].testId, fixtureCommitment);
  assert.equal((await clean.inspect(channel)).receipt?.status, "UNKNOWN");
  assert.deepEqual(await authorized.withPrivateTestAccess(privateScope, simulate, "videos.list"), { status: 200 });
  await assert.rejects(authorized.withPrivateTestAccess(privateScope, simulate, "upload.chunk"), denied);
  assert.equal(await clean.claim(), null);
  await assert.rejects(clean.activate(channel, expectedVersion), { code: "CHANNEL_PROVISIONING_CONFLICT" });
  await assert.rejects(clean.finish(admissions[0].testId, {
    status: "CONFIRMED", visibility: "private", videoIdentityHash: "b".repeat(64), observedAt: new Date(),
  }), { code: "CHANNEL_PROVISIONING_CONFLICT" });
  await clean.finish(admissions[0].testId, {
    status: "CONFIRMED", visibility: "private", videoIdentityHash: fixtureCommitment, observedAt: new Date(),
  });
  const persisted = await pool.query<{ video_identity_hash: string; private_verified_at: Date; confirmed_visibility: string }>(
    "SELECT video_identity_hash, private_verified_at, confirmed_visibility FROM channel_private_test_receipts WHERE id = $1",
    [admissions[0].testId],
  );
  assert.equal(persisted.rows[0]?.video_identity_hash, fixtureCommitment);
  assert.equal(persisted.rows[0]?.confirmed_visibility, "private");
  assert.ok(persisted.rows[0]?.private_verified_at instanceof Date);
  await assert.rejects(clean.activate({ ...channel, workspaceId: foreignWorkspaceId }, expectedVersion), {
    code: "CHANNEL_PROVISIONING_NOT_FOUND",
  });
  await clean.activate(channel, expectedVersion);
  await clean.activate(channel, expectedVersion);
  assert.equal((await repository.get(channel))?.status, "ACTIVE");
  const { channelPrivateTestId: _, ...ordinaryScope } = privateScope;
  assert.deepEqual(await authorized.withAccess(ordinaryScope, simulate), { status: 200 });
  await assert.rejects(authorized.withPrivateTestAccess(privateScope, simulate, "videos.list"), denied);
  await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_WITHDRAWAL',clock_timestamp())",
    [channel.workspaceId, channel.channelProfileId, privateScope.platformConnectionId, channel.actorId]);
  assert.equal((await clean.inspect(channel)).receipt?.status, "UNKNOWN");
  const erased = await pool.query(
    "SELECT video_identity_hash, confirmed_visibility, private_verified_at FROM channel_private_test_receipts WHERE id=$1",
    [admissions[0].testId],
  );
  assert.deepEqual(erased.rows[0], { video_identity_hash: null, confirmed_visibility: null, private_verified_at: null });
  await assert.rejects(authorized.withAccess(ordinaryScope, simulate), denied);
  assert.equal(await clean.claim(), null);
  const piperMigration = "0063z_piper_internal_voice_receipts";
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({ connectionString, direction: "down" })).rolledBack, piperMigration);
  await assert.rejects(runMigrations({ connectionString, direction: "down" }), /receipts prevent rollback/i);
  assert.deepEqual((await runMigrations({ connectionString, direction: "up" })).applied, [piperMigration, "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
});

test("C3 publishes the saved strategy and supplied launch template exactly once, in one OWNER transaction", async () => {
  const channel = { ...scope, channelProfileId: randomUUID() };
  const draft = await repository.create(channel, { ...draftInput, slug: "c3-launch-authorities" });
  assert.deepEqual(await repository.inspectAuthorities(channel), { version: draft.version, canPublish: true, published: null });
  const template = {
    templateVersion: "1.0.0", maximumConcurrentAssets: 4, targetDurationMs: 600_000,
    zones: [
      { name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 10_000, maximumDurationMs: 60_000 },
      { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 450_000, maximumDurationMs: 660_000 },
      { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 10_000, maximumDurationMs: 60_000 },
    ],
  } as const;

  await assert.rejects(repository.publishAuthorities({ ...channel, actorId: editorId }, draft.version, template),
    { code: "CHANNEL_PROVISIONING_NOT_FOUND" });
  await assert.rejects(repository.publishAuthorities({ ...channel, workspaceId: foreignWorkspaceId }, draft.version, template),
    { code: "CHANNEL_PROVISIONING_NOT_FOUND" });
  await assert.rejects(repository.publishAuthorities(channel, draft.version, { ...template, targetDurationMs: 720_000 }),
    { code: "TEMPLATE_VERSION_INVALID" });

  await pool.query(`
    CREATE FUNCTION fail_channel_authority_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.action = 'CHANNEL_AUTHORITIES_PUBLISHED' THEN RAISE EXCEPTION 'fixture audit failure'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fail_channel_authority_audit BEFORE INSERT ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION fail_channel_authority_audit();
  `);
  try {
    await assert.rejects(repository.publishAuthorities(channel, draft.version, template), /fixture audit failure/);
  } finally {
    await pool.query("DROP TRIGGER fail_channel_authority_audit ON audit_logs");
    await pool.query("DROP FUNCTION fail_channel_authority_audit()");
  }
  for (const table of ["strategy_versions", "template_versions"]) {
    assert.equal((await pool.query(`SELECT 1 FROM ${table} WHERE workspace_id=$1 AND channel_profile_id=$2`,
      [channel.workspaceId, channel.channelProfileId])).rowCount, 0);
  }
  assert.equal((await repository.get(channel))?.version, draft.version);
  const matches = await Promise.all([
    repository.publishAuthorities(channel, draft.version, template),
    repository.publishAuthorities(channel, draft.version, template),
  ]);
  assert.deepEqual(matches, [
    { version: draft.version + 1, strategyVersion: 1, templateVersion: 1 },
    { version: draft.version + 1, strategyVersion: 1, templateVersion: 1 },
  ]);
  assert.deepEqual(await repository.inspectAuthorities(channel), {
    version: draft.version + 1, canPublish: true, published: { strategyVersion: 1, templateVersion: 1, template },
  });
  await assert.rejects(repository.publishAuthorities(channel, draft.version, { ...template, targetDurationMs: 610_000 }),
    { code: "CHANNEL_PROVISIONING_CONFLICT" });
  const result = await pool.query(
    "SELECT profile.status, strategy.snapshot AS strategy, template.snapshot AS template FROM channel_profiles profile " +
    "JOIN strategy_versions strategy ON strategy.id=profile.current_strategy_version_id " +
    "JOIN template_versions template ON template.id=profile.current_template_version_id " +
    "WHERE profile.workspace_id=$1 AND profile.id=$2",
    [channel.workspaceId, channel.channelProfileId],
  );
  assert.equal(result.rows[0]?.status, "DRAFT");
  assert.equal(result.rows[0]?.strategy.status, "PUBLISHED");
  assert.equal(result.rows[0]?.strategy.content.editorialLanguage, draft.language);
  assert.equal(result.rows[0]?.strategy.content.editorialPromise, draft.settings.strategy.editorialPromise);
  assert.deepEqual(result.rows[0]?.template.content.duration, {
    formatClass: "DOCUMENTARY_LAUNCH", minimumDesiredMs: 480_000, targetMs: 600_000,
    maximumDesiredMs: 720_000, audioMasterAuthoritative: true,
  });
  const audits = await pool.query(
    "SELECT after_summary FROM audit_logs WHERE workspace_id=$1 AND resource_id=$2 AND action='CHANNEL_AUTHORITIES_PUBLISHED'",
    [channel.workspaceId, channel.channelProfileId],
  );
  assert.equal(audits.rowCount, 1);
  assert.equal(audits.rows[0]?.after_summary.version, draft.version + 1);
});
