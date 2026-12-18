import { randomUUID } from "node:crypto";

import type {
  EncryptedYoutubeAccessTokenV1,
  EncryptedYoutubeRefreshTokenV1,
} from "@mediapilot/application";
import {
  isYoutubeGrant, YOUTUBE_ANALYTICS_SCOPE,
  type YoutubeCredentialRenewalInput,type YoutubeCredentialRenewalRepository,type YoutubeCredentialRenewalResult,
  YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
  YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,
} from "@mediapilot/application";
import type { Pool } from "pg";
import { isYoutubeChannelProvisioningBinding, sameYoutubeScopes, YOUTUBE_DATA_SCOPES, type YoutubeChannelProvisioningBinding } from "@mediapilot/application";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const CHANNEL_ID_PATTERN = /^UC[A-Za-z0-9_-]{22}$/u;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;
const YOUTUBE_READONLY_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const YOUTUBE_METADATA_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

export interface CreateVerifiedYoutubeConnectionInput {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly actorId: string;
  readonly externalChannelId: string;
  readonly encryptedAccessToken: EncryptedYoutubeAccessTokenV1;
  readonly encryptedRefreshToken?: EncryptedYoutubeRefreshTokenV1;
  readonly scopes: readonly string[];
  readonly authorizationStartedAt?: Date;
  readonly cockpit?: YoutubeChannelProvisioningBinding;
  readonly tokenExpiresAt: Date;
  readonly verifiedAt: Date;
}

export interface CreatedYoutubeConnection {
  readonly connectionId: string;
  readonly capabilityId: string;
}

interface DatabaseEnvelope {
  readonly ciphertext: Buffer;
  readonly keyVersion: string;
  readonly iv: Buffer;
  readonly authTag: Buffer;
}

function invalidInput(): Error {
  return new Error("Verified YouTube connection input is invalid.");
}

function decodeCanonical(value: string, expectedBytes?: number): Buffer {
  if (!BASE64URL_PATTERN.test(value)) throw invalidInput();
  const decoded = Buffer.from(value, "base64url");
  if (
    decoded.length === 0 ||
    decoded.toString("base64url") !== value ||
    (expectedBytes !== undefined && decoded.length !== expectedBytes)
  ) {
    throw invalidInput();
  }
  return decoded;
}

function decodeEnvelope(
  envelope: EncryptedYoutubeAccessTokenV1 | EncryptedYoutubeRefreshTokenV1,
  expectedSchema: typeof YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1 | typeof YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,
): DatabaseEnvelope {
  if (
    envelope.schemaVersion !== expectedSchema ||
    !KEY_VERSION_PATTERN.test(envelope.keyVersion)
  ) throw invalidInput();
  return {
    ciphertext: decodeCanonical(envelope.ciphertext),
    keyVersion: envelope.keyVersion,
    iv: decodeCanonical(envelope.iv, 12),
    authTag: decodeCanonical(envelope.authTag, 16),
  };
}

function validateInput(input: CreateVerifiedYoutubeConnectionInput): void {
  if (
    !UUID_PATTERN.test(input.workspaceId) ||
    !UUID_PATTERN.test(input.channelProfileId) ||
    !UUID_PATTERN.test(input.actorId) ||
    !CHANNEL_ID_PATTERN.test(input.externalChannelId) ||
    (input.cockpit !== undefined && (!isYoutubeChannelProvisioningBinding(input.cockpit) || !sameYoutubeScopes(input.scopes, YOUTUBE_DATA_SCOPES))) ||
    !isYoutubeGrant(input.scopes) ||
    !input.scopes.includes(YOUTUBE_READONLY_SCOPE) ||
    !input.scopes.includes(YOUTUBE_UPLOAD_SCOPE) ||
    !input.scopes.includes(YOUTUBE_METADATA_SCOPE) ||
    (input.authorizationStartedAt !== undefined && (!Number.isFinite(input.authorizationStartedAt.getTime())
      || input.authorizationStartedAt > input.verifiedAt)) ||
    !Number.isFinite(input.verifiedAt.getTime()) ||
    !Number.isFinite(input.tokenExpiresAt.getTime()) ||
    input.tokenExpiresAt.getTime() <= input.verifiedAt.getTime()
  ) {
    throw invalidInput();
  }
}

export class PostgresYoutubeConnectionRepository {
  public constructor(private readonly pool: Pool) {}

  public async createVerified(
    input: CreateVerifiedYoutubeConnectionInput,
  ): Promise<CreatedYoutubeConnection> {
    validateInput(input);
    const access = decodeEnvelope(
      input.encryptedAccessToken,
      YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1,
    );
    const refresh = input.encryptedRefreshToken === undefined
      ? undefined
      : decodeEnvelope(
          input.encryptedRefreshToken,
          YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,
        );
    let connectionId: string = randomUUID();
    let capabilityId: string = randomUUID();
    const correlationId = randomUUID();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [input.workspaceId+":"+input.channelProfileId+":youtube-oauth"]);
      if (input.cockpit !== undefined) {
        const bound = await client.query<{ status: string }>(
          "SELECT profile.status FROM channel_profiles profile " +
          "JOIN workspaces workspace ON workspace.id = profile.workspace_id AND workspace.status = 'ACTIVE' " +
          "JOIN workspace_memberships membership ON membership.workspace_id = workspace.id " +
          "AND membership.user_id = $3 AND membership.role = 'OWNER' " +
          "JOIN users actor ON actor.id = membership.user_id AND actor.status = 'ACTIVE' " +
          "WHERE profile.workspace_id = $1 AND profile.id = $2 AND profile.version = $4 " +
          "AND profile.status IN ('DRAFT','ONBOARDING','ACTIVE','PAUSED') " +
          "AND profile.provisioning_settings->>'proposedHandle' = $5 " +
          "AND profile.provisioning_settings->>'expectedYoutubeChannelId' IS NOT DISTINCT FROM $6::text " +
          "FOR UPDATE OF profile FOR SHARE OF membership, actor, workspace",
          [input.workspaceId, input.channelProfileId, input.actorId, input.cockpit.profileVersion,
            input.cockpit.proposedHandle, input.cockpit.expectedYoutubeChannelId],
        );
        if (bound.rowCount !== 1 || (input.cockpit.expectedYoutubeChannelId !== null
          && input.cockpit.expectedYoutubeChannelId !== input.externalChannelId)) throw invalidInput();
      } else {
        const provisioned = await client.query(
          "SELECT 1 FROM channel_profiles profile WHERE workspace_id = $1 AND id = $2 " +
          "AND jsonb_typeof(to_jsonb(profile)->'provisioning_settings') = 'object'",
          [input.workspaceId, input.channelProfileId],
        );
        if (provisioned.rowCount !== 0) throw invalidInput();
      }

      const existing = await client.query<{
        id: string; capability_id: string | null; channel_profile_id: string;
        external_channel_id: string; scopes: unknown; status: string;
        last_verified_at: Date | null; access_token_key_version: string | null; refresh_token_key_version: string | null;
        access_token_ciphertext:Buffer; access_token_iv:Buffer; access_token_auth_tag:Buffer;
        refresh_token_ciphertext:Buffer|null;refresh_token_iv:Buffer|null;refresh_token_auth_tag:Buffer|null;
      }>(`SELECT connection.id,capability.id AS capability_id,connection.channel_profile_id,
          connection.external_channel_id,connection.scopes,connection.status,
          connection.last_verified_at,connection.access_token_key_version,connection.refresh_token_key_version,
          connection.access_token_ciphertext,connection.access_token_iv,connection.access_token_auth_tag,
          connection.refresh_token_ciphertext,connection.refresh_token_iv,connection.refresh_token_auth_tag
        FROM platform_connections connection
        LEFT JOIN channel_capabilities capability ON capability.platform_connection_id=connection.id
        WHERE connection.workspace_id=$1 AND connection.platform='YOUTUBE'
          AND (connection.external_channel_id=$2 OR connection.channel_profile_id=$3)
        FOR UPDATE OF connection`, [input.workspaceId, input.externalChannelId, input.channelProfileId]);
      const previous = existing.rows[0];
      if (existing.rowCount !== 0) {
        if (existing.rowCount !== 1 || previous === undefined || previous.channel_profile_id !== input.channelProfileId
          || previous.external_channel_id !== input.externalChannelId
          || !["ACTIVE","EXPIRED","REVOKED","ERROR"].includes(previous.status)
          || previous.last_verified_at === null || previous.access_token_key_version === null
          || previous.capability_id === null || !isYoutubeGrant(previous.scopes)
          || !previous.scopes.includes(YOUTUBE_READONLY_SCOPE) || !previous.scopes.includes(YOUTUBE_UPLOAD_SCOPE)
          || !previous.scopes.every(scope=>input.scopes.includes(scope))
          || previous.last_verified_at > input.verifiedAt
          || (input.authorizationStartedAt !== undefined && previous.last_verified_at > input.authorizationStartedAt)
          || (["REVOKED","ERROR"].includes(previous.status) && refresh===undefined)
          || (input.scopes.includes(YOUTUBE_ANALYTICS_SCOPE) && !previous.scopes.includes(YOUTUBE_ANALYTICS_SCOPE) && refresh===undefined))
          throw invalidInput();
        connectionId = previous.id;
        capabilityId = previous.capability_id;
        if (previous.last_verified_at.getTime()===input.verifiedAt.getTime() && previous.scopes.length>=3) {
          if(previous.access_token_ciphertext?.equals(access.ciphertext) && previous.access_token_iv?.equals(access.iv)
            && previous.access_token_auth_tag?.equals(access.authTag) && previous.access_token_key_version===access.keyVersion
            && previous.status==="ACTIVE" && previous.scopes.length===input.scopes.length
            && (refresh===undefined || (previous.refresh_token_ciphertext?.equals(refresh.ciphertext)
              && previous.refresh_token_iv?.equals(refresh.iv) && previous.refresh_token_auth_tag?.equals(refresh.authTag)
              && previous.refresh_token_key_version===refresh.keyVersion))) {
            await client.query("COMMIT");
            return Object.freeze({connectionId,capabilityId});
          }
          throw invalidInput();
        }
        // Keep the same connection and capability identities. A revoked/invalid grant
        // cannot borrow its old refresh token; Analytics upgrades require a new one.
        await client.query(`UPDATE platform_connections SET
            access_token_ciphertext=$2,access_token_key_version=$3,access_token_iv=$4,access_token_auth_tag=$5,
            refresh_token_ciphertext=CASE WHEN $6::bytea IS NULL THEN refresh_token_ciphertext ELSE $6 END,
            refresh_token_key_version=CASE WHEN $6::bytea IS NULL THEN refresh_token_key_version ELSE $7 END,
            refresh_token_iv=CASE WHEN $6::bytea IS NULL THEN refresh_token_iv ELSE $8 END,
            refresh_token_auth_tag=CASE WHEN $6::bytea IS NULL THEN refresh_token_auth_tag ELSE $9 END,
            scopes=$10::jsonb,token_expires_at=$11,last_verified_at=$12,status='ACTIVE',updated_at=GREATEST(updated_at,$12)
          WHERE id=$1`, [connectionId, access.ciphertext, access.keyVersion, access.iv, access.authTag,
            refresh?.ciphertext ?? null, refresh?.keyVersion ?? null, refresh?.iv ?? null, refresh?.authTag ?? null,
            JSON.stringify(input.scopes), input.tokenExpiresAt, input.verifiedAt]);
      } else {
      await client.query(
        `
          INSERT INTO platform_connections (
            id, workspace_id, channel_profile_id, platform,
            external_channel_id, external_account_hint,
            access_token_ciphertext, access_token_key_version,
            access_token_iv, access_token_auth_tag,
            refresh_token_ciphertext, refresh_token_key_version,
            refresh_token_iv, refresh_token_auth_tag,
            scopes, token_expires_at, status, last_verified_at,
            created_at, updated_at
          ) VALUES (
            $1, $2, $3, 'YOUTUBE',
            $4, NULL,
            $5, $6, $7, $8,
            $9, $10, $11, $12,
            $13::jsonb, $14, 'ACTIVE', $15,
            $15, $15
          )
        `,
        [
          connectionId,
          input.workspaceId,
          input.channelProfileId,
          input.externalChannelId,
          access.ciphertext,
          access.keyVersion,
          access.iv,
          access.authTag,
          refresh?.ciphertext ?? null,
          refresh?.keyVersion ?? null,
          refresh?.iv ?? null,
          refresh?.authTag ?? null,
          JSON.stringify(input.scopes),
          input.tokenExpiresAt,
          input.verifiedAt,
        ],
      );
      await client.query(
        `
          INSERT INTO channel_capabilities (
            id, platform_connection_id, can_upload,
            can_set_thumbnail, can_schedule_public,
            daily_quota_snapshot, verified_at, raw_metadata
          ) VALUES ($1, $2, false, false, false, NULL, $3, NULL)
        `,
        [capabilityId, connectionId, input.verifiedAt],
      );
      }
      await client.query(
        `
          INSERT INTO audit_logs (
            id, workspace_id, actor_type, actor_id, action,
            resource_type, resource_id, correlation_id,
            before_summary, after_summary
          ) VALUES (
            $1, $2, 'USER', $3, $6,
            'PLATFORM_CONNECTION', $4, $5,
            $7::jsonb, $8::jsonb
          )
        `,
        [
          randomUUID(),
          input.workspaceId,
          input.actorId,
          connectionId,
          correlationId,
          previous === undefined ? "YOUTUBE_CHANNEL_CONNECTION_VERIFIED"
            : Array.isArray(previous.scopes) && previous.scopes.length===2 ? "YOUTUBE_CHANNEL_METADATA_SCOPE_UPGRADED" : "YOUTUBE_CHANNEL_CONNECTION_REAUTHENTICATED",
          previous === undefined ? null : JSON.stringify({ scopes: previous.scopes }),
          JSON.stringify({
            accessTokenKeyVersion: access.keyVersion,
            externalChannelId: input.externalChannelId,
            refreshTokenKeyVersion: refresh?.keyVersion ?? previous?.refresh_token_key_version ?? null,
            refreshTokenPresent: refresh !== undefined || previous?.refresh_token_key_version != null,
            scopes: input.scopes,
            status: "ACTIVE",
            tokenExpiresAt: input.tokenExpiresAt.toISOString(),
          }),
        ],
      );
      if (input.cockpit !== undefined) {
        await client.query(
          "UPDATE channel_profiles SET provisioning_settings = jsonb_set(provisioning_settings, " +
          "'{expectedYoutubeChannelId}', to_jsonb($3::text)), " +
          "status = CASE WHEN status = 'DRAFT' THEN 'ONBOARDING' ELSE status END, " +
          "version = version + 1, updated_at = GREATEST(updated_at, $4) " +
          "WHERE workspace_id = $1 AND id = $2 AND (status = 'DRAFT' OR provisioning_settings->>'expectedYoutubeChannelId' IS NULL)",
          [input.workspaceId, input.channelProfileId, input.externalChannelId, input.verifiedAt],
        );
      }
      await client.query("COMMIT");
      return Object.freeze({ connectionId, capabilityId });
    } catch (error: unknown) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /** Explicit credential operation only. Business readers never invoke refresh.
   * A row lock serializes refresh with reauthorization; temporary failures stay blocked until an explicit OWNER attempt succeeds.
   * Provider calls are bounded by the Core adapter and transaction lifetime is bounded here.
   */
  public async renewVerified(
    input:YoutubeCredentialRenewalInput,
    renew:Parameters<YoutubeCredentialRenewalRepository["renewVerified"]>[1],
  ):Promise<YoutubeCredentialRenewalResult> {
    if([input.workspaceId,input.channelProfileId,input.platformConnectionId,input.actorId,input.correlationId].some(v=>!UUID_PATTERN.test(v))
      || !Number.isFinite(input.occurredAt.getTime()))throw invalidInput();
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '30s'");
      const found=await client.query<{
        status:"ACTIVE"|"EXPIRED"|"REVOKED"|"ERROR"; external_channel_id:string; scopes:unknown;
        last_verified_at:Date|null; token_expires_at:Date|null;
        refresh_token_ciphertext:Buffer|null;refresh_token_key_version:string|null;
        refresh_token_iv:Buffer|null;refresh_token_auth_tag:Buffer|null;
      }>(`SELECT status,external_channel_id,scopes,last_verified_at,token_expires_at,
          refresh_token_ciphertext,refresh_token_key_version,refresh_token_iv,refresh_token_auth_tag
        FROM platform_connections WHERE id=$1 AND workspace_id=$2 AND channel_profile_id=$3 AND platform='YOUTUBE'
        FOR UPDATE`,[input.platformConnectionId,input.workspaceId,input.channelProfileId]);
      if(found.rowCount!==1||!found.rows[0])throw invalidInput();
      const row=found.rows[0];
      const result=(status:typeof row.status,refreshed=false):YoutubeCredentialRenewalResult=>({
        status,oauthState:status==="ACTIVE"?"READY":"NEEDS_REAUTH",refreshed});
      if(row.status==="REVOKED"||row.status==="ERROR"){
        await client.query("COMMIT");return result(row.status);
      }
      if(row.status==="ACTIVE"&&row.token_expires_at!==null&&row.token_expires_at>input.occurredAt
        && isYoutubeGrant(row.scopes) && row.last_verified_at!==null && Number.isFinite(row.last_verified_at.getTime())){
        await client.query("COMMIT");return result("ACTIVE");
      }
      let status:"ACTIVE"|"EXPIRED"|"REVOKED"|"ERROR"="EXPIRED";
      let deferred:"TEMPORARY"|"UNKNOWN"|undefined;
      let refreshTokenReplaced=false;
      if(!isYoutubeGrant(row.scopes)||row.last_verified_at===null||!Number.isFinite(row.last_verified_at.getTime()))status="ERROR";
      else if(row.refresh_token_ciphertext!==null&&row.refresh_token_key_version!==null
        &&row.refresh_token_iv!==null&&row.refresh_token_auth_tag!==null){
        const mutation=await renew({externalChannelId:row.external_channel_id,scopes:row.scopes,
          encryptedRefreshToken:{schemaVersion:YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1,keyVersion:row.refresh_token_key_version,
            ciphertext:row.refresh_token_ciphertext.toString("base64url"),iv:row.refresh_token_iv.toString("base64url"),
            authTag:row.refresh_token_auth_tag.toString("base64url")}});
        if(mutation.kind==="REAUTH_REQUIRED")status=mutation.status;
        else if(mutation.kind==="DEFERRED") {
          deferred=mutation.outcome;
          if(mutation.encryptedRefreshToken!==undefined){
            const refresh=decodeEnvelope(mutation.encryptedRefreshToken,YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1);
            await client.query(`UPDATE platform_connections SET refresh_token_ciphertext=$2,
              refresh_token_key_version=$3,refresh_token_iv=$4,refresh_token_auth_tag=$5 WHERE id=$1`,
              [input.platformConnectionId,refresh.ciphertext,refresh.keyVersion,refresh.iv,refresh.authTag]);
            refreshTokenReplaced=true;
          }
        } else {
          if(!Number.isFinite(mutation.verifiedAt.getTime())||mutation.verifiedAt<input.occurredAt
            ||!Number.isFinite(mutation.tokenExpiresAt.getTime())||mutation.tokenExpiresAt<=mutation.verifiedAt)throw invalidInput();
          const access=decodeEnvelope(mutation.encryptedAccessToken,YOUTUBE_ACCESS_TOKEN_ENVELOPE_V1);
          const refresh=mutation.encryptedRefreshToken===undefined?undefined:decodeEnvelope(mutation.encryptedRefreshToken,YOUTUBE_REFRESH_TOKEN_ENVELOPE_V1);
          await client.query(`UPDATE platform_connections SET status='ACTIVE',
            access_token_ciphertext=$2,access_token_key_version=$3,access_token_iv=$4,access_token_auth_tag=$5,
            refresh_token_ciphertext=COALESCE($6::bytea,refresh_token_ciphertext),
            refresh_token_key_version=CASE WHEN $6::bytea IS NULL THEN refresh_token_key_version ELSE $7 END,
            refresh_token_iv=CASE WHEN $6::bytea IS NULL THEN refresh_token_iv ELSE $8 END,
            refresh_token_auth_tag=CASE WHEN $6::bytea IS NULL THEN refresh_token_auth_tag ELSE $9 END,
            token_expires_at=$10,last_verified_at=$11,updated_at=GREATEST(updated_at,$11) WHERE id=$1`,
            [input.platformConnectionId,access.ciphertext,access.keyVersion,access.iv,access.authTag,
              refresh?.ciphertext??null,refresh?.keyVersion??null,refresh?.iv??null,refresh?.authTag??null,
              mutation.tokenExpiresAt,mutation.verifiedAt]);
          status="ACTIVE";
        }
      }
      if(status!=="ACTIVE")await client.query("UPDATE platform_connections SET status=$2,updated_at=GREATEST(updated_at,$3) WHERE id=$1",
        [input.platformConnectionId,status,input.occurredAt]);
      const oauthState:YoutubeCredentialRenewalResult["oauthState"]=deferred===undefined?result(status).oauthState
        :deferred==="TEMPORARY"?"RETRY_LATER":"REFRESH_UNCERTAIN";
      await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,
        correlation_id,before_summary,after_summary) VALUES($1,$2,'USER',$3,$4,'PLATFORM_CONNECTION',$5,$6,$7::jsonb,$8::jsonb)`,
        [randomUUID(),input.workspaceId,input.actorId,deferred!==undefined?"YOUTUBE_ACCESS_TOKEN_RENEWAL_DEFERRED":status==="ACTIVE"?"YOUTUBE_ACCESS_TOKEN_RENEWED":"YOUTUBE_CONNECTION_REAUTH_REQUIRED",
          input.platformConnectionId,input.correlationId,JSON.stringify({status:row.status}),
          JSON.stringify({status,oauthState,...(deferred===undefined?{}:{outcome:deferred,refreshTokenReplaced})})]);
      await client.query("COMMIT");return {status,oauthState,refreshed:status==="ACTIVE"};
    } catch {
      await client.query("ROLLBACK");
      throw invalidInput();
    } finally {client.release();}
  }

}
