import { randomUUID } from "node:crypto";

import {
  YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1,
  type EncryptedYoutubeResumableSessionUriV1,
  type ReserveYoutubeResumableUploadSessionInput,
  type YoutubeResumableUploadSession,
  type YoutubeResumableUploadSessionRepository,
  type YoutubeResumableUploadSessionStatus,
} from "@mediapilot/application";
import type { Pool, QueryResultRow } from "pg";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/u;

interface SessionRow extends QueryResultRow {
  id: string;
  step_run_id: string;
  workspace_id: string;
  production_run_id: string;
  artifact_id: string;
  platform_connection_id: string;
  object_key: string;
  artifact_sha256: string;
  total_bytes: string | number;
  upload_metadata_hash: string | null;
  session_uri_ciphertext: Buffer | null;
  session_uri_key_version: string | null;
  session_uri_iv: Buffer | null;
  session_uri_auth_tag: Buffer | null;
  next_byte_offset: string | number;
  status: YoutubeResumableUploadSessionStatus;
  external_video_id: string | null;
  created_at: Date;
  updated_at: Date;
  terminal_at: Date | null;
  version: string | number;
}

const selection = `
  id, step_run_id, workspace_id, production_run_id, artifact_id,
  platform_connection_id, object_key, artifact_sha256, total_bytes, upload_metadata_hash,
  session_uri_ciphertext, session_uri_key_version, session_uri_iv,
  session_uri_auth_tag, next_byte_offset, status, external_video_id,
  created_at, updated_at, terminal_at, version
`;

function invalid(message = "YouTube resumable upload session input is invalid."): Error {
  return new Error(message);
}

function assertDate(value: Date): void {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw invalid();
}

function assertVersion(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) throw invalid();
}

function assertReserve(input: ReserveYoutubeResumableUploadSessionInput): void {
  if (
    !UUID_PATTERN.test(input.stepRunId) ||
    !UUID_PATTERN.test(input.workspaceId) ||
    !UUID_PATTERN.test(input.productionRunId) ||
    !UUID_PATTERN.test(input.artifactId) ||
    !UUID_PATTERN.test(input.platformConnectionId) ||
    input.objectKey.trim() === "" ||
    input.objectKey.trim() !== input.objectKey ||
    !SHA256_PATTERN.test(input.artifactSha256) ||
    !Number.isSafeInteger(input.totalBytes) ||
    input.totalBytes < 1 ||
    (input.uploadMetadataHash != null && !SHA256_PATTERN.test(input.uploadMetadataHash))
  ) throw invalid();
  assertDate(input.occurredAt);
}

function decodeEnvelope(envelope: EncryptedYoutubeResumableSessionUriV1): readonly [Buffer, string, Buffer, Buffer] {
  if (
    envelope.schemaVersion !== YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1 ||
    !KEY_VERSION_PATTERN.test(envelope.keyVersion)
  ) throw invalid();
  const ciphertext = Buffer.from(envelope.ciphertext, "base64url");
  const iv = Buffer.from(envelope.iv, "base64url");
  const authTag = Buffer.from(envelope.authTag, "base64url");
  if (
    ciphertext.length < 1 ||
    ciphertext.toString("base64url") !== envelope.ciphertext ||
    iv.length !== 12 ||
    iv.toString("base64url") !== envelope.iv ||
    authTag.length !== 16 ||
    authTag.toString("base64url") !== envelope.authTag
  ) throw invalid();
  return [ciphertext, envelope.keyVersion, iv, authTag];
}

function safeInteger(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw invalid("Persisted YouTube resumable upload session is invalid.");
  return parsed;
}

function map(row: SessionRow): YoutubeResumableUploadSession {
  const envelopeValues = [
    row.session_uri_ciphertext,
    row.session_uri_key_version,
    row.session_uri_iv,
    row.session_uri_auth_tag,
  ];
  const allNull = envelopeValues.every((value) => value === null);
  const allPresent = envelopeValues.every((value) => value !== null);
  if (!allNull && !allPresent) throw invalid("Persisted YouTube resumable upload session is invalid.");
  const encryptedSessionUri = allPresent
    ? Object.freeze({
        schemaVersion: YOUTUBE_RESUMABLE_SESSION_URI_ENVELOPE_V1,
        keyVersion: row.session_uri_key_version!,
        ciphertext: row.session_uri_ciphertext!.toString("base64url"),
        iv: row.session_uri_iv!.toString("base64url"),
        authTag: row.session_uri_auth_tag!.toString("base64url"),
      })
    : null;
  return Object.freeze({
    id: row.id,
    stepRunId: row.step_run_id,
    workspaceId: row.workspace_id,
    productionRunId: row.production_run_id,
    artifactId: row.artifact_id,
    platformConnectionId: row.platform_connection_id,
    objectKey: row.object_key,
    artifactSha256: row.artifact_sha256,
    totalBytes: safeInteger(row.total_bytes),
    uploadMetadataHash: row.upload_metadata_hash,
    encryptedSessionUri,
    nextByteOffset: safeInteger(row.next_byte_offset),
    status: row.status,
    externalVideoId: row.external_video_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    terminalAt: row.terminal_at,
    version: safeInteger(row.version),
  });
}

function sameReservation(
  session: YoutubeResumableUploadSession,
  input: ReserveYoutubeResumableUploadSessionInput,
): boolean {
  return session.stepRunId === input.stepRunId &&
    session.workspaceId === input.workspaceId &&
    session.productionRunId === input.productionRunId &&
    session.artifactId === input.artifactId &&
    session.platformConnectionId === input.platformConnectionId &&
    session.objectKey === input.objectKey &&
    session.artifactSha256 === input.artifactSha256 &&
    session.totalBytes === input.totalBytes &&
    (session.uploadMetadataHash ?? null) === (input.uploadMetadataHash ?? null);
}

export class PostgresYoutubeResumableUploadSessionRepository
implements YoutubeResumableUploadSessionRepository {
  public constructor(private readonly pool: Pool) {}

  public async reserve(input: ReserveYoutubeResumableUploadSessionInput): Promise<Readonly<{
    outcome: "CREATED" | "EXISTING";
    session: YoutubeResumableUploadSession;
  }>> {
    assertReserve(input);
    const id = randomUUID();
    const inserted = await this.pool.query<{ id: string }>(
      `INSERT INTO youtube_resumable_upload_sessions (
         id, step_run_id, workspace_id, production_run_id, artifact_id,
         platform_connection_id, object_key, artifact_sha256, total_bytes, upload_metadata_hash,
         status, created_at, updated_at, version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $11, 'RESERVED', $10, $10, 1)
       ON CONFLICT (step_run_id) DO NOTHING
       RETURNING id`,
      [id, input.stepRunId, input.workspaceId, input.productionRunId, input.artifactId, input.platformConnectionId, input.objectKey, input.artifactSha256, input.totalBytes, input.occurredAt, input.uploadMetadataHash ?? null],
    );
    const session = await this.findByStepRun({
      workspaceId: input.workspaceId,
      stepRunId: input.stepRunId,
    });
    if (session === null || !sameReservation(session, input)) {
      throw invalid("YouTube resumable upload reservation conflicts with durable transport identity.");
    }
    return Object.freeze({
      outcome: inserted.rowCount === 1 ? "CREATED" as const : "EXISTING" as const,
      session,
    });
  }

  public async findByStepRun(input: Readonly<{ workspaceId: string; stepRunId: string }>): Promise<YoutubeResumableUploadSession | null> {
    if (!UUID_PATTERN.test(input.workspaceId) || !UUID_PATTERN.test(input.stepRunId)) throw invalid();
    const result = await this.pool.query<SessionRow>(
      `SELECT ${selection} FROM youtube_resumable_upload_sessions
       WHERE workspace_id = $1 AND step_run_id = $2`,
      [input.workspaceId, input.stepRunId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) throw invalid("YouTube resumable upload session identity is ambiguous.");
    return map(result.rows[0]);
  }

  public async activate(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    encryptedSessionUri: EncryptedYoutubeResumableSessionUriV1;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession> {
    this.assertMutation(input);
    const [ciphertext, keyVersion, iv, authTag] = decodeEnvelope(input.encryptedSessionUri);
    return this.update(
      `UPDATE youtube_resumable_upload_sessions SET
         session_uri_ciphertext = $3, session_uri_key_version = $4,
         session_uri_iv = $5, session_uri_auth_tag = $6,
         status = 'ACTIVE', updated_at = $7, version = version + 1
       WHERE id = $1 AND version = $2 AND status = 'RESERVED'
       RETURNING ${selection}`,
      [input.sessionId, input.expectedVersion, ciphertext, keyVersion, iv, authTag, input.occurredAt],
    );
  }

  public async confirmOffset(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    nextByteOffset: number;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession> {
    this.assertMutation(input);
    if (!Number.isSafeInteger(input.nextByteOffset) || input.nextByteOffset < 0) throw invalid();
    return this.update(
      `UPDATE youtube_resumable_upload_sessions SET
         next_byte_offset = $3, status = 'ACTIVE', updated_at = $4, version = version + 1
       WHERE id = $1 AND version = $2 AND status IN ('ACTIVE', 'RESULT_UNKNOWN')
         AND next_byte_offset <= $3 AND $3 <= total_bytes
       RETURNING ${selection}`,
      [input.sessionId, input.expectedVersion, input.nextByteOffset, input.occurredAt],
    );
  }

  public async markResultUnknown(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    occurredAt: Date;
    g03BlockedBeforeDispatch?: true;
  }>): Promise<YoutubeResumableUploadSession> {
    this.assertMutation(input);
    return this.update(
      `WITH changed AS (
         UPDATE youtube_resumable_upload_sessions SET
           status='RESULT_UNKNOWN', updated_at=$3, version=version+1
         WHERE id=$1 AND version=$2 AND status IN ('RESERVED','ACTIVE')
         RETURNING *
       ), proof AS (
         INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary,created_at)
         SELECT gen_random_uuid(),s.workspace_id,'SYSTEM','youtube-upload',
           'YOUTUBE_UPLOAD_INIT_NOT_DISPATCHED','YoutubeResumableUploadSession',s.id::text,
           jsonb_build_object('basis','G03_BEFORE_FETCH','sessionVersion',s.version,
             'stepRunId',s.step_run_id,'admissionHash',st.input_ref#>>'{s11PrivateUploadAuthorization,authorizationHash}'),$3
         FROM changed s JOIN step_runs st ON st.id=s.step_run_id
         WHERE $4::boolean AND s.version=2 AND s.session_uri_ciphertext IS NULL AND s.next_byte_offset=0
           AND st.input_ref#>>'{s11PrivateUploadAuthorization,schemaVersion}'='s11-upload-authorization.v2'
       )
       SELECT ${selection} FROM changed`,
      [input.sessionId, input.expectedVersion, input.occurredAt, input.g03BlockedBeforeDispatch === true],
    );
  }

  /** Consume one positive witness at the original transition, before a network call can occur. */
  public async claimUndispatchedInitialization(input: Readonly<{
    sessionId: string; expectedVersion: number; occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession | null> {
    this.assertMutation(input);
    if (input.expectedVersion !== 2) return null;
    const result = await this.pool.query<SessionRow>(
      `WITH eligible AS MATERIALIZED (
         SELECT s.id,proof.id AS witness_id,admission.after_summary->>'authorizationHash' AS admission_hash
         FROM youtube_resumable_upload_sessions s
         JOIN publication_attempts a ON a.step_run_id=s.step_run_id AND a.resumable_session_ref=s.id
           AND a.status='UNKNOWN' AND a.transport_scope_verified AND a.bytes_uploaded=0 AND a.external_video_id IS NULL
         JOIN publications p ON p.id=a.publication_id AND p.workspace_id=s.workspace_id
           AND p.production_run_id=s.production_run_id AND p.platform_connection_id=s.platform_connection_id
           AND p.artifact_id=s.artifact_id AND p.privacy_status='PRIVATE' AND p.upload_contract_version=2
           AND p.status='READY' AND p.external_video_id IS NULL
         JOIN platform_connections c ON c.id=p.platform_connection_id AND c.status='ACTIVE'
           AND c.google_data_erased_at IS NULL AND c.token_expires_at>clock_timestamp()
         JOIN step_runs st ON st.id=s.step_run_id AND st.step_key='platform.upload'
         JOIN audit_logs admission ON admission.workspace_id=s.workspace_id AND admission.resource_id=st.id::text
           AND admission.action='YOUTUBE_UPLOAD_V2_AUTHORIZED' AND admission.resource_type='STEP_RUN'
           AND admission.after_summary=st.input_ref->'s11PrivateUploadAuthorization'
         JOIN audit_logs proof ON proof.workspace_id=s.workspace_id AND proof.resource_id=s.id::text
           AND proof.action='YOUTUBE_UPLOAD_INIT_NOT_DISPATCHED' AND proof.resource_type='YoutubeResumableUploadSession'
           AND proof.after_summary->>'stepRunId'=s.step_run_id::text
           AND proof.after_summary->>'admissionHash'=admission.after_summary->>'authorizationHash'
           AND proof.after_summary->>'sessionVersion'=s.version::text
           AND ((proof.actor_type='SYSTEM' AND proof.actor_id='youtube-upload' AND proof.after_summary->>'basis'='G03_BEFORE_FETCH')
             OR (proof.actor_type='SYSTEM' AND proof.actor_id='youtube-g03-reconciliation'
               AND proof.after_summary->>'basis'='G03_CHECKED_ARCHIVES'
               AND proof.after_summary->>'evidenceSha256' ~ '^[0-9a-f]{64}$'
               AND proof.after_summary#>>'{evidence,version}'='s11-g03-pre-dispatch-evidence.v1'
               AND jsonb_array_length(proof.after_summary->'expiryReceipts')=2
               AND 2=(SELECT count(DISTINCT expiry.id) FROM audit_logs expiry JOIN audit_logs old
                 ON old.id::text=expiry.resource_id AND old.workspace_id=expiry.workspace_id
                 WHERE expiry.workspace_id=s.workspace_id AND expiry.action='YOUTUBE_OAUTH_AUDIT_TRACE_EXPIRED'
                   AND expiry.resource_type='AUDIT_LOG' AND expiry.actor_type='USER'
                   AND (proof.after_summary->'expiryReceipts') ? expiry.id::text
                   AND expiry.after_summary=jsonb_build_object('platformConnectionId',c.id)
                   AND old.resource_type='PLATFORM_CONNECTION' AND old.resource_id=c.id::text
                   AND old.action IN ('YOUTUBE_CHANNEL_CONNECTION_VERIFIED','YOUTUBE_CHANNEL_METADATA_SCOPE_UPGRADED')
                   AND old.before_summary IS NULL
                   AND old.after_summary=jsonb_build_object('googleDataExpired',true,'expiryReceiptId',expiry.id)
                   AND old.created_at+interval '720 hours'<=s.created_at AND expiry.created_at>=s.updated_at)
               AND proof.after_summary#>>'{evidence,bindingHash}'=encode(sha256(convert_to(concat_ws('|',
                 s.workspace_id,p.channel_profile_id,c.id,s.production_run_id,s.step_run_id,a.id,s.id,s.artifact_sha256,
                 admission.after_summary->>'authorizationHash',to_char(s.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                 to_char(s.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),'UTF8')),'hex')))
         WHERE s.id=$1 AND s.version=$2 AND s.status='RESULT_UNKNOWN' AND s.next_byte_offset=0
           AND s.session_uri_ciphertext IS NULL AND s.external_video_id IS NULL AND s.upload_metadata_hash IS NOT NULL
           AND admission.after_summary->>'schemaVersion'='s11-upload-authorization.v2'
           AND NOT youtube_data_erasure_due(p.workspace_id,p.channel_profile_id,c.id)
           AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests w WHERE w.platform_connection_id=c.id)
           AND NOT EXISTS(SELECT 1 FROM audit_logs used WHERE used.workspace_id=s.workspace_id
             AND used.resource_id=s.id::text AND used.action='YOUTUBE_UPLOAD_INIT_RECONCILED')
         FOR UPDATE OF s
       ), claimed AS (
         UPDATE youtube_resumable_upload_sessions s SET status='RESERVED',
           updated_at=GREATEST(s.updated_at,$3),version=s.version+1
         WHERE s.id=$1 AND s.version=$2 AND s.status='RESULT_UNKNOWN' AND (SELECT count(*) FROM eligible)=1
         RETURNING s.*
       ), receipt AS (
         INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary,created_at)
         SELECT gen_random_uuid(),s.workspace_id,'SYSTEM','youtube-upload','YOUTUBE_UPLOAD_INIT_RECONCILED',
           'YoutubeResumableUploadSession',s.id::text,jsonb_build_object('witnessId',e.witness_id,
             'admissionHash',e.admission_hash,'previousVersion',$2::bigint,'claimedVersion',s.version),s.updated_at
         FROM claimed s JOIN eligible e ON e.id=s.id RETURNING id
       )
       SELECT ${selection} FROM claimed WHERE EXISTS(SELECT 1 FROM receipt)`,
      [input.sessionId,input.expectedVersion,input.occurredAt],
    );
    return result.rowCount === 1 && result.rows[0] ? map(result.rows[0]) : null;
  }

  public async complete(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    externalVideoId: string;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession> {
    this.assertMutation(input);
    if (!VIDEO_ID_PATTERN.test(input.externalVideoId)) throw invalid();
    return this.update(
      `UPDATE youtube_resumable_upload_sessions SET
         session_uri_ciphertext = NULL, session_uri_key_version = NULL,
         session_uri_iv = NULL, session_uri_auth_tag = NULL,
         next_byte_offset = total_bytes, status = 'COMPLETED',
         external_video_id = $3, terminal_at = $4, updated_at = $4,
         version = version + 1
       WHERE id = $1 AND version = $2 AND status IN ('ACTIVE', 'RESULT_UNKNOWN')
       RETURNING ${selection}`,
      [input.sessionId, input.expectedVersion, input.externalVideoId, input.occurredAt],
    );
  }

  public async expire(input: Readonly<{ sessionId: string; expectedVersion: number; occurredAt: Date }>): Promise<YoutubeResumableUploadSession> {
    return this.terminal(input, "EXPIRED");
  }

  public async fail(input: Readonly<{ sessionId: string; expectedVersion: number; occurredAt: Date }>): Promise<YoutubeResumableUploadSession> {
    return this.terminal(input, "FAILED");
  }

  private assertMutation(input: Readonly<{ sessionId: string; expectedVersion: number; occurredAt: Date }>): void {
    if (!UUID_PATTERN.test(input.sessionId)) throw invalid();
    assertVersion(input.expectedVersion);
    assertDate(input.occurredAt);
  }

  private async terminal(
    input: Readonly<{ sessionId: string; expectedVersion: number; occurredAt: Date }>,
    status: "EXPIRED" | "FAILED",
  ): Promise<YoutubeResumableUploadSession> {
    this.assertMutation(input);
    return this.update(
      `UPDATE youtube_resumable_upload_sessions SET
         session_uri_ciphertext = NULL, session_uri_key_version = NULL,
         session_uri_iv = NULL, session_uri_auth_tag = NULL,
         status = $3, external_video_id = NULL, terminal_at = $4,
         updated_at = $4, version = version + 1
       WHERE id = $1 AND version = $2
         AND status IN ('RESERVED', 'ACTIVE', 'RESULT_UNKNOWN')
       RETURNING ${selection}`,
      [input.sessionId, input.expectedVersion, status, input.occurredAt],
    );
  }

  private async update(sql: string, values: readonly unknown[]): Promise<YoutubeResumableUploadSession> {
    const result = await this.pool.query<SessionRow>(sql, [...values]);
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw invalid("YouTube resumable upload session transition conflicted with durable state.");
    }
    return map(result.rows[0]);
  }
}
