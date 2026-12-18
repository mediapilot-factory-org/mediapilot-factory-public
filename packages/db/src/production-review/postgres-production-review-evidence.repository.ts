import {
  canonicalizeJsonValue,
  sameThumbnailProfileInputsV1,
  ThumbnailAuthorityError,
  rehydrateThumbnailCandidateSetV1,
  rehydratePreThumbnailQualityEvidenceV1,
  type PreThumbnailQualityEvidenceRepository,
  type PreThumbnailQualityEvidenceV1,
  type ThumbnailCandidateSetRepository,
  type ThumbnailCandidateSetV1,
} from "@mediapilot/application";
import { rehydrateThumbnailPresentationProfileV1, type ThumbnailPresentationProfileV1 } from "@mediapilot/domain";
import type { Pool, QueryResultRow } from "pg";

function same(left: unknown, right: unknown): boolean {
  return canonicalizeJsonValue(left) === canonicalizeJsonValue(right);
}

interface EvidenceRow extends QueryResultRow { evidence_snapshot: PreThumbnailQualityEvidenceV1; }
interface CandidateRow extends QueryResultRow { candidate_snapshot: unknown; workspace_id: string; production_run_id: string; workflow_run_id: string; step_run_id: string; }
interface ProfileRow extends QueryResultRow { profile_snapshot: unknown; workspace_id: string; channel_profile_id: string; profile_id: string; profile_version: string; content_hash: string; published_at: Date; }

export class PostgresPreThumbnailQualityEvidenceRepository implements PreThumbnailQualityEvidenceRepository {
  public constructor(private readonly pool: Pool) {}
  public async find(input: Readonly<{ readonly workspaceId: string; readonly productionRunId: string }>): Promise<PreThumbnailQualityEvidenceV1 | null> {
    const result = await this.pool.query<EvidenceRow>("SELECT evidence_snapshot FROM pre_thumbnail_quality_evidence WHERE workspace_id = $1 AND production_run_id = $2", [input.workspaceId, input.productionRunId]);
    return result.rows[0] === undefined ? null : rehydratePreThumbnailQualityEvidenceV1(result.rows[0].evidence_snapshot);
  }
  public async persist(value: PreThumbnailQualityEvidenceV1): Promise<PreThumbnailQualityEvidenceV1> {
    await this.pool.query(`INSERT INTO pre_thumbnail_quality_evidence (id, workspace_id, production_run_id, workflow_run_id, step_run_id, evidence_hash, final_media_identity, final_media_object_key, final_media_sha256, final_media_bytes, final_media_manifest_hash, quality_control_input_hash, evidence_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) ON CONFLICT (production_run_id) DO NOTHING`, [value.evidenceId, value.workspaceId, value.productionRunId, value.workflowRunId, value.stepRunId, value.evidenceHash, value.finalMediaIdentity, value.finalMediaObjectKey, value.finalMediaSha256, value.finalMediaBytes, value.finalMediaManifestHash, value.qualityControlInputHash, JSON.stringify(value)]);
    const winner = await this.find({ workspaceId: value.workspaceId, productionRunId: value.productionRunId });
    if (winner === null || !same(winner, value)) throw new Error("Pre-thumbnail quality evidence idempotency conflict.");
    return winner;
  }
}

export class PostgresThumbnailCandidateSetRepository implements ThumbnailCandidateSetRepository {
  public constructor(private readonly pool: Pool) {}
  public async find(input: Readonly<{ readonly workspaceId: string; readonly productionRunId: string }>): Promise<ThumbnailCandidateSetV1 | null> {
    const result = await this.pool.query<CandidateRow>("SELECT workspace_id, production_run_id, workflow_run_id, step_run_id, candidate_snapshot FROM thumbnail_candidate_sets WHERE workspace_id = $1 AND production_run_id = $2", [input.workspaceId, input.productionRunId]);
    const row = result.rows[0];
    if (!row) return null;
    const value = rehydrateThumbnailCandidateSetV1(row.candidate_snapshot);
    if (value.workspaceId !== row.workspace_id || value.productionRunId !== row.production_run_id || value.workflowRunId !== row.workflow_run_id || value.stepRunId !== row.step_run_id) throw new ThumbnailAuthorityError("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail candidate PostgreSQL envelope is divergent.");
    return value;
  }
  public async persist(value: ThumbnailCandidateSetV1): Promise<ThumbnailCandidateSetV1> {
    value = rehydrateThumbnailCandidateSetV1(value);
    try { await this.pool.query(`INSERT INTO thumbnail_candidate_sets (production_run_id, workspace_id, workflow_run_id, step_run_id, candidate_snapshot) VALUES ($1,$2,$3,$4,$5::jsonb) ON CONFLICT (production_run_id) DO NOTHING`, [value.productionRunId, value.workspaceId, value.workflowRunId, value.stepRunId, JSON.stringify(value)]); }
    catch { /* Reconcile an unknown autocommit before deciding that persistence failed. */ }
    const winner = await this.find({ workspaceId: value.workspaceId, productionRunId: value.productionRunId });
    if (winner === null) throw new ThumbnailAuthorityError("THUMBNAIL_RECONCILIATION_REQUIRED", "Thumbnail candidate insert has no confirmed winner.");
    if (!same(winner, value)) throw new ThumbnailAuthorityError("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail candidate-set idempotency conflict.");
    return winner;
  }
}

/** Scope-only compatibility fails closed on ambiguity; explicit references never fall back. */
export class PostgresThumbnailPresentationProfileRepository {
  public constructor(private readonly pool: Pool) {}
  public async findExactlyOne(input: Readonly<{ readonly workspaceId: string; readonly channelProfileId: string; readonly profileId?: string; readonly profileVersion?: string; readonly contentHash?: string }>): Promise<ThumbnailPresentationProfileV1 | null> {
    if ((input.profileId === undefined) !== (input.profileVersion === undefined) ||
      [input.profileId, input.profileVersion].some((value) => value !== undefined && (typeof value !== "string" || value.trim() !== value || !value.length || value.length > 256)) ||
      (input.contentHash !== undefined && !/^[0-9a-f]{64}$/u.test(input.contentHash))) {
      throw new ThumbnailAuthorityError("THUMBNAIL_INVALID", "An exact bounded profile id/version or content hash is required.");
    }
    const result = await this.pool.query<ProfileRow>("SELECT workspace_id, channel_profile_id, profile_id, profile_version, content_hash, published_at, profile_snapshot FROM thumbnail_presentation_profiles WHERE workspace_id = $1 AND channel_profile_id = $2 AND status = 'PUBLISHED' AND ($3::text IS NULL OR profile_id=$3) AND ($4::text IS NULL OR profile_version=$4) AND ($5::text IS NULL OR content_hash=$5) ORDER BY published_at, id", [input.workspaceId, input.channelProfileId, input.profileId ?? null, input.profileVersion ?? null, input.contentHash ?? null]);
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) throw new ThumbnailAuthorityError("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail presentation profile authority is ambiguous.");
    const row = result.rows[0];
    const value = rehydrateThumbnailPresentationProfileV1(row.profile_snapshot);
    if (value.workspaceId !== row.workspace_id || value.channelProfileId !== row.channel_profile_id || value.profileId !== row.profile_id || value.profileVersion !== row.profile_version || value.contentHash !== row.content_hash || value.publishedAt !== row.published_at.toISOString()) throw new ThumbnailAuthorityError("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail profile PostgreSQL envelope is divergent.");
    return value;
  }
  /** A NULL or missing historical reference is not permission to choose a current version. */
  public async findForProduction(input: Readonly<{ workspaceId: string; channelProfileId: string; productionRunId: string }>): Promise<ThumbnailPresentationProfileV1 | null> {
    const result = await this.pool.query<{ thumbnail_presentation_profile_hash: string | null }>("SELECT thumbnail_presentation_profile_hash FROM production_runs WHERE id=$1 AND workspace_id=$2 AND channel_profile_id=$3", [input.productionRunId, input.workspaceId, input.channelProfileId]);
    const reference = result.rows[0]?.thumbnail_presentation_profile_hash;
    if (reference === null || reference === undefined) return null;
    return this.findExactlyOne({ workspaceId: input.workspaceId, channelProfileId: input.channelProfileId, contentHash: reference });
  }
  public async provision(input: ThumbnailPresentationProfileV1): Promise<ThumbnailPresentationProfileV1> {
    const candidate = rehydrateThumbnailPresentationProfileV1(input);
    let uncertain: unknown;
    try {
      await this.pool.query(`INSERT INTO thumbnail_presentation_profiles
        (id, workspace_id, channel_profile_id, profile_id, profile_version, content_hash, profile_snapshot, status, published_at)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6::jsonb, 'PUBLISHED', $7)
        ON CONFLICT DO NOTHING`, [candidate.workspaceId, candidate.channelProfileId, candidate.profileId, candidate.profileVersion, candidate.contentHash, JSON.stringify(candidate), candidate.publishedAt]);
    } catch (error) { uncertain = error; }
    const winner = await this.findExactlyOne({ workspaceId: candidate.workspaceId, channelProfileId: candidate.channelProfileId, profileId: candidate.profileId, profileVersion: candidate.profileVersion });
    if (!winner) throw new ThumbnailAuthorityError("THUMBNAIL_RECONCILIATION_REQUIRED", uncertain === undefined ? "Profile insert has no durable winner." : "Profile insert result is uncertain.");
    if (!sameThumbnailProfileInputsV1(winner, candidate)) throw new ThumbnailAuthorityError("THUMBNAIL_INTEGRITY_CONFLICT", "Published thumbnail profile has conflicting immutable inputs.");
    return winner;
  }
}
