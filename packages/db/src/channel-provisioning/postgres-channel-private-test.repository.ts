import { randomUUID } from "node:crypto";

import {
  channelPrivateFixtureSha256,
  isYoutubeGrant,
  YOUTUBE_DATA_SCOPES,
  type ChannelPrivateTestAvailability,
  type ChannelPrivateTestDetails,
  type ChannelPrivateTestOutcome,
  type ChannelPrivateTestReceipt,
  type ChannelPrivateTestRepository,
  type ChannelPrivateTestStatus,
  type ChannelPrivateTestTarget,
  type ChannelProvisioningScope,
} from "@mediapilot/application";
import { DomainError } from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

type Scope = Pick<ChannelProvisioningScope, "workspaceId" | "channelProfileId">;

interface ProfileRow extends QueryResultRow {
  id: string;
  version: number;
  status: string;
  connection_id: string | null;
  external_channel_id: string | null;
  connection_status: string | null;
  expires_at: Date | null;
  scopes: unknown;
  erasure_due: boolean;
  strategy_version_id: string | null;
  template_version_id: string | null;
}

interface ReceiptRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  channel_profile_id: string;
  profile_version: number;
  platform_connection_id: string;
  strategy_version_id: string;
  template_version_id: string;
  fixture_hash: string;
  authorized_by: string;
  status: ChannelPrivateTestStatus;
  video_identity_hash: string | null;
  private_verified_at: Date | null;
  confirmed_visibility: string | null;
}

function readReceipt(row: ReceiptRow): ChannelPrivateTestReceipt {
  return { testId: row.id, profileVersion: row.profile_version, status: row.status };
}

function conflict(message: string): never {
  throw new DomainError("CHANNEL_PROVISIONING_CONFLICT", message);
}

function availability(row: ProfileRow): ChannelPrivateTestAvailability {
  if (row.status === "ACTIVE" || row.status === "PAUSED") return "ACTIVATED";
  if (row.connection_id === null || row.external_channel_id === null) return "UNCONNECTED";
  if (!isYoutubeGrant(row.scopes) || !YOUTUBE_DATA_SCOPES.every((scope) => (row.scopes as readonly string[]).includes(scope))) {
    return "INSUFFICIENT_PERMISSIONS";
  }
  if (row.connection_status !== "ACTIVE" || row.erasure_due || row.expires_at === null || row.expires_at.getTime() <= Date.now()) {
    return "RECONNECT_REQUIRED";
  }
  if (row.strategy_version_id === null || row.template_version_id === null) return "AUTHORITIES_REQUIRED";
  return row.status === "ONBOARDING" ? "AVAILABLE" : "PROOF_REQUIRED";
}

function exactProof(row: ReceiptRow, profile: ProfileRow): boolean {
  return row.profile_version === profile.version && row.platform_connection_id === profile.connection_id
    && row.strategy_version_id === profile.strategy_version_id && row.template_version_id === profile.template_version_id
    && row.fixture_hash === channelPrivateFixtureSha256;
}

function confirmedPrivate(row: ReceiptRow): boolean {
  return row.status === "CONFIRMED" && row.video_identity_hash !== null
    && row.private_verified_at !== null && row.confirmed_visibility === "private";
}

async function transaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function owner(client: PoolClient, scope: ChannelProvisioningScope): Promise<void> {
  const result = await client.query(
    "SELECT 1 FROM workspace_memberships membership " +
    "JOIN users actor ON actor.id = membership.user_id AND actor.status = 'ACTIVE' " +
    "JOIN workspaces workspace ON workspace.id = membership.workspace_id AND workspace.status = 'ACTIVE' " +
    "WHERE membership.workspace_id = $1 AND membership.user_id = $2 AND membership.role = 'OWNER' " +
    "FOR SHARE OF membership, actor, workspace",
    [scope.workspaceId, scope.actorId],
  );
  if (result.rowCount !== 1) throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "Le profil est introuvable.");
}

async function profile(client: PoolClient, scope: Scope, lock = false): Promise<ProfileRow> {
  const result = await client.query<ProfileRow>(
    "SELECT profile.id, profile.version, profile.status, " +
    "connection.id AS connection_id, connection.external_channel_id, connection.status AS connection_status, " +
    "connection.token_expires_at AS expires_at, connection.scopes, " +
    "COALESCE(youtube_data_erasure_due(profile.workspace_id, profile.id, connection.id), false) AS erasure_due, " +
    "strategy.id AS strategy_version_id, template.id AS template_version_id " +
    "FROM channel_profiles profile " +
    "LEFT JOIN platform_connections connection ON connection.channel_profile_id = profile.id " +
    "AND connection.workspace_id = profile.workspace_id AND connection.platform = 'YOUTUBE' " +
    "AND connection.external_channel_id = profile.provisioning_settings->>'expectedYoutubeChannelId' " +
    "LEFT JOIN strategy_versions strategy ON strategy.id = profile.current_strategy_version_id " +
    "AND strategy.workspace_id = profile.workspace_id AND strategy.channel_profile_id = profile.id AND strategy.status = 'PUBLISHED' " +
    "LEFT JOIN template_versions template ON template.id = profile.current_template_version_id " +
    "AND template.workspace_id = profile.workspace_id AND template.channel_profile_id = profile.id AND template.status = 'PUBLISHED' " +
    "WHERE profile.workspace_id = $1 AND profile.id = $2 AND profile.provisioning_settings IS NOT NULL" +
    (lock ? " FOR UPDATE OF profile" : ""),
    [scope.workspaceId, scope.channelProfileId],
  );
  const row = result.rows[0];
  if (row === undefined || result.rowCount !== 1) throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "Le profil est introuvable.");
  return row;
}

async function receipt(client: PoolClient, scope: Scope): Promise<ReceiptRow | null> {
  const result = await client.query<ReceiptRow>(
    "SELECT * FROM channel_private_test_receipts WHERE workspace_id = $1 AND channel_profile_id = $2",
    [scope.workspaceId, scope.channelProfileId],
  );
  return result.rows[0] ?? null;
}

async function audit(client: PoolClient, scope: Scope, actorId: string, action: string, testId: string, status: string): Promise<void> {
  await client.query(
    "INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary) " +
    "VALUES ($1,$2,'USER',$3,$4,'CHANNEL_PROFILE',$5,$6)",
    [randomUUID(), scope.workspaceId, actorId, action, scope.channelProfileId, JSON.stringify({ testId, status })],
  );
}

export class PostgresChannelPrivateTestRepository implements ChannelPrivateTestRepository {
  public constructor(private readonly pool: Pool) {}

  public inspect(scope: ChannelProvisioningScope): Promise<ChannelPrivateTestDetails> {
    return transaction(this.pool, async (client) => {
      await owner(client, scope);
      const current = await profile(client, scope);
      const found = await receipt(client, scope);
      const ready = availability(current);
      return {
        availability: ready === "AVAILABLE" && found !== null && !exactProof(found, current) ? "PROOF_REQUIRED" : ready,
        receipt: found === null ? null : readReceipt(found),
      };
    });
  }

  public admit(scope: ChannelProvisioningScope, expectedVersion: number): Promise<ChannelPrivateTestReceipt> {
    return transaction(this.pool, async (client) => {
      await owner(client, scope);
      const current = await profile(client, scope, true);
      if (current.version !== expectedVersion || availability(current) !== "AVAILABLE") {
        return conflict("Les autorisations YouTube et les versions publiées du profil sont requises.");
      }
      const found = await receipt(client, scope);
      if (found !== null) {
        if (!exactProof(found, current)) return conflict("Le profil a déjà une tentative de test privé.");
        return readReceipt(found);
      }
      const result = await client.query<ReceiptRow>(
        "INSERT INTO channel_private_test_receipts (id,workspace_id,channel_profile_id,profile_version," +
        "platform_connection_id,strategy_version_id,template_version_id,fixture_hash,authorized_by,status) " +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'AUTHORIZED') RETURNING *",
        [randomUUID(), scope.workspaceId, scope.channelProfileId, current.version, current.connection_id,
          current.strategy_version_id, current.template_version_id, channelPrivateFixtureSha256, scope.actorId],
      );
      const inserted = result.rows[0];
      if (!inserted) return conflict("Impossible d’enregistrer le test privé.");
      await audit(client, scope, scope.actorId, "CHANNEL_PRIVATE_TEST_AUTHORIZED", inserted.id, inserted.status);
      return readReceipt(inserted);
    });
  }

  public activate(scope: ChannelProvisioningScope, expectedVersion: number): Promise<void> {
    return transaction(this.pool, async (client) => {
      await owner(client, scope);
      let current = await profile(client, scope, true);
      if (current.connection_id !== null) {
        await client.query("SELECT id FROM platform_connections WHERE id = $1 FOR SHARE", [current.connection_id]);
        current = await profile(client, scope);
      }
      const found = await receipt(client, scope);
      if (found !== null && confirmedPrivate(found) && current.status === "ACTIVE"
        && current.version === expectedVersion + 1 && found.profile_version === expectedVersion) return;
      if (current.version !== expectedVersion || availability(current) !== "AVAILABLE"
        || found === null || !confirmedPrivate(found) || !exactProof(found, current)) {
        return conflict("Un test privé confirmé pour cette version du profil est requis.");
      }
      await client.query(
        "UPDATE channel_profiles SET status = 'ACTIVE', version = version + 1, updated_at = GREATEST(updated_at, now()) " +
        "WHERE workspace_id = $1 AND id = $2",
        [scope.workspaceId, scope.channelProfileId],
      );
      await audit(client, scope, scope.actorId, "CHANNEL_ACTIVATED_AFTER_PRIVATE_TEST", found.id, "ACTIVE");
    });
  }

  public claim(): Promise<ChannelPrivateTestTarget | null> {
    return transaction(this.pool, async (client) => {
      // Select profile first. OWNER mutations lock the profile before inspecting a receipt.
      const candidate = await client.query<ReceiptRow>(
        "SELECT receipt.* FROM channel_private_test_receipts receipt " +
        "JOIN channel_profiles profile ON profile.id = receipt.channel_profile_id AND profile.workspace_id = receipt.workspace_id " +
        "WHERE receipt.status = 'AUTHORIZED' ORDER BY receipt.authorized_at, receipt.id LIMIT 1 " +
        "FOR UPDATE OF profile, receipt SKIP LOCKED",
      );
      const row = candidate.rows[0];
      if (row === undefined) return null;
      const scope = { workspaceId: row.workspace_id, channelProfileId: row.channel_profile_id };
      const current = await profile(client, scope);
      const actor = await client.query(
        "SELECT 1 FROM workspace_memberships membership " +
        "JOIN workspaces workspace ON workspace.id = membership.workspace_id AND workspace.status = 'ACTIVE' " +
        "JOIN users actor ON actor.id = membership.user_id AND actor.status = 'ACTIVE' " +
        "WHERE membership.workspace_id = $1 AND membership.user_id = $2 AND membership.role = 'OWNER'",
        [row.workspace_id, row.authorized_by],
      );
      const canDispatch = actor.rowCount === 1 && current.external_channel_id !== null
        && availability(current) === "AVAILABLE" && exactProof(row, current);
      await client.query(
        "UPDATE channel_private_test_receipts SET status = $2, started_at = now(), " +
        "finished_at = CASE WHEN $2 = 'FAILED' THEN now() END WHERE id = $1",
        [row.id, canDispatch ? "RUNNING" : "FAILED"],
      );
      if (!canDispatch || current.external_channel_id === null) return null;
      return {
        testId: row.id, ...scope, platformConnectionId: row.platform_connection_id,
        externalChannelId: current.external_channel_id, fixtureHash: row.fixture_hash,
      };
    });
  }

  public recordUploadIdentity(testId: string, videoIdentityHash: string): Promise<void> {
    return this.updateOutcome(testId, async (client) => {
      const result = await client.query(
        "UPDATE channel_private_test_receipts SET status = 'UNKNOWN', video_identity_hash = $2, " +
        "finished_at = GREATEST(started_at, now()) WHERE id = $1 AND status = 'RUNNING'",
        [testId, videoIdentityHash],
      );
      if (result.rowCount !== 1) return conflict("Le reçu de test privé n’est plus exécutable.");
    });
  }

  public finish(testId: string, outcome: ChannelPrivateTestOutcome): Promise<void> {
    return this.updateOutcome(testId, async (client) => {
      const result = await client.query(
        "UPDATE channel_private_test_receipts SET status = $2, video_identity_hash = $3, " +
        "confirmed_visibility = $4, private_verified_at = $5, " +
        "finished_at = GREATEST(started_at, now(), $5::timestamptz) WHERE id = $1 AND (" +
        "(status = 'RUNNING' AND $2 <> 'CONFIRMED') OR " +
        "(status = 'UNKNOWN' AND video_identity_hash = $3 AND $2 IN ('UNKNOWN','CONFIRMED')))",
        [testId, outcome.status, "videoIdentityHash" in outcome ? outcome.videoIdentityHash ?? null : null,
          outcome.status === "CONFIRMED" ? outcome.visibility : null,
          outcome.status === "CONFIRMED" ? outcome.observedAt : null],
      );
      if (result.rowCount !== 1) return conflict("Le reçu de test privé n’est plus exécutable.");
    });
  }

  private updateOutcome(testId: string, update: (client: PoolClient) => Promise<void>): Promise<void> {
    return transaction(this.pool, async (client) => {
      const result = await client.query<{ platform_connection_id: string }>(
        "SELECT platform_connection_id FROM channel_private_test_receipts WHERE id = $1",
        [testId],
      );
      const connectionId = result.rows[0]?.platform_connection_id;
      if (connectionId === undefined) return conflict("Le reçu de test privé n’est plus exécutable.");
      // The withdrawal barrier must also fence responses received before the request was accepted.
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))",
        ["youtube-authorized-data.v1:" + connectionId]);
      const allowed = await client.query(
        "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM youtube_data_erasure_requests WHERE platform_connection_id = $1)",
        [connectionId],
      );
      if (allowed.rowCount !== 1) return conflict("Le reçu de test privé n’est plus exécutable.");
      await update(client);
    });
  }
}
