import { randomUUID } from "node:crypto";

import type {
  EncryptedYoutubeRefreshTokenV1,
} from "@mediapilot/application";
import { YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1 } from "@mediapilot/application";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface RefreshTokenRow extends QueryResultRow {
  refresh_token_ciphertext: Buffer | null;
  refresh_token_key_version: string | null;
  refresh_token_iv: Buffer | null;
  refresh_token_auth_tag: Buffer | null;
}

interface ConnectionStateRow extends QueryResultRow {
  channel_profile_id: string;
  refresh_token_key_version: string | null;
}

export interface StoreYoutubeRefreshTokenInput {
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly actorId: string;
  readonly correlationId: string;
  readonly encrypted: EncryptedYoutubeRefreshTokenV1;
}

export class PostgresYoutubeRefreshTokenRepository {
  public constructor(private readonly pool: Pool) {}

  public async find(input: Readonly<{
    workspaceId: string;
    connectionId: string;
  }>): Promise<EncryptedYoutubeRefreshTokenV1 | null> {
    const result = await this.pool.query<RefreshTokenRow>(
      `
        SELECT
          refresh_token_ciphertext,
          refresh_token_key_version,
          refresh_token_iv,
          refresh_token_auth_tag
        FROM platform_connections
        WHERE id = $1
          AND workspace_id = $2
          AND google_data_erased_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=platform_connections.id)
      `,
      [input.connectionId, input.workspaceId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("YouTube PlatformConnection identity is ambiguous.");
    }
    const row = result.rows[0];
    if (
      row.refresh_token_ciphertext === null ||
      row.refresh_token_key_version === null ||
      row.refresh_token_iv === null ||
      row.refresh_token_auth_tag === null
    ) {
      return null;
    }
    return Object.freeze({
      schemaVersion: YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,
      keyVersion: row.refresh_token_key_version,
      iv: row.refresh_token_iv.toString("base64url"),
      ciphertext: row.refresh_token_ciphertext.toString("base64url"),
      authTag: row.refresh_token_auth_tag.toString("base64url"),
    });
  }

  public async store(input: StoreYoutubeRefreshTokenInput): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const state = await this.lockConnection(client, input);
      const action =
        state.refresh_token_key_version === null
          ? "YOUTUBE_REFRESH_TOKEN_STORED"
          : state.refresh_token_key_version === input.encrypted.keyVersion
            ? "YOUTUBE_REFRESH_TOKEN_REPLACED"
            : "YOUTUBE_REFRESH_TOKEN_REENCRYPTED";

      const updated = await client.query(
        `
          UPDATE platform_connections
          SET
            refresh_token_ciphertext = $3,
            refresh_token_key_version = $4,
            refresh_token_iv = $5,
            refresh_token_auth_tag = $6,
            updated_at = now()
          WHERE id = $1
            AND workspace_id = $2
          AND google_data_erased_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=platform_connections.id)
        `,
        [
          input.connectionId,
          input.workspaceId,
          Buffer.from(input.encrypted.ciphertext, "base64url"),
          input.encrypted.keyVersion,
          Buffer.from(input.encrypted.iv, "base64url"),
          Buffer.from(input.encrypted.authTag, "base64url"),
        ],
      );
      if (updated.rowCount !== 1) {
        throw new Error("YouTube refresh-token storage did not update exactly one connection.");
      }

      await client.query(
        `
          INSERT INTO audit_logs (
            id, workspace_id, actor_type, actor_id, action,
            resource_type, resource_id, correlation_id,
            before_summary, after_summary
          ) VALUES (
            $1, $2, 'USER', $3, $4,
            'PLATFORM_CONNECTION', $5, $6,
            $7::jsonb, $8::jsonb
          )
        `,
        [
          randomUUID(),
          input.workspaceId,
          input.actorId,
          action,
          input.connectionId,
          input.correlationId,
          JSON.stringify({
            refreshTokenPresent: state.refresh_token_key_version !== null,
            keyVersion: state.refresh_token_key_version,
          }),
          JSON.stringify({
            refreshTokenPresent: true,
            keyVersion: input.encrypted.keyVersion,
          }),
        ],
      );

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async lockConnection(
    client: PoolClient,
    input: StoreYoutubeRefreshTokenInput,
  ): Promise<ConnectionStateRow> {
    const result = await client.query<ConnectionStateRow>(
      `
        SELECT channel_profile_id, refresh_token_key_version
        FROM platform_connections
        WHERE id = $1
          AND workspace_id = $2
          AND google_data_erased_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests r WHERE r.platform_connection_id=platform_connections.id)
        FOR UPDATE
      `,
      [input.connectionId, input.workspaceId],
    );
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("YouTube PlatformConnection was not found.");
    }
    return result.rows[0];
  }
}
