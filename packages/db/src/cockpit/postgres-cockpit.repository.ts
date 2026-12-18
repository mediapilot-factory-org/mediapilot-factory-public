import { randomUUID } from "node:crypto";
import { dossierContentHash, piperSiwisQualificationV1, supertonicF1QualificationV1, type CockpitEditorialInputs, type CockpitPageFilter, type CockpitRecord, type CockpitRepository } from "@mediapilot/application";
import type { Pool } from "pg";
import { readProductionVoiceProfileKey } from "../media-production/postgres-tts-runtime-authority.reader.js";
import { readPiperProductionSuccessor } from "../production-bootstrap/postgres-production-start.repository.js";

const confirmedPublication = `
  JOIN publication_attempts attempt ON attempt.publication_id=pub.id
    AND attempt.status='CONFIRMED' AND attempt.transport_scope_verified
    AND attempt.external_video_id=pub.external_video_id AND attempt.confirmed_channel_id=pub.external_channel_id
    AND attempt.confirmed_privacy_status=lower(pub.privacy_status) AND attempt.finished_at IS NOT NULL
`;
const exactMaster = `
  JOIN step_runs t ON t.workflow_run_id=p.workflow_run_id AND t.step_key='render.video' AND t.status='SUCCEEDED'
  JOIN artifacts a ON a.workspace_id=p.workspace_id AND a.production_run_id=p.id AND a.id::text=t.output_ref->>'artifactId'
    AND a.artifact_type='VIDEO_MASTER' AND a.status='READY' AND a.mime_type='video/mp4'
    AND a.metadata->>'generationKey'=t.output_ref->>'generationKey'
    AND a.metadata->>'finalMediaIdentity'=t.output_ref->>'finalMediaIdentity'
    AND a.object_key=t.output_ref->>'objectKey' AND a.sha256=t.output_ref->>'sha256'
    AND a.size_bytes::text=t.output_ref->>'sizeBytes'
`;
const productionInProgress = `p.status IN ('REQUESTED','RUNNING','READY_FOR_REVIEW','APPROVED')
  AND w.status IN ('PENDING','RUNNING','WAITING_REVIEW')`;
const storyProjection = `
  s.id,s.title,s.status,s.version,s.facts_version AS "factsVersion",s.updated_at AS "updatedAt",
  c.name AS "channelName"
`;
const productionProjection = `
  p.id,s.title,p.status,w.id AS "workflowId",w.status AS "workflowStatus",
  w.current_stage AS "stage",p.updated_at AS "updatedAt",c.name AS "channelName"
`;
const productionRelations = `
  FROM production_runs p JOIN stories s ON s.id=p.story_id AND s.workspace_id=p.workspace_id
  JOIN channel_profiles c ON c.id=p.channel_profile_id AND c.workspace_id=p.workspace_id
  LEFT JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.workspace_id=p.workspace_id
`;
function values(workspaceId: string, filter: CockpitPageFilter) {
  return [workspaceId, filter.status ?? null, filter.limit, filter.offset];
}

export class PostgresCockpitRepository implements CockpitRepository {
  public constructor(private readonly pool: Pool, private readonly supertonicEnabled = false) {}

  public async overview(workspaceId: string): Promise<CockpitRecord> {
    const [queues, activity, review, incidents, costs, running, publications, counters, months, latestVideos] = await Promise.all([
      this.pool.query(`SELECT status,count(*)::int AS count,max(created_at) AS "latestAt"
        FROM outbox_events WHERE workspace_id=$1 GROUP BY status ORDER BY status`, [workspaceId]),
      this.pool.query(`SELECT max(a.finished_at) AS "lastCompletionAt"
        FROM job_attempts a JOIN step_runs s ON s.id=a.step_run_id
        JOIN workflow_runs w ON w.id=s.workflow_run_id WHERE w.workspace_id=$1`, [workspaceId]),
      this.pool.query(`SELECT count(*)::int AS count FROM script_versions v
        JOIN stories s ON s.id=v.story_id WHERE s.workspace_id=$1 AND v.status='REVIEW'`, [workspaceId]),
      this.pool.query(`SELECT p.id,s.title,t.step_key AS "step",t.status,t.error_code AS "errorCode",
          COALESCE(t.finished_at,t.started_at,t.created_at) AS "observedAt"
        FROM production_runs p JOIN stories s ON s.id=p.story_id AND s.workspace_id=p.workspace_id
        JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.workspace_id=p.workspace_id
        JOIN step_runs t ON t.workflow_run_id=w.id
        WHERE p.workspace_id=$1 AND t.status IN ('FAILED','CANCELED')
        ORDER BY COALESCE(t.finished_at,t.started_at,t.created_at) DESC,t.id LIMIT 15`, [workspaceId]),
      this.pool.query(`SELECT currency,status,sum(amount_minor)::text AS "minorUnits",count(*)::int AS "entryCount",
          max(occurred_at) AS "latestAt"
        FROM cost_ledger_entries WHERE workspace_id=$1 AND cost_type <> 'FIXED_ALLOCATION'
          AND occurred_at>=now()-interval '30 days'
        GROUP BY currency,status ORDER BY currency,status`, [workspaceId]),
      this.pool.query(`SELECT ${productionProjection} ${productionRelations}
        WHERE p.workspace_id=$1 AND ${productionInProgress}
        ORDER BY p.updated_at DESC,p.id LIMIT 10`, [workspaceId]),
      this.pool.query(`SELECT pub.story_id AS "storyId",pub.title,pub.privacy_status AS visibility,attempt.finished_at AS "confirmedAt"
        FROM publications pub ${confirmedPublication}
        WHERE pub.workspace_id=$1 ORDER BY attempt.finished_at DESC,pub.id LIMIT 10`, [workspaceId]),
      this.pool.query(`SELECT
        (SELECT count(*)::int FROM channel_profiles WHERE workspace_id=$1 AND status='ACTIVE'
          AND production_start_paused_at IS NULL) AS "activeChannels",
        (SELECT count(*)::int ${productionRelations} WHERE p.workspace_id=$1 AND ${productionInProgress}) AS "runningProductions",
        (SELECT count(*)::int FROM stories story WHERE story.workspace_id=$1 AND story.status NOT IN ('ARCHIVED','REJECTED')
          AND (story.status='READY_FOR_REVIEW'
            OR (SELECT version.status FROM script_versions version WHERE version.story_id=story.id
              ORDER BY version.version_number DESC,version.id DESC LIMIT 1)='REVIEW'
            OR EXISTS (SELECT 1 FROM production_runs production WHERE production.workspace_id=story.workspace_id
              AND production.story_id=story.id AND production.status='READY_FOR_REVIEW'))) AS "videosToReview"`, [workspaceId]),
      this.pool.query(`WITH local_month AS (
        SELECT zone.name AS zone, date_trunc('month',now() AT TIME ZONE zone.name) AS start_local
        FROM workspaces w JOIN pg_timezone_names zone ON zone.name=w.default_timezone WHERE w.id=$1
      ), periods AS (
        SELECT key,zone,start_local_period AT TIME ZONE zone AS start_at,end_local_period AT TIME ZONE zone AS end_at
        FROM local_month CROSS JOIN LATERAL (VALUES
          ('currentMonth',start_local,start_local+interval '1 month'),
          ('lastCalendarMonth',start_local-interval '1 month',start_local)
        ) period(key,start_local_period,end_local_period)
      )
      SELECT key,zone AS "timeZone",start_at AS "startAt",end_at AS "endAt",COALESCE((
        SELECT jsonb_agg(to_jsonb(measure) ORDER BY measure.currency,measure.status) FROM (
          SELECT currency,status,sum(amount_minor)::text AS "minorUnits",count(*)::int AS "entryCount",
            max(occurred_at) AS "latestAt"
          FROM cost_ledger_entries WHERE workspace_id=$1 AND cost_type <> 'FIXED_ALLOCATION'
            AND occurred_at>=periods.start_at AND occurred_at<periods.end_at AND occurred_at<=now()
          GROUP BY currency,status
        ) measure
      ),'[]'::jsonb) AS costs FROM periods`, [workspaceId]),
      this.videos(workspaceId, {limit:6,offset:0}),
    ]);
    const month = (key: string) => {
      const row = months.rows.find(item=>item.key===key);
      if (!row) return null;
      const {key:_key,...period}=row;
      return period;
    };
    return {
      readAt: new Date().toISOString(),
      coreStatus: "RESPONDING",
      lastWorkerCompletionAt: activity.rows[0]?.lastCompletionAt ?? null,
      awaitingScriptReview: review.rows[0]?.count,
      queues: queues.rows, incidents: incidents.rows, costs: costs.rows, running:running.rows, publications:publications.rows,
      ...counters.rows[0], latestVideos, currentMonth:month("currentMonth"), lastCalendarMonth:month("lastCalendarMonth"),
    };
  }

  public async videos(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]> {
    return (await this.pool.query(`SELECT ${storyProjection},
        v.id AS "scriptId",v.version_number AS "scriptVersion",v.status AS "scriptStatus",
        c.id AS "channelProfileId",s.created_at AS "createdAt",display.status AS "displayStatus",
        publication.visibility AS "publicationVisibility",publication.confirmed_at AS "publishedAt",
        latest.id AS "productionRunId",latest.status AS "productionStatus",latest.workflow_status AS "workflowStatus",
        master.ready_at AS "masterReadyAt",master.duration_ms AS "durationMs",
        COALESCE(publication.confirmed_at,master.ready_at,s.created_at) AS date
      FROM stories s JOIN channel_profiles c ON c.id=s.channel_profile_id AND c.workspace_id=s.workspace_id
      LEFT JOIN LATERAL (
        SELECT id,version_number,status FROM script_versions WHERE story_id=s.id
        ORDER BY version_number DESC,id DESC LIMIT 1
      ) v ON true
      LEFT JOIN LATERAL (
        SELECT p.id,p.status,w.status AS workflow_status
        FROM production_runs p LEFT JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.workspace_id=p.workspace_id
        WHERE p.workspace_id=s.workspace_id AND p.story_id=s.id AND p.channel_profile_id=c.id
        ORDER BY p.created_at DESC,p.id DESC LIMIT 1
      ) latest ON true
      LEFT JOIN LATERAL (
        SELECT pub.production_run_id,pub.artifact_id,pub.privacy_status AS visibility,attempt.finished_at AS confirmed_at
        FROM publications pub ${confirmedPublication}
        WHERE pub.workspace_id=s.workspace_id AND pub.story_id=s.id AND pub.channel_profile_id=c.id
        ORDER BY attempt.finished_at DESC,pub.id DESC LIMIT 1
      ) publication ON true
      LEFT JOIN LATERAL (
        SELECT a.id,a.ready_at,
          CASE WHEN a.duration_ms BETWEEN 1 AND 9007199254740991 AND a.duration_ms::text=t.output_ref->>'durationMs'
            THEN a.duration_ms::double precision END AS duration_ms
        FROM production_runs p ${exactMaster}
        WHERE p.id=COALESCE(publication.production_run_id,latest.id)
          AND p.workspace_id=s.workspace_id AND p.story_id=s.id AND p.channel_profile_id=c.id
          AND (publication.artifact_id IS NULL OR a.id=publication.artifact_id)
      ) master ON true
      CROSS JOIN LATERAL (
        SELECT CASE WHEN publication.confirmed_at IS NOT NULL THEN 'PUBLISHED'
          WHEN latest.status IN ('APPROVED','COMPLETED') AND master.id IS NOT NULL THEN 'READY'
          WHEN latest.status='FAILED' OR latest.workflow_status='FAILED' THEN 'FAILED'
          WHEN latest.status='READY_FOR_REVIEW' OR s.status='READY_FOR_REVIEW' OR v.status='REVIEW' THEN 'REVIEW'
          WHEN latest.status IN ('REQUESTED','RUNNING') THEN 'IN_PRODUCTION'
          ELSE s.status END AS status
      ) display
      WHERE s.workspace_id=$1 AND ($2::text IS NULL OR display.status=$2 OR
        ($2 NOT IN ('PUBLISHED','READY','FAILED','IN_PRODUCTION') AND (s.status=$2 OR v.status=$2)))
        AND ($5::text IS NULL OR strpos(lower(s.title),lower($5))>0 OR strpos(lower(c.name),lower($5))>0)
        AND ($6::uuid IS NULL OR c.id=$6)
      ORDER BY s.created_at DESC,s.id DESC LIMIT $3 OFFSET $4`,
    [...values(workspaceId, filter),filter.q?.trim() || null,filter.channelId ?? null])).rows;
  }

  public async video(workspaceId: string, storyId: string): Promise<CockpitRecord | null> {
    const root = (await this.pool.query(`SELECT ${storyProjection},s.angle,s.summary,s.audience,s.channel_profile_id AS "channelProfileId",
      c.status AS "channelStatus",c.production_start_paused_at IS NOT NULL AS "channelPaused"
      FROM stories s JOIN channel_profiles c ON c.id=s.channel_profile_id AND c.workspace_id=s.workspace_id
      WHERE s.workspace_id=$1 AND s.id=$2`, [workspaceId, storyId])).rows[0];
    if (!root) return null;
    const [sources, scripts, decisions, publications, productions, revisions, facts, editorialReviews] = await Promise.all([
      this.pool.query(`SELECT i.id,i.title,i.canonical_url AS url,l.role,l.verified_at AS "verifiedAt"
        FROM story_sources l JOIN source_items i ON i.id=l.source_item_id
        WHERE l.story_id=$1 ORDER BY l.verified_at DESC NULLS LAST,i.id LIMIT 50`, [storyId]),
      this.pool.query(`SELECT id,version_number AS version,status,title_candidate AS title,
         script_text AS text,estimated_duration_ms AS "estimatedDurationMs",created_at AS "createdAt"
        FROM script_versions WHERE story_id=$1 ORDER BY version_number DESC,id DESC LIMIT 12`, [storyId]),
      this.pool.query(`SELECT d.id,d.decision,d.reason,d.created_at AS "createdAt",v.version_number AS "scriptVersion"
        FROM script_review_decisions d JOIN script_versions v ON v.id=d.script_version_id
        WHERE d.workspace_id=$1 AND v.story_id=$2 ORDER BY d.created_at DESC,d.id LIMIT 30`, [workspaceId, storyId]),
      this.pool.query(`SELECT p.id,p.title,p.privacy_status AS visibility,p.updated_at AS "updatedAt",a.status AS "confirmation"
        FROM publications p LEFT JOIN publication_attempts a ON a.publication_id=p.id
        WHERE p.workspace_id=$1 AND p.story_id=$2 ORDER BY p.updated_at DESC,p.id LIMIT 12`, [workspaceId, storyId]),
      this.pool.query(`SELECT id,status,updated_at AS "updatedAt" FROM production_runs
        WHERE workspace_id=$1 AND story_id=$2 ORDER BY created_at DESC,id LIMIT 12`, [workspaceId, storyId]),
      this.pool.query(`SELECT content_hash AS "contentHash",revision,imported_at AS "importedAt" FROM editorial_dossiers
        WHERE workspace_id=$1 AND story_id=$2 AND target->>'storyVersion'=$3::text AND target->>'factsVersion'=$4::text
        ORDER BY revision DESC,imported_at DESC,content_hash LIMIT 12`, [workspaceId, storyId, root.version, root.factsVersion]),
      this.pool.query(`SELECT statement,status,fact_type AS "factType" FROM story_facts WHERE story_id=$1
        ORDER BY created_at,id LIMIT 100`, [storyId]),
      this.pool.query(`SELECT r.id,d.revision,r.prepared_at AS "createdAt",d.content_hash AS "dossierHash"
        FROM editorial_review_sets r JOIN editorial_dossiers d ON d.workspace_id=r.workspace_id
          AND d.target->>'channelProfileId'=r.channel_profile_id::text AND d.content_hash=r.review_set->>'dossierHash'
        WHERE d.workspace_id=$1 AND d.story_id=$2 AND r.channel_profile_id=$3 AND NOT (r.review_set ? 'variety')
          AND d.target->>'storyVersion'=$4::text AND d.target->>'factsVersion'=$5::text
        ORDER BY r.prepared_at DESC,r.id LIMIT 20`, [workspaceId, storyId, root.channelProfileId, root.version, root.factsVersion]),
    ]);
    return { ...root, sources: sources.rows, scripts: scripts.rows, decisions: decisions.rows,
      publications: publications.rows, productions:productions.rows, revisions:revisions.rows,
      facts:facts.rows, editorialReviews:editorialReviews.rows };
  }

  public async editorialInputs(workspaceId: string, storyId: string, dossierHash: string): Promise<CockpitEditorialInputs | null> {
    const { rows } = await this.pool.query<CockpitEditorialInputs & { channelProfileId: string }>(`SELECT d.dossier,
      s.channel_profile_id AS "channelProfileId",
      coalesce((SELECT jsonb_agg(p.profile) FROM (
        SELECT jsonb_build_object('profileId',t.profile_id,'profileVersion',t.profile_version,'contentHash',t.content_hash) AS profile
        FROM thumbnail_presentation_profiles t WHERE t.workspace_id=s.workspace_id AND t.channel_profile_id=s.channel_profile_id
          AND t.status='PUBLISHED' ORDER BY t.published_at DESC,t.id LIMIT 50
      ) p),'[]'::jsonb) AS "thumbnailProfiles"
      FROM stories s JOIN editorial_dossiers d ON d.story_id=s.id AND d.workspace_id=s.workspace_id
        AND d.target->>'channelProfileId'=s.channel_profile_id::text
        AND d.target->>'storyVersion'=s.version::text AND d.target->>'factsVersion'=s.facts_version::text
      WHERE s.workspace_id=$1 AND s.id=$2 AND s.status='APPROVED' AND d.content_hash=$3 LIMIT 2`,
    [workspaceId,storyId,dossierHash]);
    const entry=rows[0];
    if (rows.length!==1 || !entry || entry.dossier.contentHash!==dossierHash || dossierContentHash(entry.dossier)!==dossierHash) return null;
    const profileKey = await readProductionVoiceProfileKey(this.pool, workspaceId, entry.channelProfileId);
    const voiceQualification = profileKey === piperSiwisQualificationV1.profileKey ? piperSiwisQualificationV1 : undefined;
    const supertonicSelected = profileKey === supertonicF1QualificationV1.profileKey;
    const piperSuccessor = voiceQualification ? await readPiperProductionSuccessor(this.pool, {
      workspaceId, channelProfileId: entry.channelProfileId, storyId, editorialDossierContentHash: dossierHash,
    }) : undefined;
    return { dossier: entry.dossier, thumbnailProfiles: entry.thumbnailProfiles,
      ...(voiceQualification ? { voiceQualification } : {}),
      ...(supertonicSelected ? { supertonicRuntimeEnabled: this.supertonicEnabled } : {}),
      ...(supertonicSelected && this.supertonicEnabled ? { supertonicVoiceQualification: supertonicF1QualificationV1 } : {}),
      ...(piperSuccessor ? { piperSuccessor: {
        productionRunId: piperSuccessor.productionRunId, kickoffReceiptId: piperSuccessor.kickoffReceiptId,
        storyboardHash: piperSuccessor.storyboardHash, storyboardJson: piperSuccessor.storyboardJson,
        thumbnailPresentationProfile: piperSuccessor.thumbnailPresentationProfile,
      } } : {}),
    };
  }

  public async productions(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]> {
    return (await this.pool.query(`SELECT ${productionProjection} ${productionRelations}
      WHERE p.workspace_id=$1 AND ($2::text IS NULL OR p.status=$2 OR w.status=$2)
      ORDER BY p.created_at DESC,p.id DESC LIMIT $3 OFFSET $4`, values(workspaceId, filter))).rows;
  }

  /** Existing durable workflow evidence only; no inferred agent identity or state mutation. */
  public async agentWork(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]> {
    return (await this.pool.query(`
      SELECT p.id AS "productionId", c.id AS "channelId", c.name AS "channelName", s.title,
        t.id AS "stepId",t.step_key AS "stepKey",t.status AS "stepStatus",t.error_code AS "errorCode",
        t.started_at AS "stepStartedAt",t.finished_at AS "stepFinishedAt",t.lease_expires_at AS "leaseExpiresAt",
        latest.id AS "attemptId",latest.attempt_number AS "attemptNumber",latest.status AS "attemptStatus",
        latest.started_at AS "attemptStartedAt",latest.finished_at AS "attemptFinishedAt"
      FROM production_runs p
      JOIN stories s ON s.id=p.story_id AND s.workspace_id=p.workspace_id
      JOIN channel_profiles c ON c.id=p.channel_profile_id AND c.workspace_id=p.workspace_id
      JOIN workflow_runs w ON w.id=p.workflow_run_id AND w.workspace_id=p.workspace_id AND w.production_run_id=p.id
      JOIN step_runs t ON t.workflow_run_id=w.id
      LEFT JOIN LATERAL (
        SELECT j.id,j.attempt_number,j.status,j.started_at,j.finished_at
        FROM job_attempts j WHERE j.step_run_id=t.id
        ORDER BY j.attempt_number DESC,j.id DESC LIMIT 1
      ) latest ON true
      WHERE p.workspace_id=$1 AND ($2::uuid IS NULL OR c.id=$2)
      ORDER BY COALESCE(latest.finished_at,latest.started_at,t.finished_at,t.started_at,t.created_at) DESC,t.id DESC
      LIMIT $3 OFFSET $4`, [workspaceId,filter.channelId ?? null,filter.limit,filter.offset])).rows;
  }

  public async production(workspaceId: string, runId: string): Promise<CockpitRecord | null> {
    const root = (await this.pool.query(`SELECT ${productionProjection}, w.correlation_id AS "workflowCorrelationId" ${productionRelations}
      WHERE p.workspace_id=$1 AND p.id=$2`, [workspaceId, runId])).rows[0];
    if (!root) return null;
    const [steps, storyboard, costs] = await Promise.all([this.pool.query(`
      SELECT t.id,t.step_key AS key,t.status,t.error_code AS "errorCode",t.attempt_count AS "attemptCount",
        t.max_attempts AS "maxAttempts",t.started_at AS "startedAt",t.finished_at AS "finishedAt",t.version,
        COALESCE(t.status IN ('FAILED','BLOCKED') AND t.error_code IS NOT NULL AND t.error_details->>'retryable'='false'
          AND t.error_details->>'reconciliationRequired' IS DISTINCT FROM 'true' AND t.manual_retry_count<t.max_manual_retries
          AND prev.attempt_number=t.attempt_count AND prev.recovery_policy='AUTOMATIC',false) AS "retryAvailable",
        reconciliation.id AS "reconciliationAttemptId",COALESCE(a.attempts,'[]') AS attempts
      FROM step_runs t JOIN workflow_runs w ON w.id=t.workflow_run_id
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('id',j.id,'number',j.attempt_number,'status',j.status,
          'errorCode',j.error_code,'startedAt',j.started_at,'finishedAt',j.finished_at)
          ORDER BY j.attempt_number DESC,j.id DESC) AS attempts FROM job_attempts j WHERE j.step_run_id=t.id
      ) a ON true
      LEFT JOIN LATERAL (
        SELECT attempt_number,recovery_policy FROM job_attempts WHERE step_run_id=t.id AND job_payload IS NOT NULL
        ORDER BY attempt_number DESC LIMIT 1
      ) prev ON true
      LEFT JOIN LATERAL (
        -- The cockpit submits no external evidence or exceptional approval.
        -- Core rechecks durable provider evidence when the OWNER submits the command.
        SELECT j.id FROM job_attempts j
        WHERE j.step_run_id=t.id AND t.step_key='media.generate_voice'
          AND t.attempt_count=1 AND j.attempt_number=1 AND j.recovery_policy='RECONCILE_BEFORE_REPLAY'
          AND j.replay_authorized_at IS NULL
          AND j.job_payload @> jsonb_build_object('contractVersion',1,'jobType','media.generate_voice',
            'stepKey',t.step_key,'workspaceId',w.workspace_id,'workflowRunId',w.id,
            'stepRunId',t.id,'correlationId',w.correlation_id,'attemptNumber',j.attempt_number)
          AND EXISTS (SELECT 1 FROM step_runs review WHERE review.workflow_run_id=w.id
            AND review.step_key='review.script' AND review.status='SUCCEEDED'
            AND review.output_ref->>'scriptVersionId' IS NOT NULL)
          AND ((j.status='ACTIVE' AND t.status='RUNNING' AND t.lease_expires_at<=now())
            OR (j.status='FAILED' AND t.status='BLOCKED' AND t.reconciled_replay_count=0
              AND t.error_code='AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT' AND j.error_code=t.error_code))
      ) reconciliation ON true
      WHERE w.workspace_id=$1 AND w.production_run_id=$2 AND w.id=$3
      ORDER BY t.created_at,t.id LIMIT 100`, [workspaceId, runId, root.workflowId]), this.pool.query(`
      SELECT snapshot #> '{frozenRenderPlan,scenes}' AS scenes FROM render_plan_freeze_snapshots
      WHERE workspace_id=$1 AND production_run_id=$2
      AND freeze_identity=(SELECT output_ref->>'freezeIdentity' FROM step_runs
        WHERE workflow_run_id=$3 AND step_key='render.build_plan' AND status='SUCCEEDED')`,
    [workspaceId, runId, root.workflowId]), this.pool.query(`
      SELECT currency,status,cost_type AS type,sum(amount_minor)::text AS "minorUnits",count(*)::int AS "entryCount"
      FROM cost_ledger_entries WHERE workspace_id=$1 AND production_run_id=$2 AND cost_type <> 'FIXED_ALLOCATION'
      GROUP BY currency,status,cost_type ORDER BY currency,status,cost_type`, [workspaceId, runId])]);
    const scenes: unknown = storyboard.rows[0]?.scenes;
    const voiceFinished = steps.rows.some(step => step.key === "media.generate_voice" && step.status === "SUCCEEDED");
    const audioMasterAvailable = voiceFinished && await this.productionAudioMaster(workspaceId, runId) !== null;
    return { ...root, steps: steps.rows, storyboard: Array.isArray(scenes) ? scenes.map(({ position, startMs, endMs, layoutId, storyboard }) => ({
      position, startMs, endMs, layout: storyboard?.layout ?? layoutId,
      ...(storyboard ? { shots: storyboard.shots.map(({ attribution }: {attribution: string}) => ({ attribution })) } : {}),
    })) : [], costs: costs.rows, audioMasterAvailable };
  }

  public async productionMaster(workspaceId: string, runId: string) {
    const result = await this.pool.query(`SELECT p.channel_profile_id AS "channelProfileId",
        a.object_key AS "objectKey",a.sha256,a.size_bytes AS "sizeBytes",a.metadata->>'generationKey' AS "generationKey"
      FROM production_runs p ${exactMaster}
      WHERE p.workspace_id=$1 AND p.id=$2`, [workspaceId, runId]);
    if (result.rows.length !== 1) return null;
    const row = result.rows[0];
    return { ...row, sizeBytes: Number(row.sizeBytes) };
  }

  public async productionAudioMaster(workspaceId: string, runId: string) {
    const result = await this.pool.query(`
      SELECT p.channel_profile_id AS "channelProfileId", a.id AS "artifactId",
        a.object_key AS "objectKey", a.sha256, a.size_bytes AS "sizeBytes", g.generation_key AS "generationKey"
      FROM production_runs p
      JOIN workflow_runs w ON w.workspace_id=p.workspace_id AND w.production_run_id=p.id
      JOIN step_runs t ON t.workflow_run_id=w.id AND t.step_key='media.generate_voice' AND t.status='SUCCEEDED'
        AND t.output_ref->>'schemaVersion'='audio-master-ref.v1'
      JOIN audio_master_generations g ON g.workspace_id=p.workspace_id AND g.production_run_id=p.id
        AND g.workflow_run_id=w.id AND g.step_run_id=t.id AND g.status='READY'
        AND g.id::text=t.output_ref->>'generationId' AND g.manifest_sha256=t.output_ref->>'manifestSha256'
      JOIN artifacts a ON a.id=g.artifact_id AND a.workspace_id=p.workspace_id AND a.production_run_id=p.id
        AND a.artifact_type='AUDIO' AND a.status='READY'
        AND a.id::text=t.output_ref->>'artifactId' AND a.sha256=t.output_ref->>'artifactSha256'
        AND a.object_key=t.output_ref->>'objectKey' AND a.size_bytes::text=t.output_ref->>'sizeBytes'
        AND a.metadata->>'artifactId'=a.id::text AND a.metadata->>'generationKey'=g.generation_key
      WHERE p.workspace_id=$1 AND p.id=$2`, [workspaceId, runId]);
    if (result.rows.length !== 1) return null;
    const row = result.rows[0];
    return { ...row, sizeBytes: Number(row.sizeBytes) };
  }

  public async channels(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]> {
    return (await this.pool.query(`SELECT c.id,c.name,c.slug,display.status,c.version,c.language,c.niche,c.updated_at AS "updatedAt",
         c.production_start_pause_version AS "pauseVersion",
         y.status AS "youtubeStatus",y.token_expires_at AS "youtubeAccessExpiresAt",
         y.publication_scopes AS "youtubePublicationScopes",
         c.production_start_paused_at IS NOT NULL AND c.status='ACTIVE' AS "resumeAllowed",
         CASE WHEN jsonb_typeof(c.provisioning_settings#>'{settings,releasesPerMonth}')='number'
           AND c.provisioning_settings#>>'{settings,releasesPerMonth}' ~ '^([1-9]|[12][0-9]|3[01])$'
           THEN (c.provisioning_settings#>>'{settings,releasesPerMonth}')::int END AS "releasesPerMonth",
         CASE WHEN c.provisioning_settings#>>'{settings,budget,currency}'='USD'
           AND jsonb_typeof(c.provisioning_settings#>'{settings,budget,targetMinor}')='number'
           AND c.provisioning_settings#>>'{settings,budget,targetMinor}' ~ '^([1-9]|10)$'
           THEN (c.provisioning_settings#>>'{settings,budget,targetMinor}')::int END AS "targetMinor",
         CASE WHEN c.provisioning_settings#>>'{settings,budget,currency}'='USD'
           AND jsonb_typeof(c.provisioning_settings#>'{settings,budget,maximumMinor}')='number'
           AND c.provisioning_settings#>>'{settings,budget,maximumMinor}' ~ '^([1-9]|1[0-5])$'
           THEN (c.provisioning_settings#>>'{settings,budget,maximumMinor}')::int END AS "maximumMinor",
         (SELECT count(*)::int FROM stories s WHERE s.workspace_id=c.workspace_id AND s.channel_profile_id=c.id) AS "videoCount",
         (SELECT max(attempt.finished_at) FROM publications pub ${confirmedPublication}
           WHERE pub.workspace_id=c.workspace_id AND pub.channel_profile_id=c.id) AS "lastPublicationAt"
      FROM channel_profiles c LEFT JOIN LATERAL (
        SELECT status,token_expires_at,scopes ?& ARRAY[
          'https://www.googleapis.com/auth/youtube.readonly',
          'https://www.googleapis.com/auth/youtube.upload',
          'https://www.googleapis.com/auth/youtube.force-ssl'
        ] AS publication_scopes FROM platform_connections
        WHERE workspace_id=c.workspace_id AND channel_profile_id=c.id AND platform='YOUTUBE'
        ORDER BY created_at DESC,id DESC LIMIT 1
      ) y ON true CROSS JOIN LATERAL (
        SELECT CASE WHEN c.status='ACTIVE' AND c.production_start_paused_at IS NOT NULL THEN 'PAUSED' ELSE c.status END AS status
      ) display WHERE c.workspace_id=$1 AND ($2::text IS NULL OR display.status=$2)
      ORDER BY c.created_at DESC,c.id DESC LIMIT $3 OFFSET $4`, values(workspaceId, filter))).rows;
  }

  public async setPaused(input: Parameters<CockpitRepository["setPaused"]>[0]): Promise<CockpitRecord | null> {
    return (await this.pool.query(`
      WITH owner_authority AS (
        SELECT w.id FROM workspaces w JOIN workspace_memberships m ON m.workspace_id=w.id
        JOIN users u ON u.id=m.user_id
        WHERE w.id=$1 AND u.id=$3 AND m.role='OWNER' AND w.status='ACTIVE' AND u.status='ACTIVE'
        FOR SHARE OF w,m,u
      ), changed AS (
        UPDATE channel_profiles c
        SET production_start_paused_at=CASE WHEN $5::boolean THEN now() END,
            production_start_pause_version=c.production_start_pause_version+1,updated_at=now()
        FROM owner_authority w WHERE c.workspace_id=w.id AND c.id=$2
          AND c.production_start_pause_version=$4 AND c.status='ACTIVE'
          AND (c.production_start_paused_at IS NULL)=$5
        RETURNING c.id,c.workspace_id,c.production_start_pause_version AS pause_version,
          CASE WHEN c.production_start_paused_at IS NULL THEN 'ACTIVE' ELSE 'PAUSED' END AS status
      ), receipt AS (
        INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,before_summary,after_summary)
        SELECT $6,workspace_id,'USER',$3::uuid::text,
          CASE WHEN $5 THEN 'COCKPIT_CHANNEL_PAUSED' ELSE 'COCKPIT_CHANNEL_RESUMED' END,'CHANNEL_PROFILE',id::text,$7,
          jsonb_build_object('status',CASE WHEN $5 THEN 'ACTIVE' ELSE 'PAUSED' END,'pauseVersion',pause_version-1),
          jsonb_build_object('status',status,'pauseVersion',pause_version)
        FROM changed RETURNING id
      )
      SELECT changed.id,changed.status,changed.pause_version AS "pauseVersion",receipt.id AS "auditId" FROM changed CROSS JOIN receipt
    `, [input.workspaceId, input.channelId, input.actorId, input.expectedVersion,
      input.paused, randomUUID(), input.correlationId])).rows[0] ?? null;
  }
}
