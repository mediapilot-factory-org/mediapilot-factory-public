import { authorizeProductionStartFixture, clearProductionStartFixtures } from "./helpers/production-start-fixture.js";
import {GoogleYoutubeResumableUploadProvider} from "../../../apps/scheduler/src/youtube/google-youtube-resumable-upload-provider.js";
import {GoogleYoutubePrivateVideoVerifier} from "../../../apps/scheduler/src/youtube/google-youtube-private-video-verifier.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import test from "node:test";
import { Client, type Pool, type QueryResult } from "pg";
import { MemoryStorage } from "../../application/tests/production-review/thumbnail-authority-fixture.js";
import {
  BootstrapS11PrivateProduction, BootstrapPreS11Production, ProgressS11PrivateWorkflow, ProgressPreS11Workflow,
  S11_PRIVATE_WORKFLOW_AUTHORITY,S11_UPLOAD_WORKFLOW_AUTHORITY_V2,youtubeMetadataApprovalHashV1,youtubeUploadMetadataHash,
  type S11UploadTargetV2,type YoutubeMetadataApprovalV1,
  ReviewProductionStepHandler, ProductionObjectStorageThumbnailRenderer, SubmitProductionReview,
  canonicalizeJsonValue, qualityControlPolicyAuthorityHash, thumbnailObjectKeyV1,
  piperSiwisQualificationV1,
  YoutubeAccessTokenCipher, YoutubeResumableSessionUriCipher, YoutubePrivateResumableUpload,
  YoutubePublicationReconciliation, S11PrivateUploadStepHandler, YoutubeResumableUploadProviderError, StepExecutionError,
  type HumanProductionReviewAuthority, type BootstrappedProductionRuntime, type StoryApprovedKickoffEventV1,
  type YoutubeResumableUploadProvider, type S11PrivateUploadTarget, type YoutubePrivateVideoVerifier,
} from "@mediapilot/application";
import {
  composeThumbnailVariantsV1, createAsset, createEditorialQualityMeasurementV1, createEditorialSourceReadinessV1,
  createTechnicalGateObservationsV1, editorialQualityDimensionDefinitionsV1, evaluateAssetRightsV1,
  evaluateEditorialQualityGateV1, evaluateRightsAutomationGateV1, evaluateTechnicalGatesV1,
  officialThumbnailTemplateV1, publishRightsPolicyV1, rightsHumanReviewCategories, validateRightsSourceProfileV1,
} from "@mediapilot/domain";
import {
  PostgresS11PrivateDagProgressionRepository, PostgresS11PrivateUploadAdmissionRepository,
  PostgresRenderPipelineAuthorityReader, publishYoutubeLongformPreS11WorkflowV2,
  PostgresDurableDagProgressionRepository, PostgresPreThumbnailQualityEvidenceRepository,
  PostgresProductionReviewAuthorityReader, PostgresProductionReviewDecisionRepository,
  PostgresProductionBootstrapRepository, PostgresStepWorkerRepository,
  PostgresStoryApprovedKickoffRepository, PostgresStoryRepository, PostgresThumbnailCandidateSetRepository,
  PostgresThumbnailPresentationProfileRepository,
  PostgresYoutubeConnectionRepository, PostgresYoutubePrivateUploadAuthorityReader,
  PostgresYoutubePublicationAuthorityReader, PostgresYoutubeAccessTokenEnvelopeReader,
  PostgresYoutubeResumableUploadSessionRepository, PostgresPublicationAttemptStore,PostgresYoutubeDataPrivacyRepository,PostgresYoutubeAuthorizedDataAccess,
  createDatabasePool, publishYoutubeLongformS11PrivateWorkflowV1,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";
import { clearAuthorityFixtures, seedCurrentAuthorityPair } from "./helpers/story-authority-fixture.js";

const databaseUrl=process.env.DATABASE_URL;
if(!databaseUrl || process.env.MEDIAPILOT_DB_TESTS!=="1" || process.env.MEDIAPILOT_DB_SEED!=="1"
  || !new URL(databaseUrl).pathname.slice(1).endsWith("_test")) throw new Error("S11 integration requires disposable seeded PostgreSQL.");
const databaseName=`s11_private_connection_${process.pid}_test`;
const testUrl=new URL(databaseUrl); testUrl.pathname="/"+databaseName;
const requiredDatabaseUrl=testUrl.toString();
let pool:ReturnType<typeof createDatabasePool>;
const allowAdmission=Object.freeze({async assert(){}});
const strategyVersionId="86000000-0000-4000-8000-000000000001",templateVersionId="86000000-0000-4000-8000-000000000002";
async function database(operation:(client:Client)=>Promise<unknown>) {
  const url=new URL(databaseUrl!);url.pathname="/postgres";
  const client=new Client({connectionString:url.toString()});
  try {await client.connect();return await operation(client);} finally {await client.end();}
}
async function drop() {
  await database(async client=>{
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",[databaseName]);
    await client.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  });
}
test.beforeEach(async()=>{
  if(pool) await pool.end();
  await drop();
  await database(client=>client.query(`CREATE DATABASE "${databaseName}"`));
  await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"});
  pool=createDatabasePool({connectionString:requiredDatabaseUrl,maxConnections:10});
});
test.after(async()=>{if(pool) await pool.end();await drop();});
function passingReviewAuthorities(runtime: BootstrappedProductionRuntime, media = { sha256: "c".repeat(64), bytes: 100 }) {
  const workspaceId = runtime.workspaceId;
  const channelProfileId = runtime.channelProfileId;
  const assetId = "review-thumbnail-asset";
  const assetVersionId = "review-thumbnail-asset-version";
  const assetBytes = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9NwAAAABJRU5ErkJggg==", "base64"));
  const assetSha256 = createHash("sha256").update(assetBytes).digest("hex");
  const useContext = Object.freeze({ platform: "YOUTUBE", territory: "AE", transformations: Object.freeze(["CROP"]), attributionApplied: true });
  const profile = validateRightsSourceProfileV1({ schemaVersion: "rights-source-profile.v1", profileId: "review-thumbnail-profile", profileVersion: "1.0.0", workspaceId, scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source", "sourceIdentifier", "occurredAt", "author"], restrictions: [], validatedBy: PILOT_FIXTURES.owner.id, validatedAt: "2026-08-01T08:00:00.000Z", validFrom: "2026-08-01T09:00:00.000Z", validUntil: null });
  const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: "review-thumbnail-rights-policy", policyVersion: "1.0.0", workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: PILOT_FIXTURES.owner.id, publishedAt: "2026-08-02T18:00:00.000Z" });
  const asset = createAsset({ id: assetId, workspaceId, assetType: "IMAGE", title: "review-thumbnail-image", metadata: { objectKey: `workspaces/${workspaceId}/assets/${assetId}/versions/${assetVersionId}`, mimeType: "image/png", sizeBytes: assetBytes.byteLength, sha256: assetSha256, dimensions: { width: 1, height: 1 }, durationMs: null }, provenance: { source: { status: "KNOWN", value: "Validated library" }, sourceUrl: { status: "KNOWN", value: "https://assets.example.test/review-thumbnail" }, sourceIdentifier: { status: "KNOWN", value: "review-thumbnail-001" }, occurredAt: { status: "KNOWN", value: new Date("2026-08-01T10:00:00.000Z") }, author: { status: "KNOWN", value: "Example creator" } }, createdAt: new Date("2026-08-02T10:00:00.000Z") });
  const decision = evaluateAssetRightsV1({ decisionId: "review-thumbnail-rights-decision", assetVersionId, asset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId: "review-thumbnail-license", assetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: "9".repeat(64), evidenceObjectKey: `workspaces/${workspaceId}/rights/review-thumbnail-license`, status: "VERIFIED", verifiedAt: "2026-08-01T08:00:00.000Z", validFrom: "2026-08-01T09:00:00.000Z", validUntil: null }], humanDecision: null, parentDecisions: [], context: { workspaceId, channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext, evaluatedAt: "2026-08-03T10:00:00.000Z" } });
  const rights = evaluateRightsAutomationGateV1({ decision, assetVersionId, workspaceId, channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext, at: "2026-08-03T10:00:00.000Z" });
  const dimensions = editorialQualityDimensionDefinitionsV1.map((definition) => ({ key: definition.key, score: definition.weight, notes: [`${definition.key} passed frozen editorial measurement.`] }));
  const editorial = evaluateEditorialQualityGateV1({ sourceReadiness: createEditorialSourceReadinessV1({ schemaVersion: "editorial-source-readiness.v1", subject: { storyId: runtime.storyId }, authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, preflightSchemaVersion: 1 }, execution: "GENERATE", reasonCode: null, verifiedFactIds: ["review-fact-001", "review-fact-002"] }), measurement: createEditorialQualityMeasurementV1({ schemaVersion: "editorial-quality-measurement.v1", subject: { scriptVersionId: "review-script-version" }, authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, policyId: "mediapilot-editorial-score-v1", policySchemaVersion: 1 }, score: 100, dimensions, hardFailures: [], reviewReasons: [] }) });
  const technical = evaluateTechnicalGatesV1(createTechnicalGateObservationsV1({ schemaVersion: "technical-gate-observations.v1", workspaceId, audio: { evidenceStatus: "VALID", entirelySilent: false, decision: "PASS", assessmentHash: "a".repeat(64) }, video: { evidenceStatus: "VALID", verdict: "PASS", qualityReportHash: "b".repeat(64) }, duration: { evidenceStatus: "VALID", durationMs: 555_000 }, file: { evidenceStatus: "VALID", declaredSha256: media.sha256, declaredBytes: media.bytes, observedSha256: media.sha256, observedBytes: media.bytes } }));
  const variants = composeThumbnailVariantsV1({ schemaVersion: "thumbnail-request.v1", workspaceId, channelProfileId, template: officialThumbnailTemplateV1, title: "REVUE HUMAINE", foreground: "#ffffff", background: "#102030", visual: { assetId, assetVersionId, assetSha256, objectKey: asset.metadata.objectKey, mimeType: "image/png", assetBytesBase64: Buffer.from(assetBytes).toString("base64"), rightsDecision: decision, useContext, evaluatedAt: "2026-08-03T10:00:00.000Z" } });
  return { rights, editorial, technical, candidates: variants.map((variant) => ({ variant, objectKey: thumbnailObjectKeyV1(workspaceId, channelProfileId, variant), sha256: variant.svgSha256, bytes: variant.svgBytes })) };
}

interface DurableEventRow {
  id: string;
  workspace_id: string;
  aggregate_id: string;
  correlation_id: string;
  causation_id: string | null;
  created_at: Date;
  payload: {
    storyId: string;
    status: "APPROVED";
    version: number;
    approvedBy: string;
  };
}

interface QueuedJobRow {
  id: string;
  job_id: string;
  queue_name: string;
  attempt_number: number;
  job_payload: {
    workspaceId: string;
    workflowRunId: string;
    stepRunId: string;
    stepKey: string;
  };
}

async function readEvent(): Promise<StoryApprovedKickoffEventV1> {
  const result = await pool.query<DurableEventRow>(`
    SELECT
      id,
      workspace_id,
      aggregate_id,
      correlation_id,
      causation_id,
      created_at,
      payload
    FROM outbox_events
    WHERE event_type = 'StoryApproved.v1'
    ORDER BY created_at DESC
    LIMIT 1
  `);
  const row = result.rows[0];

  if (!row) {
    throw new Error("StoryApproved.v1 fixture was not created");
  }

  return {
    schemaVersion: 1,
    eventId: row.id,
    eventType: "StoryApproved.v1",
    workspaceId: row.workspace_id,
    aggregateType: "STORY",
    aggregateId: row.aggregate_id,
    correlationId: row.correlation_id,
    causationId: row.causation_id,
    createdAt: row.created_at.toISOString(),
    payload: row.payload,
  };
}

async function createRuntime(options: { additional?: boolean; preS11?: boolean; v2?: boolean } = {}):
Promise<BootstrappedProductionRuntime> {
  if (!options.additional) {
  await pool.query(`
    TRUNCATE TABLE
      job_attempts,
      step_runs,
      workflow_runs,
      production_runs,
      story_approved_kickoff_receipts,
      outbox_events,
      audit_logs,
      stories
    CASCADE
  `);
  await clearAuthorityFixtures(pool);
  await pool.query(`
    TRUNCATE TABLE workflow_definitions, workspaces CASCADE
  `);
  await seedPilotProfile({
    connectionString: requiredDatabaseUrl,
  });
  await seedCurrentAuthorityPair(pool, {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    actorId: PILOT_FIXTURES.owner.id,
    strategyVersionId,
    templateVersionId,
    versionNumber: 1,
  });
  }
  const storyId = options.additional ? randomUUID() : PILOT_FIXTURES.story.id;
  if (options.additional) {
    await new PostgresStoryRepository(pool).create({
      id: storyId, workspaceId: PILOT_FIXTURES.workspace.id, channelProfileId: PILOT_FIXTURES.channelProfile.id,
      topicCandidateId: null, title: PILOT_FIXTURES.story.title, angle: PILOT_FIXTURES.story.angle,
      promise: PILOT_FIXTURES.story.promise, whyNow: PILOT_FIXTURES.story.whyNow, viewerValue: PILOT_FIXTURES.story.viewerValue,
      editorialOpportunityRef: null, differentiationStatement: null, audience: PILOT_FIXTURES.story.audience,
      summary: PILOT_FIXTURES.story.summary, riskLevel: "LOW",
    });
    await pool.query("UPDATE stories SET status='READY_FOR_REVIEW' WHERE id=$1 AND status='DRAFT'",[storyId]);
    await pool.query(`INSERT INTO story_sources(story_id,source_item_id,role,claim_notes,verified_at,verified_by)
      SELECT $1,source_item_id,role,claim_notes,verified_at,verified_by FROM story_sources WHERE story_id=$2`,[storyId,PILOT_FIXTURES.story.id]);
    await pool.query(`INSERT INTO story_facts(id,story_id,statement,fact_type,confidence,status,source_refs,created_at)
      SELECT gen_random_uuid(),$1,statement,fact_type,confidence,status,source_refs,created_at FROM story_facts WHERE story_id=$2`,[storyId,PILOT_FIXTURES.story.id]);
  }
  await new PostgresStoryRepository(pool).approve({
    workspaceId: PILOT_FIXTURES.workspace.id,
    storyId,
    approvedBy: PILOT_FIXTURES.owner.id,
    expectedVersion: PILOT_FIXTURES.story.version,
    correlationId:
      "86000000-0000-4000-8000-000000000003",
  });
  const receipt =
    await new PostgresStoryApprovedKickoffRepository(
      pool,
    ).receive(await readEvent());
  await (options.preS11 ? publishYoutubeLongformPreS11WorkflowV2(pool) : publishYoutubeLongformS11PrivateWorkflowV1(pool,options.v2?2:1));

  await authorizeProductionStartFixture(pool,receipt.id);
  const runtime=options.preS11?await new BootstrapPreS11Production(new PostgresProductionBootstrapRepository(pool),allowAdmission)
    .execute({kickoffReceiptId:receipt.id}):await new BootstrapS11PrivateProduction(
    new PostgresProductionBootstrapRepository(pool),
    allowAdmission,undefined,options.v2?S11_UPLOAD_WORKFLOW_AUTHORITY_V2:S11_PRIVATE_WORKFLOW_AUTHORITY,
  ).execute({ kickoffReceiptId: receipt.id });
  await clearProductionStartFixtures(pool); // Retain a legacy production fixture for the historical rollback assertions.
  return runtime;
}

async function claimQueuedStep(
  runtime: BootstrappedProductionRuntime,
  stepKey: string,
) {
  const result = await pool.query<QueuedJobRow>(
    `
      SELECT
        attempt.id,
        attempt.job_id,
        attempt.queue_name,
        attempt.attempt_number,
        attempt.job_payload
      FROM job_attempts AS attempt
      JOIN step_runs AS step
        ON step.id = attempt.step_run_id
      WHERE step.workflow_run_id = $1
        AND step.step_key = $2
        AND attempt.status = 'QUEUED'
    `,
    [runtime.workflowRunId, stepKey],
  );
  const job = result.rows[0];

  if (!job) {
    throw new Error(`No queued job for ${stepKey}`);
  }

  const claimed =
    await new PostgresStepWorkerRepository(pool).claim({
      workspaceId: job.job_payload.workspaceId,
      workflowRunId: runtime.workflowRunId,
      stepRunId: job.job_payload.stepRunId,
      stepKey,
      jobId: job.job_id,
      queueName: job.queue_name,
      attemptNumber: job.attempt_number,
      workerId: `test-worker:${stepKey}`,
      leaseDurationMs: 60_000,
    });
  assert.equal(claimed.outcome, "CLAIMED");

  if (claimed.outcome !== "CLAIMED") {
    throw new Error(`Step ${stepKey} was not claimable`);
  }

  return claimed.stepRun;
}

async function completeQueuedStep(
  runtime: BootstrappedProductionRuntime,
  stepKey: string,
): Promise<boolean> {
  const claimed = await claimQueuedStep(runtime, stepKey);

  return new PostgresStepWorkerRepository(pool).complete({
    stepRunId: claimed.id,
    jobAttemptId: claimed.jobAttemptId,
    workerId: claimed.leaseOwner,
    expectedVersion: claimed.version,
    outputRef: stepKey==='review.script'?await seedApprovedScript(runtime):{ status: "test-success", stepKey },
  });
}



/** Synthetic upstream script only; all new approval/admission/transport writes use normal guards. */
async function seedApprovedScript(runtime:BootstrappedProductionRuntime) {
 const scriptVersionId=randomUUID(),outputHash="d".repeat(64),client=await pool.connect();
 try{
  await client.query("BEGIN");await client.query("SET LOCAL session_replication_role = replica");
  await client.query(`INSERT INTO script_versions
   (id,story_id,version_number,format_key,prompt_version_id,language,story_version,facts_version,output_schema_id,input_hash,output_hash,
    structured_output,title_candidate,script_text,word_count,estimated_duration_ms,fact_map,status,approved_by,approved_at,created_at)
   VALUES($1,$2,1,'YOUTUBE_LONG',$3,'fr',1,1,'mediapilot://prompts/script/output/v1',$4,$4,
    '{}','Approved fixture script','Approved fixture script',3,555000,'{}','APPROVED',$5,now(),now())`,
   [scriptVersionId,runtime.storyId,randomUUID(),outputHash,PILOT_FIXTURES.owner.id]);
  await client.query("COMMIT");return {scriptVersionId,outputHash};
 }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}
const approvedMetadata={title:"G05 exact approved title",description:"G05 exact approved initial description.",tags:["MediaPilot"],chapters:[],categoryId:null};

const keyRing={activeKeyVersion:"v1",keys:{v1:Buffer.alloc(32,71).toString("base64url")}};
const videoId="abc123_DEF-";
const externalChannelId="UC"+"a".repeat(22);
const bytes=Buffer.from("S11-307 simulated external video output; stored bytes are bound by SHA-256.");
const sha=createHash("sha256").update(bytes).digest("hex");
const cipher=new YoutubeAccessTokenCipher(keyRing);

async function reviewed(decision:"APPROVE"|"REJECT"|null="APPROVE",disclosure:"REQUIRED"|"NOT_REQUIRED"|"ABSENT"="NOT_REQUIRED",options:{additional?:boolean;v1?:boolean}={}) {
  const runtime=await createRuntime({additional:options.additional??false,v2:!options.v1});
  const progress=new ProgressS11PrivateWorkflow(new PostgresS11PrivateDagProgressionRepository(pool),
    options.v1?S11_PRIVATE_WORKFLOW_AUTHORITY:S11_UPLOAD_WORKFLOW_AUTHORITY_V2);
  let waiting=false;
  for(let i=0;i<20;i++){
    const queued=await pool.query<{step_key:string}>("SELECT step_key FROM step_runs WHERE workflow_run_id=$1 AND status='QUEUED' ORDER BY created_at,id LIMIT 1",[runtime.workflowRunId]);
    const step=queued.rows[0]?.step_key;if(!step)break;
    assert.equal(await completeQueuedStep(runtime,step),true);
    const state=await progress.execute({workflowRunId:runtime.workflowRunId});
    if(state.workflowStatus==="WAITING_REVIEW"){waiting=true;break;}
  }
  assert.equal(waiting,true);
  const steps=await pool.query<{id:string;step_key:string}>("SELECT id,step_key FROM step_runs WHERE workflow_run_id=$1",[runtime.workflowRunId]);
  const stepId=(key:string)=>steps.rows.find(step=>step.step_key===key)!.id;
  const frozen=passingReviewAuthorities(runtime,{sha256:sha,bytes:bytes.length});
  const productionRun={productionRunId:runtime.productionRunId,workspaceId:runtime.workspaceId,channelProfileId:runtime.channelProfileId,
    storyId:runtime.storyId,formatType:"YOUTUBE_LONG" as const,strategyVersionId,templateVersionId};
  const qualityControlInput={schemaVersion:"create-quality-control-report.v1" as const,productionRun,
    rights:[frozen.rights],editorial:frozen.editorial,technical:frozen.technical};
  const objectKey=`workspaces/${runtime.workspaceId}/production/${runtime.productionRunId}/final.mp4`;
  const artifactId=randomUUID();
  const payload={schemaVersion:"pre-thumbnail-quality-evidence.v1" as const,workspaceId:runtime.workspaceId,productionRunId:runtime.productionRunId,
    workflowRunId:runtime.workflowRunId,stepRunId:stepId("quality.run"),finalMediaIdentity:"final-media.v1:s11-307-fixture",
    finalMediaObjectKey:objectKey,finalMediaSha256:sha,finalMediaBytes:bytes.length,finalMediaManifestHash:"e".repeat(64),
    qualityReport:{verdict:"PASS",proof:"simulated-external-media"},qualityControlInput,
    qualityControlInputHash:qualityControlPolicyAuthorityHash(qualityControlInput)};
  const evidenceHash=createHash("sha256").update(canonicalizeJsonValue(payload)).digest("hex");
  await new PostgresPreThumbnailQualityEvidenceRepository(pool).persist({...payload,evidenceId:"pre-thumbnail-quality-evidence.v1:"+evidenceHash,evidenceHash});
  const selectedProfile=await new PostgresThumbnailPresentationProfileRepository(pool).findForProduction({
    workspaceId:runtime.workspaceId,channelProfileId:runtime.channelProfileId,productionRunId:runtime.productionRunId});
  assert.ok(selectedProfile,"Historical candidate fixture requires its exact pinned presentation profile");
  await new PostgresThumbnailCandidateSetRepository(pool).persist({schemaVersion:"thumbnail-candidate-set.v1",workspaceId:runtime.workspaceId,
    channelProfileId:runtime.channelProfileId,productionRunId:runtime.productionRunId,workflowRunId:runtime.workflowRunId,
    stepRunId:stepId("media.thumbnail"),storyId:runtime.storyId,title:PILOT_FIXTURES.story.title,presentationProfileId:selectedProfile.profileId,
    presentationProfileHash:selectedProfile.contentHash,templateHash:officialThumbnailTemplateV1.contentHash,variants:frozen.candidates});
  const script=(await pool.query<{output_ref:{scriptVersionId:string;outputHash:string}}>("SELECT output_ref FROM step_runs WHERE workflow_run_id=$1 AND step_key='review.script'",[runtime.workflowRunId])).rows[0]!.output_ref;
  // External renderer output is simulated; normal READY constraints remain active.
  await pool.query(`INSERT INTO artifacts
    (id,workspace_id,production_run_id,artifact_type,object_key,mime_type,size_bytes,sha256,duration_ms,metadata,status,created_at,ready_at)
    VALUES ($1,$2,$3,'VIDEO_MASTER',$4,'video/mp4',$5,$6,555000,$7,'READY',now(),now())`,
    [artifactId,runtime.workspaceId,runtime.productionRunId,objectKey,bytes.length,sha,
      {artifactId,generationKey:"render-video.v1:"+sha,scriptVersionId:script.scriptVersionId,
       voiceConfigVersion:"voice-v1",storageArtifactId:"final-media-video-v1",finalMediaIdentity:payload.finalMediaIdentity}]);
  const connection=await new PostgresYoutubeConnectionRepository(pool).createVerified({
    workspaceId:runtime.workspaceId,channelProfileId:runtime.channelProfileId,actorId:PILOT_FIXTURES.owner.id,
    externalChannelId,encryptedAccessToken:cipher.encrypt("mocked-provider-access"),scopes:[
      "https://www.googleapis.com/auth/youtube.readonly","https://www.googleapis.com/auth/youtube.upload","https://www.googleapis.com/auth/youtube.force-ssl"],
    tokenExpiresAt:new Date("2099-10-16T00:00:00.000Z"),verifiedAt:new Date(),
  });
  const baseTarget:S11PrivateUploadTarget={workspaceId:runtime.workspaceId,channelProfileId:runtime.channelProfileId,storyId:runtime.storyId,
    productionRunId:runtime.productionRunId,workflowRunId:runtime.workflowRunId,stepRunId:stepId("platform.upload"),
    platformConnectionId:connection.connectionId,externalChannelId,artifactId,artifactSha256:sha,privacyStatus:"private"};
  if(decision!==null&&disclosure!=="ABSENT"){
    const authorities=new PostgresProductionReviewAuthorityReader(pool),decisions=new PostgresProductionReviewDecisionRepository(pool);
    const renderer=new ProductionObjectStorageThumbnailRenderer(new MemoryStorage());
    for(const candidate of frozen.candidates)await renderer.render(candidate.variant,{workspaceId:runtime.workspaceId,channelProfileId:runtime.channelProfileId});
    const verifier={async verifyAuthority(authority:HumanProductionReviewAuthority){for(const item of authority.candidates.variants)await renderer.verify(item.variant,authority.candidates);}};
    await new SubmitProductionReview(authorities,decisions,verifier).execute({workspaceId:runtime.workspaceId,productionRunId:runtime.productionRunId,
      reviewerId:PILOT_FIXTURES.owner.id,decision,reason:"Explicit human production review in isolated integration fixture.",correlationId:runtime.correlationId,
      ...(decision==="APPROVE"?{selectedVariantId:"thumbnail-b" as const,selectionExplanation:"The human selected the exact approved thumbnail B.",...{syntheticDisclosure:{decision:disclosure,reasons:["Human assessment of the exact simulated final media."],mediaTypes:["VIDEO","AUDIO"],provider:null,model:null,validUntil:null}}}:{}),
      createId:()=>"s11-review-"+runtime.productionRunId});
    const review=await claimQueuedStep(runtime,"review.production");
    const result=await new ReviewProductionStepHandler(authorities,decisions,verifier).execute({stepRun:review,signal:new AbortController().signal});
    assert.equal(await new PostgresStepWorkerRepository(pool).complete({stepRunId:review.id,jobAttemptId:review.jobAttemptId,
      workerId:review.leaseOwner,expectedVersion:review.version,outputRef:result.outputRef}),true);
    await progress.execute({workflowRunId:runtime.workflowRunId});
  }
  const approvalBase={schemaVersion:'youtube-metadata-approval.v1' as const,id:randomUUID(),workspaceId:runtime.workspaceId,
    productionRunId:runtime.productionRunId,storyId:runtime.storyId,scriptVersionId:script.scriptVersionId,scriptOutputHash:script.outputHash,
    approvedBy:PILOT_FIXTURES.owner.id,approvedAt:new Date().toISOString(),metadata:approvedMetadata};
  const approval:YoutubeMetadataApprovalV1={...approvalBase,contentHash:youtubeMetadataApprovalHashV1(approvalBase)};
  if(decision==='APPROVE'&&disclosure!=='ABSENT')await pool.query(`INSERT INTO youtube_metadata_approvals
    (id,workspace_id,production_run_id,story_id,script_version_id,script_output_hash,approved_by,approved_at,content_hash,approval_snapshot)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[approval.id,approval.workspaceId,approval.productionRunId,approval.storyId,
      approval.scriptVersionId,approval.scriptOutputHash,approval.approvedBy,approval.approvedAt,approval.contentHash,approval]);
  const target:S11PrivateUploadTarget|S11UploadTargetV2=options.v1?baseTarget:{...baseTarget,metadataApprovalId:approval.id,
    metadataApprovalHash:approval.contentHash,operationConsent:'UPLOAD_EXACT_APPROVED_VIDEO',nonPrivateAuthorization:false};
  return {runtime,progress,target,objectKey,approval};
}
function admission(target:S11PrivateUploadTarget|S11UploadTargetV2,correlationId:string){
  return {...target,actorId:PILOT_FIXTURES.owner.id,correlationId,occurredAt:new Date()};
}
function engine(objectKey:string,options:{unknown?:boolean;authorizedData?:boolean;privacy?:"private"|"public"|"unlisted";verificationFailures?:number;http?:boolean;disclosure?:boolean|null; omitReadbackDisclosure?:boolean; videoId?:string;expectedPrivacy?:"private"|"unlisted"|"public"}={}) {
  const videoId=options.videoId??"abc123_DEF-";
  let initializes=0,chunks=0,probes=0,verifications=0;
  let provider:YoutubeResumableUploadProvider={
    async initialize(input){initializes++;assert.equal(input.privacyStatus,options.expectedPrivacy??"private");assert.equal(input.title,approvedMetadata.title);assert.equal(input.description,approvedMetadata.description);assert.equal(input.totalBytes,bytes.length);assert.equal(input.containsSyntheticMedia,options.disclosure??false);
      if(options.unknown)throw new YoutubeResumableUploadProviderError({code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN",message:"simulated timeout",retryable:false,resultUnknown:true});
      return {kind:"ACTIVE",sessionUri:"https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=fixture307"};},
    async probe(){probes++;return {kind:"EXPIRED"};},
    async uploadChunk(input){chunks++;const received:Buffer[]=[];for await(const chunk of input.body)received.push(Buffer.from(chunk));
      assert.deepEqual(Buffer.concat(received),bytes);return {kind:"COMPLETED",videoId};},
  };
  if(options.http)provider=new GoogleYoutubeResumableUploadProvider(async(url,init)=>{
    const parsed=new URL(String(url));assert.equal(parsed.origin,"https://www.googleapis.com");
    if(init?.method==="POST"){
      initializes++;assert.equal(parsed.pathname,"/upload/youtube/v3/videos");
      if(options.unknown) throw new StepExecutionError({code:"YOUTUBE_DATA_ACCESS_BLOCKED",classification:"PERMANENT",message:"Simulated failure after HTTP dispatch"});
      const body=JSON.parse(String(init.body));
      assert.deepEqual(body.status,{privacyStatus:options.expectedPrivacy??"private",containsSyntheticMedia:options.disclosure??false});
      assert.deepEqual(body.snippet,{title:approvedMetadata.title,description:approvedMetadata.description});
      return new Response(null,{status:200,headers:{location:"https://www.googleapis.com/upload/youtube/v3/videos?upload_id=simulated-g04"}});
    }
    assert.equal(init?.method,"PUT");chunks++;return Response.json({id:videoId});
  },undefined,options.authorizedData?new PostgresYoutubeAuthorizedDataAccess(pool):undefined);
  const tokens=new PostgresYoutubeAccessTokenEnvelopeReader(pool);
  const transport=new YoutubePrivateResumableUpload(new PostgresYoutubePrivateUploadAuthorityReader(pool),tokens,cipher,
    new YoutubeResumableSessionUriCipher(keyRing),new PostgresYoutubeResumableUploadSessionRepository(pool),provider,{
      async materialize(expected){assert.deepEqual(expected,{objectKey,sha256:sha,totalBytes:bytes.length});
        return {sizeBytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),
          openRange(start,end){return Readable.from([bytes.subarray(start,end+1)]);},async cleanup(){}};},
    });
  const verifier:YoutubePrivateVideoVerifier=options.http?new GoogleYoutubePrivateVideoVerifier(async(url,init)=>{
    verifications++;const parsed=new URL(String(url));assert.equal(parsed.searchParams.get("id"),videoId);
    assert.equal(parsed.searchParams.get("part"),"snippet,status");assert.equal(init?.method,"GET");
    return Response.json({items:[{id:videoId,snippet:{channelId:externalChannelId,title:approvedMetadata.title,description:approvedMetadata.description},status:{privacyStatus:options.expectedPrivacy??"private",...(options.omitReadbackDisclosure ? {} : {containsSyntheticMedia:options.disclosure??false})}}]});
  }):{async verify(){
    if(++verifications <= (options.verificationFailures??0))throw new Error("Simulated external verification outage.");
    return {videoId,channelId:externalChannelId,privacyStatus:options.privacy??options.expectedPrivacy??"private",title:approvedMetadata.title,description:approvedMetadata.description,containsSyntheticMedia:options.disclosure===undefined?false:options.disclosure};}};
  const reconciliation=new YoutubePublicationReconciliation(new PostgresYoutubePublicationAuthorityReader(pool),
    new PostgresPublicationAttemptStore(pool),transport,tokens,cipher,verifier);
  return {reconciliation,transport,counts:()=>({initializes,chunks,probes})};
}
test("a new legally reviewed S11 run remains RUNNING/COMPLETED with upload BLOCKED, then one human GO confirms private upload",async()=>{
  const {runtime,progress,target,objectKey}=await reviewed();
  const blocked=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(blocked.productionStatus,"COMPLETED");assert.equal(blocked.workflowStatus,"RUNNING");assert.equal(blocked.terminal,false);
  assert.equal(blocked.steps.find(step=>step.stepKey==="review.production")?.status,"SUCCEEDED");
  assert.equal(blocked.steps.find(step=>step.stepKey==="platform.upload")?.status,"BLOCKED");assert.deepEqual(blocked.newlyQueuedJobs,[]);
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[target.stepRunId])).rowCount,0);
  assert.equal(await new PostgresYoutubePublicationAuthorityReader(pool).findForPublication({...target,signal:new AbortController().signal}),null);
  const admissions=new PostgresS11PrivateUploadAdmissionRepository(pool),request=admission(target,runtime.correlationId);
  const [first,second]=await Promise.all([admissions.admit(request),admissions.admit({...request,occurredAt:new Date()})]);
  assert.deepEqual(first,second);
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[target.stepRunId])).rowCount,1);
  assert.equal((await pool.query("SELECT id FROM audit_logs WHERE action='YOUTUBE_UPLOAD_V2_AUTHORIZED' AND resource_id=$1",[target.stepRunId])).rowCount,1);
  const upload=engine(objectKey),claimed=await claimQueuedStep(runtime,"platform.upload");
  const result=await new S11PrivateUploadStepHandler(admissions,upload.reconciliation).execute({stepRun:claimed,signal:new AbortController().signal});
  assert.deepEqual(result.outputRef,{status:"COMPLETED",videoId,privacyStatus:"private"});
  const workers=new PostgresStepWorkerRepository(pool);
  assert.equal(await workers.complete({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,workerId:claimed.leaseOwner,
    expectedVersion:claimed.version,outputRef:result.outputRef}),true);
  const terminal=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(terminal.workflowStatus,"SUCCEEDED");assert.equal(terminal.productionStatus,"COMPLETED");assert.equal(terminal.terminal,true);
  assert.deepEqual(await upload.reconciliation.execute({...target,signal:new AbortController().signal}),{status:"COMPLETED",videoId});
  assert.deepEqual(upload.counts(),{initializes:1,chunks:1,probes:0});
  assert.equal((await pool.query("SELECT id FROM publication_attempts WHERE step_run_id=$1 AND status='CONFIRMED' AND confirmed_privacy_status='private'",[target.stepRunId])).rowCount,1);
  await assert.rejects(new ProgressPreS11Workflow(new PostgresDurableDagProgressionRepository(pool)).execute({workflowRunId:runtime.workflowRunId}));
  await assert.rejects(pool.query(`INSERT INTO workflow_runs(id,workspace_id,workflow_definition_id,production_run_id,status,current_stage,correlation_id,started_at)
    VALUES($1,$2,$3,$4,'RUNNING','editorial.ensure_story',$5,now())`,[randomUUID(),runtime.workspaceId,runtime.workflowDefinitionId,runtime.productionRunId,runtime.correlationId]));
  await assert.rejects(pool.query("UPDATE workflow_definitions SET graph='{}' WHERE id=$1",[runtime.workflowDefinitionId]),/cannot be modified/);
});
test("missing or refused human review never admits an upload",async()=>{
  const {runtime,target,progress}=await reviewed(null);
  const admissions=new PostgresS11PrivateUploadAdmissionRepository(pool);
  await assert.rejects(admissions.admit(admission(target,runtime.correlationId)),{code:"S11_UPLOAD_ADMISSION_INVALID"});
  const state=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(state.workflowStatus,"WAITING_REVIEW");assert.equal(state.productionStatus,"READY_FOR_REVIEW");
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[target.stepRunId])).rowCount,0);
});
test("human rejection preserves upload blocking and does not invent successful S11 completion",async()=>{
  const {runtime,target,progress}=await reviewed("REJECT");
  await assert.rejects(new PostgresS11PrivateUploadAdmissionRepository(pool).admit(admission(target,runtime.correlationId)),{code:"S11_UPLOAD_ADMISSION_INVALID"});
  const state=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(state.productionStatus,"REJECTED");assert.equal(state.terminal,false);
  assert.equal(state.steps.find(step=>step.stepKey==="platform.upload")?.status,"BLOCKED");
});
test("foreign identity, absent media, expired OAuth and insufficient scopes fail before admission",{timeout:10_000},async()=>{
  const {runtime,target}=await reviewed();
  const repository=new PostgresS11PrivateUploadAdmissionRepository(pool),input=admission(target,runtime.correlationId);
  for(const forged of [{...input,workspaceId:randomUUID()},{...input,productionRunId:randomUUID()},{...input,workflowRunId:randomUUID()},
    {...input,stepRunId:randomUUID()},{...input,channelProfileId:randomUUID()},{...input,externalChannelId:"UC"+"z".repeat(22)},
    {...input,artifactId:randomUUID()},{...input,artifactSha256:"0".repeat(64)},{...input,actorId:randomUUID()},
    {...input,privacyStatus:"public" as "private"},{...input,privacyStatus:"unlisted" as "private"}])await assert.rejects(repository.admit(forged));
  await pool.query("UPDATE platform_connections SET token_expires_at=$2 WHERE id=$1",[target.platformConnectionId,new Date("2000-01-01T00:00:00.000Z")]);
  await assert.rejects(repository.admit(input),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});
  assert.equal((await pool.query("SELECT status FROM platform_connections WHERE id=$1",[target.platformConnectionId])).rows[0]?.status,"EXPIRED");
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM audit_logs WHERE resource_id=$1 AND action='YOUTUBE_CONNECTION_REAUTH_REQUIRED'",[target.platformConnectionId])).rows[0]?.count,1);
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[target.stepRunId])).rowCount,0);
  await pool.query("UPDATE platform_connections SET status='ACTIVE',token_expires_at=$2,scopes=$3::jsonb WHERE id=$1",[target.platformConnectionId,new Date("2099-01-01T00:00:00.000Z"),'["https://www.googleapis.com/auth/youtube.readonly"]']);
  await assert.rejects(repository.admit(input),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[target.stepRunId])).rowCount,0);
});
test("uncertain external initialization never creates a second videos.insert or a terminal workflow",async()=>{
  const {runtime,target,objectKey,progress}=await reviewed();
  const admissions=new PostgresS11PrivateUploadAdmissionRepository(pool);
  await admissions.admit(admission(target,runtime.correlationId));
  const claimed=await claimQueuedStep(runtime,"platform.upload"),upload=engine(objectKey,{unknown:true});
  const handler=new S11PrivateUploadStepHandler(admissions,upload.reconciliation),request={stepRun:claimed,signal:new AbortController().signal};
  await assert.rejects(handler.execute(request));
  await new PostgresStepWorkerRepository(pool).fail({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,
    workerId:claimed.leaseOwner,expectedVersion:claimed.version,retryable:false,terminalStatus:"BLOCKED",
    errorCode:"YOUTUBE_UPLOAD_RESULT_UNKNOWN",errorDetails:{reason:"Simulated provider ambiguity."}});
  // Existing CLI reconciliation must retain the original admission after a real persisted worker failure.
  assert.ok(await new PostgresYoutubePublicationAuthorityReader(pool).findForPublication({...target,signal:request.signal}));
  await assert.rejects(upload.reconciliation.execute({...target,signal:request.signal}));
  assert.equal((await pool.query("SELECT status FROM step_runs WHERE id=$1",[claimed.id])).rows[0]?.status,"BLOCKED");
  assert.equal(upload.counts().initializes,1);
  const state=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(state.terminal,false);assert.equal(state.workflowStatus,"RUNNING");
  assert.equal((await pool.query("SELECT id FROM publication_attempts WHERE step_run_id=$1",[target.stepRunId])).rowCount,1);
});
test("non-private remote confirmation cannot complete the upload workflow",async()=>{
  const {runtime,target,objectKey,progress}=await reviewed();
  const admissions=new PostgresS11PrivateUploadAdmissionRepository(pool);
  await admissions.admit(admission(target,runtime.correlationId));
  const claimed=await claimQueuedStep(runtime,"platform.upload"),upload=engine(objectKey,{privacy:"unlisted"});
  await assert.rejects(new S11PrivateUploadStepHandler(admissions,upload.reconciliation).execute({stepRun:claimed,signal:new AbortController().signal}));
  const state=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(state.terminal,false);assert.equal(state.workflowStatus,"RUNNING");
  assert.equal((await pool.query("SELECT id FROM publication_attempts WHERE step_run_id=$1 AND status='CONFIRMED'",[target.stepRunId])).rowCount,0);
  assert.equal(upload.counts().initializes,1);
});

test("S11 never extends an existing PRE-S11 run",async()=>{
  const runtime=await createRuntime({preS11:true});
  const before=await pool.query("SELECT id,step_key,status FROM step_runs WHERE workflow_run_id=$1 ORDER BY step_key",[runtime.workflowRunId]);
  assert.equal(before.rowCount,10);
  await assert.rejects(new ProgressS11PrivateWorkflow(new PostgresS11PrivateDagProgressionRepository(pool)).execute({workflowRunId:runtime.workflowRunId}));
  const after=await pool.query("SELECT id,step_key,status FROM step_runs WHERE workflow_run_id=$1 ORDER BY step_key",[runtime.workflowRunId]);
  assert.deepEqual(after.rows,before.rows);assert.equal(after.rows.some(step=>step.step_key==="platform.upload"),false);
});

test("blocking QC failure cannot open review or upload admission",async()=>{
  const runtime=await createRuntime(),progress=new ProgressS11PrivateWorkflow(new PostgresS11PrivateDagProgressionRepository(pool));
  let failed=false;
  for(let i=0;i<20;i++){
    const queued=await pool.query<{step_key:string}>("SELECT step_key FROM step_runs WHERE workflow_run_id=$1 AND status='QUEUED' ORDER BY created_at,id LIMIT 1",[runtime.workflowRunId]);
    const key=queued.rows[0]?.step_key;if(!key)break;
    if(key==="quality.run"){
      const claimed=await claimQueuedStep(runtime,key);
      await new PostgresStepWorkerRepository(pool).fail({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,
        workerId:claimed.leaseOwner,expectedVersion:claimed.version,retryable:false,terminalStatus:"BLOCKED",
        errorCode:"QUALITY_CONTROL_BLOCKING_FAILURE",errorDetails:{reason:"Simulated external quality failure."}});
      failed=true;break;
    }
    await completeQueuedStep(runtime,key);await progress.execute({workflowRunId:runtime.workflowRunId});
  }
  assert.equal(failed,true);
  const state=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(state.terminal,false);assert.equal(state.productionStatus,"RUNNING");
  assert.equal(state.steps.find(step=>step.stepKey==="review.production")?.status,"BLOCKED");
  assert.equal(state.steps.find(step=>step.stepKey==="platform.upload")?.status,"BLOCKED");
  assert.equal((await pool.query(`SELECT job.id FROM job_attempts job JOIN step_runs step ON step.id=job.step_run_id
    WHERE step.workflow_run_id=$1 AND step.step_key='platform.upload'`,[runtime.workflowRunId])).rowCount,0);
});

test("an older human upload wait cannot starve a newer run in a one-run batch",async()=>{
  const older=await reviewed();
  const newer=await createRuntime({additional:true,v2:true});
  await completeQueuedStep(newer,"editorial.ensure_story");
  const repository=new PostgresS11PrivateDagProgressionRepository(pool);
  const ids=await repository.listProgressableWorkflowRunIds({workflowDefinitionId:S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId,batchSize:1});
  assert.deepEqual(ids,[newer.workflowRunId]);
  const result=await new ProgressS11PrivateWorkflow(repository,S11_UPLOAD_WORKFLOW_AUTHORITY_V2).execute({workflowRunId:newer.workflowRunId});
  assert.ok(result.newlyQueuedJobs.length>0);
  const stillWaiting=await older.progress.execute({workflowRunId:older.runtime.workflowRunId});
  assert.equal(stillWaiting.workflowStatus,"RUNNING");
  assert.equal(stillWaiting.steps.find(step=>step.stepKey==="platform.upload")?.status,"BLOCKED");
});

for(const version of [1,2] as const)test("reused render reader accepts exact S11 runtime for both render steps while retaining missing-media guards v"+version,async()=>{
  const runtime=await createRuntime({v2:version===2}),progress=new ProgressS11PrivateWorkflow(new PostgresS11PrivateDagProgressionRepository(pool),version===2?S11_UPLOAD_WORKFLOW_AUTHORITY_V2:S11_PRIVATE_WORKFLOW_AUTHORITY);
  let buildFound=false,videoFound=false;
  for(let i=0;i<20;i++){
    const queued=await pool.query<{step_key:string}>("SELECT step_key FROM step_runs WHERE workflow_run_id=$1 AND status='QUEUED' ORDER BY created_at,id LIMIT 1",[runtime.workflowRunId]);
    const key=queued.rows[0]?.step_key;if(!key)break;
    if(key==="render.build_plan" || key==="render.video"){
      const claimed=await claimQueuedStep(runtime,key);
      let matchedRuntime=false;
      const observed=new Proxy(pool,{get(target,property){
        if(property==="query")return async(text:string,values:unknown[])=>{
          const result:QueryResult=await target.query(text,values);
          if(text.includes("SELECT workflow.id AS workflow_run_id"))matchedRuntime=result.rowCount===1;
          return result;
        };
        const value=Reflect.get(target,property);return typeof value==="function"?value.bind(target):value;
      }}) as Pool;
      const reader=new PostgresRenderPipelineAuthorityReader(observed);
      // The reader must pass real PostgreSQL runtime authority, then refuse absent audio/freeze evidence.
      assert.equal(await (key==="render.build_plan"?reader.findForBuildStep({workflowRunId:runtime.workflowRunId,stepRunId:claimed.id}):
        reader.findForVideoStep({workflowRunId:runtime.workflowRunId,stepRunId:claimed.id})),null);
      assert.equal(matchedRuntime,true);
      if(key==="render.build_plan")buildFound=true;else videoFound=true;
      assert.equal(await new PostgresStepWorkerRepository(pool).complete({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,
        workerId:claimed.leaseOwner,expectedVersion:claimed.version,outputRef:{status:"simulated-external-render"}}),true);
    }else await completeQueuedStep(runtime,key);
    await progress.execute({workflowRunId:runtime.workflowRunId});
    if(videoFound)break;
  }
  assert.equal(buildFound,true);assert.equal(videoFound,true);
});

for(const failureStatus of ["BLOCKED","FAILED"] as const) test(`a persisted ${failureStatus} worker result is reconciled before one human-admitted completion with no second upload`,async()=>{
  const {runtime,target,objectKey,progress}=await reviewed();
  const admissions=new PostgresS11PrivateUploadAdmissionRepository(pool),request=admission(target,runtime.correlationId);
  const original=await admissions.admit(request),claimed=await claimQueuedStep(runtime,"platform.upload");
  const upload=engine(objectKey,{verificationFailures:failureStatus==="BLOCKED"?1:0}),handler=new S11PrivateUploadStepHandler(admissions,upload.reconciliation);
  const competingCli=await pool.connect();
  const lock=JSON.stringify(["youtube-publication.v1",target.workspaceId,target.channelProfileId,target.storyId]);
  try {
    if(failureStatus==="FAILED")await competingCli.query("SELECT pg_advisory_lock(hashtextextended($1,0))",[lock]);
    await assert.rejects(handler.execute({stepRun:claimed,signal:new AbortController().signal}),
      {code:failureStatus==="FAILED"?"YOUTUBE_PUBLICATION_BUSY":"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
    await new PostgresStepWorkerRepository(pool).fail({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,
      workerId:claimed.leaseOwner,expectedVersion:claimed.version,retryable:false,terminalStatus:failureStatus,
      errorCode:failureStatus==="FAILED"?"YOUTUBE_PUBLICATION_BUSY":"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",
      errorDetails:{classification:failureStatus==="FAILED"?"TRANSIENT":"PERMANENT",reason:"External result requires reconciliation."}});
  } finally {
    if(failureStatus==="FAILED")await competingCli.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[lock]);
    competingCli.release();
  }
  // Repeated GO while still UNKNOWN cannot dispatch another job.
  assert.deepEqual(await admissions.admit(request),original);
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[claimed.id])).rowCount,1);
  assert.deepEqual(await upload.reconciliation.execute({...target,signal:new AbortController().signal}),{status:"COMPLETED",videoId});
  assert.deepEqual(upload.counts(),{initializes:1,chunks:1,probes:0});
  assert.equal((await progress.execute({workflowRunId:runtime.workflowRunId})).terminal,false);
  const results=await Promise.all([admissions.admit(request),admissions.admit(request)]);
  assert.deepEqual(results,[original,original]);
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[claimed.id])).rowCount,2);
  assert.equal((await pool.query("SELECT status FROM job_attempts WHERE id=$1",[claimed.jobAttemptId])).rows[0]?.status,"FAILED");
  const completion=await claimQueuedStep(runtime,"platform.upload");
  assert.equal(completion.attemptCount,2);assert.equal(completion.manualRetryCount,1);
  const result=await handler.execute({stepRun:completion,signal:new AbortController().signal});
  assert.equal(await new PostgresStepWorkerRepository(pool).complete({stepRunId:completion.id,jobAttemptId:completion.jobAttemptId,
    workerId:completion.leaseOwner,expectedVersion:completion.version,outputRef:result.outputRef}),true);
  const terminal=await progress.execute({workflowRunId:runtime.workflowRunId});
  assert.equal(terminal.workflowStatus,"SUCCEEDED");assert.equal(terminal.terminal,true);
  assert.deepEqual(upload.counts(),{initializes:1,chunks:1,probes:0});
  assert.deepEqual(await admissions.admit(request),original);
  assert.equal((await pool.query("SELECT id FROM publication_attempts WHERE step_run_id=$1",[claimed.id])).rowCount,1);
  assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[claimed.id])).rowCount,2);
});

for(const disclosure of ["REQUIRED","NOT_REQUIRED"] as const)test("G04 real PG human review, simulated HTTP insert/readback, audited proof and concurrent replay: "+disclosure,async()=>{
 const f=await reviewed("APPROVE",disclosure),admissions=new PostgresS11PrivateUploadAdmissionRepository(pool);
 await admissions.admit(admission(f.target,f.runtime.correlationId));
 const upload=engine(f.objectKey,{http:true,disclosure:disclosure==="REQUIRED"});
 const input={...f.target,signal:new AbortController().signal};
 const first=await upload.reconciliation.execute(input);assert.equal(first.videoId,videoId);
 const results=await Promise.allSettled([upload.reconciliation.execute(input),upload.reconciliation.execute(input)]);
 for(const result of results)if(result.status==="fulfilled")assert.equal(result.value.videoId,videoId);
 else assert.equal((result.reason as {code:string}).code,"YOUTUBE_PUBLICATION_BUSY");
 assert.deepEqual(upload.counts(),{initializes:1,chunks:1,probes:0});
 const proof=await pool.query<{after_summary:{decisionHash:string;containsSyntheticMedia:boolean;productionReviewDecisionId:string}}>(
  "SELECT after_summary FROM audit_logs WHERE workspace_id=$1 AND action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED' AND after_summary->>'videoId'=$2",
  [f.runtime.workspaceId,videoId]);
 const decided=await pool.query<{decision_snapshot:{syntheticDisclosure:{contentHash:string;containsSyntheticMedia:boolean}}}>(
  "SELECT decision_snapshot FROM production_review_decisions WHERE production_run_id=$1",[f.runtime.productionRunId]);
 const d=decided.rows[0]!.decision_snapshot.syntheticDisclosure;
 // The per-test DB contains other synthetic videos with the same fake provider ID; bind exact review.
 const matching=proof.rows.filter(row=>row.after_summary.decisionHash===d.contentHash);
 assert.equal(matching.length,1);assert.equal(matching[0]!.after_summary.containsSyntheticMedia,disclosure==="REQUIRED");
 assert.equal((await pool.query("SELECT id FROM audit_logs WHERE action='SYNTHETIC_DISCLOSURE_DECIDED' AND resource_id=$1",[f.runtime.productionRunId])).rowCount,1);
 await assert.rejects(pool.query("UPDATE production_review_decisions SET decision_snapshot=decision_snapshot-'syntheticDisclosure' WHERE production_run_id=$1",[f.runtime.productionRunId]),/immutable/);
});
test("the upload authority rejects an internal Piper master even after production approval", async () => {
  const { target } = await reviewed();
  const authorityInput = {
    workspaceId: target.workspaceId,
    productionRunId: target.productionRunId,
    platformConnectionId: target.platformConnectionId,
  };
  assert.ok(await new PostgresYoutubePrivateUploadAuthorityReader(pool).findForUpload(authorityInput));

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const production = await client.query<{ kickoff_receipt_id: string }>(
      "SELECT kickoff_receipt_id FROM production_runs WHERE id = $1 AND workspace_id = $2",
      [target.productionRunId, target.workspaceId],
    );
    const kickoffReceiptId = production.rows[0]?.kickoff_receipt_id;
    assert.ok(kickoffReceiptId);
    const commandId = randomUUID();
    const authorizedAt = new Date().toISOString();
    const dossierHash = "a".repeat(64);
    const evidence = {
      schemaVersion: "production-start.v1",
      actorId: PILOT_FIXTURES.owner.id,
      kickoffReceiptId,
      authorizedAt,
      command: {
        commandId,
        maximumMinor: 15,
        currency: "USD",
        editorialDossierContentHash: dossierHash,
        dossierHash,
        sourceDossier: { contentHash: dossierHash },
        voiceQualification: piperSiwisQualificationV1,
      },
    };
    const snapshot = canonicalizeJsonValue(evidence);
    await client.query(`INSERT INTO production_start_authorizations
      (kickoff_receipt_id, command_id, authorized_by, authorized_at, authorization_hash, evidence)
      VALUES ($1, $2, $3, $4, $5, $6::jsonb)`, [
      kickoffReceiptId, commandId, evidence.actorId, authorizedAt,
      createHash("sha256").update(snapshot).digest("hex"), snapshot,
    ]);
    assert.equal(await new PostgresYoutubePrivateUploadAuthorityReader(client).findForUpload(authorityInput), null);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});

test("G04 new S11 APPROVE without disclosure is refused before immutable persistence",async()=>{
 const f=await reviewed("APPROVE","ABSENT");
 const authorities=new PostgresProductionReviewAuthorityReader(pool),decisions=new PostgresProductionReviewDecisionRepository(pool);
 await assert.rejects(new SubmitProductionReview(authorities,decisions).execute({
  workspaceId:f.runtime.workspaceId,productionRunId:f.runtime.productionRunId,reviewerId:PILOT_FIXTURES.owner.id,
  decision:"APPROVE",reason:"Missing disclosure must not freeze review",correlationId:f.runtime.correlationId,
  selectedVariantId:"thumbnail-b",selectionExplanation:"Explicit choice",createId:()=>"missing-disclosure",
 }),{code:"SYNTHETIC_DISCLOSURE_INVALID"});
 assert.equal((await pool.query("SELECT id FROM production_review_decisions WHERE production_run_id=$1",[f.runtime.productionRunId])).rowCount,0);
 const reviewStep=(await pool.query("SELECT id,status FROM step_runs WHERE workflow_run_id=$1 AND step_key='review.production'",[f.runtime.workflowRunId])).rows[0];
 assert.equal(reviewStep.status,"BLOCKED");
 assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[reviewStep.id])).rowCount,0);
 const authority=await new PostgresYoutubePrivateUploadAuthorityReader(pool).findForUpload(f.target);
 assert.equal(authority,null);
 const upload=engine(f.objectKey);
 await assert.rejects(upload.reconciliation.execute({...f.target,signal:new AbortController().signal}));
 assert.deepEqual(upload.counts(),{initializes:0,chunks:0,probes:0});
 assert.equal((await pool.query("SELECT id FROM publication_attempts WHERE step_run_id=$1",[f.target.stepRunId])).rowCount,0);
});
test("G04 unknown disclosure readback preserves ID and never reinitializes",async()=>{
 const f=await reviewed();await new PostgresS11PrivateUploadAdmissionRepository(pool).admit(admission(f.target,f.runtime.correlationId));
 const upload=engine(f.objectKey,{disclosure:null}),input={...f.target,signal:new AbortController().signal};
 await assert.rejects(upload.reconciliation.execute(input));await assert.rejects(upload.reconciliation.execute(input));
 assert.deepEqual(upload.counts(),{initializes:1,chunks:1,probes:0});
 const row=(await pool.query("SELECT status,external_video_id FROM publication_attempts WHERE step_run_id=$1",[f.target.stepRunId])).rows[0];
 assert.equal(row.status,"UNKNOWN");assert.equal(row.external_video_id,videoId);
});

for(const failureStatus of [null,"BLOCKED","FAILED"] as const)test("G04 legacy CONFIRMED without receipt permits readback-only recovery and requires proof for terminal success: "+failureStatus,async()=>{
 const f=await reviewed(),admissions=new PostgresS11PrivateUploadAdmissionRepository(pool);
 await admissions.admit(admission(f.target,f.runtime.correlationId));
 const claimed=await claimQueuedStep(f.runtime,"platform.upload"),upload=engine(f.objectKey);
 const authority=await new PostgresYoutubePublicationAuthorityReader(pool).findForPublication({...f.target,signal:new AbortController().signal});
 assert.ok(authority);
 const store=new PostgresPublicationAttemptStore(pool);
 let attemptId="";
 await store.withExclusive(authority,async repo=>{
  const key=(await import("@mediapilot/application")).publicationUploadKey(authority);
  const reservation=await repo.reserve({authority,stepRunId:f.target.stepRunId,idempotencyKey:key,occurredAt:new Date()});
  attemptId=reservation.attempt.id;
 });
 await upload.transport.execute({...f.target,signal:new AbortController().signal});
 // Model an old successful confirmation using normal trigger-enforced writes; no G04 receipt is fabricated.
 await pool.query("UPDATE publication_attempts SET status='CONFIRMED',confirmed_channel_id=$2,confirmed_privacy_status='private',finished_at=now(),updated_at=now(),version=version+1 WHERE id=$1",[attemptId,externalChannelId]);
 await pool.query("UPDATE publications SET status='PROCESSING',external_video_id=$2,updated_at=now(),version=version+1 WHERE id=(SELECT publication_id FROM publication_attempts WHERE id=$1)",[attemptId,videoId]);
 const workers=new PostgresStepWorkerRepository(pool);
 if(failureStatus===null)await workers.complete({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,workerId:claimed.leaseOwner,expectedVersion:claimed.version,
  outputRef:{status:"COMPLETED",videoId,privacyStatus:"private"}});
 else await workers.fail({stepRunId:claimed.id,jobAttemptId:claimed.jobAttemptId,workerId:claimed.leaseOwner,expectedVersion:claimed.version,
  retryable:false,terminalStatus:failureStatus,errorCode:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",errorDetails:{reason:"Historical crash before G04 readback"}});
 const before=(await pool.query("SELECT * FROM publication_attempts WHERE id=$1",[attemptId])).rows;
 if(failureStatus===null)await assert.rejects(f.progress.execute({workflowRunId:f.runtime.workflowRunId}),{code:"DAG_PROGRESSION_CONFLICT"});
 else assert.equal((await f.progress.execute({workflowRunId:f.runtime.workflowRunId})).terminal,false);
 assert.equal((await pool.query("SELECT status FROM workflow_runs WHERE id=$1",[f.runtime.workflowRunId])).rows[0].status,"RUNNING");
 if(failureStatus===null)await upload.reconciliation.execute({...f.target,signal:new AbortController().signal});
 else {
  // An exact legacy private transport confirmation may be admitted for completion before a G04 receipt exists.
  await admissions.admit(admission(f.target,f.runtime.correlationId));
  const completion=await claimQueuedStep(f.runtime,"platform.upload");
  assert.equal(completion.manualRetryCount,1);
  assert.ok(await new PostgresYoutubePublicationAuthorityReader(pool).findForPublication({...f.target,signal:new AbortController().signal}));
  const result=await new S11PrivateUploadStepHandler(admissions,upload.reconciliation).execute({stepRun:completion,signal:new AbortController().signal});
  await workers.complete({stepRunId:completion.id,jobAttemptId:completion.jobAttemptId,workerId:completion.leaseOwner,expectedVersion:completion.version,outputRef:result.outputRef});
 }
 assert.deepEqual((await pool.query("SELECT * FROM publication_attempts WHERE id=$1",[attemptId])).rows,before);
 assert.equal((await f.progress.execute({workflowRunId:f.runtime.workflowRunId})).terminal,true);
 assert.deepEqual(upload.counts(),{initializes:1,chunks:1,probes:0});
});


// G05 exercises the existing durable engine through the new, exact human authority.
test("G05 0050 empty rollback/re-upgrade preserves historical data and exact prior migration ledger",async()=>{
 await seedPilotProfile({connectionString:requiredDatabaseUrl});
 const before=(await pool.query("SELECT to_jsonb(w) AS row FROM workspaces w ORDER BY id")).rows;
 const ledger=(await pool.query("SELECT name,checksum FROM schema_migrations WHERE name<'0050' ORDER BY name")).rows;
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0057_production_start_successors");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0056_thumbnail_profile_versions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0055_explicit_production_start");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0054_editorial_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0053_editorial_review_decisions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0052_editorial_dossiers");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0051_google_readiness_budget");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0050_youtube_approved_upload_v2");
 assert.deepEqual((await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"})).applied,["0050_youtube_approved_upload_v2", "0051_google_readiness_budget", "0052_editorial_dossiers", "0053_editorial_review_decisions", "0054_editorial_browser_auth", "0055_explicit_production_start", "0056_thumbnail_profile_versions", "0057_production_start_successors", "0058_editorial_dossier_revisions", "0059_youtube_oauth_audit_expiry", "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
 assert.deepEqual((await pool.query("SELECT to_jsonb(w) AS row FROM workspaces w ORDER BY id")).rows,before);
 assert.deepEqual((await pool.query("SELECT name,checksum FROM schema_migrations WHERE name<'0050' ORDER BY name")).rows,ledger);
});
test("G05 missing exact metadata approval, operation consent, non-private GO or prior private pilot fails before dispatch",async()=>{
 const f=await reviewed(),repository=new PostgresS11PrivateUploadAdmissionRepository(pool),input=admission(f.target,f.runtime.correlationId);
 const forged=[
  {...input,metadataApprovalId:randomUUID()},{...input,metadataApprovalHash:"0".repeat(64)},
  {...input,occurredAt:new Date(Date.parse(f.approval.approvedAt)-1)},
  {...input,operationConsent:undefined},{...input,operationConsent:"APPROVE"},
  {...input,privacyStatus:"public",nonPrivateAuthorization:false},{...input,privacyStatus:"unlisted",nonPrivateAuthorization:true},
  {...input,privacyStatus:"public",nonPrivateAuthorization:true},{...input,nonPrivateAuthorization:true}
 ];
 for(const request of forged)await assert.rejects(repository.admit(request as Parameters<typeof repository.admit>[0]));
 assert.equal((await pool.query("SELECT id FROM job_attempts WHERE step_run_id=$1",[f.target.stepRunId])).rowCount,0);
 assert.equal((await pool.query("SELECT id FROM publication_attempts")).rowCount,0);
});
for(const privacyStatus of ["private","unlisted","public"] as const)test("G05 exact approved initial insert and readback: "+privacyStatus,async()=>{
 const repository=new PostgresS11PrivateUploadAdmissionRepository(pool);
 let f=await reviewed();
 if(privacyStatus!=="private"){
  await repository.admit(admission(f.target,f.runtime.correlationId));
  await engine(f.objectKey).reconciliation.execute({...f.target,signal:new AbortController().signal});
  f=await reviewed("APPROVE","NOT_REQUIRED",{additional:true});
 }
 const target={...f.target,privacyStatus,nonPrivateAuthorization:privacyStatus!=="private"} as S11UploadTargetV2;
 const receipt=await repository.admit(admission(target,f.runtime.correlationId));
 assert.equal(receipt.schemaVersion,"s11-upload-authorization.v2");
 const upload=engine(f.objectKey,{expectedPrivacy:privacyStatus,videoId:privacyStatus==="private"?videoId:"def456_GHI-"});
 const result=await upload.reconciliation.execute({...target,signal:new AbortController().signal});
 assert.equal(result.status,"COMPLETED");
 assert.deepEqual(upload.counts(),{initializes:1,chunks:1,probes:0});
 const publication=(await pool.query("SELECT title,description,privacy_status,upload_contract_version,metadata_approval_id FROM publications WHERE production_run_id=$1",[f.runtime.productionRunId])).rows[0];
 assert.deepEqual(publication,{title:approvedMetadata.title,description:approvedMetadata.description,privacy_status:privacyStatus.toUpperCase(),upload_contract_version:2,metadata_approval_id:f.approval.id});
 assert.equal((await pool.query("SELECT confirmed_privacy_status FROM publication_attempts WHERE step_run_id=$1",[target.stepRunId])).rows[0]?.confirmed_privacy_status,privacyStatus);
 await assert.rejects(pool.query("UPDATE publications SET metadata_approval_id=$2 WHERE production_run_id=$1",[f.runtime.productionRunId,randomUUID()]));
 await assert.rejects(pool.query("UPDATE youtube_resumable_upload_sessions SET upload_metadata_hash=$2,version=version+1 WHERE step_run_id=$1",[target.stepRunId,"0".repeat(64)]));
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0079_academy_isolated_business_demo");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0078_academy_collective_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0077_academy_audiovisual_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0076_academy_vps_attestation_provider");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0075_academy_official_exam_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0074_academy_codex_verified_admission");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0069_specialist_workflow_scope");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0068_supertonic_f1_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063z_piper_internal_voice_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0063_channel_private_test_receipts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0061_channel_provisioning_drafts");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0060_cockpit_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0059_youtube_oauth_audit_expiry");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0058_editorial_dossier_revisions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0057_production_start_successors");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0056_thumbnail_profile_versions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0055_explicit_production_start");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0054_editorial_browser_auth");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0053_editorial_review_decisions");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0052_editorial_dossiers");
 assert.equal((await runMigrations({connectionString:requiredDatabaseUrl,direction:"down"})).rolledBack,"0051_google_readiness_budget");
 try {
  await assert.rejects(runMigrations({connectionString:requiredDatabaseUrl,direction:"down"}),/durable v2 authority prevents downgrade/);
  assert.equal((await pool.query("SELECT name FROM schema_migrations WHERE name='0050_youtube_approved_upload_v2'")).rowCount,1);
 } finally {await runMigrations({connectionString:requiredDatabaseUrl,direction:"up"});}
});
test("G05 changed metadata or visibility cannot create another initialization after UNKNOWN",async()=>{
 const f=await reviewed(),repository=new PostgresS11PrivateUploadAdmissionRepository(pool),input=admission(f.target,f.runtime.correlationId);
 await repository.admit(input);
 const upload=engine(f.objectKey,{unknown:true});
 await assert.rejects(upload.reconciliation.execute({...f.target,signal:new AbortController().signal}));
 for(const request of [{...input,metadataApprovalHash:"0".repeat(64)},{...input,metadataApprovalId:randomUUID()},
  {...input,privacyStatus:"public",nonPrivateAuthorization:true}])
  await assert.rejects(repository.admit(request as Parameters<typeof repository.admit>[0]));
 await assert.rejects(upload.reconciliation.execute({...f.target,signal:new AbortController().signal}));
 assert.equal(upload.counts().initializes,1);
 assert.equal((await pool.query("SELECT id FROM publication_attempts WHERE step_run_id=$1",[f.target.stepRunId])).rowCount,1);
 assert.equal((await pool.query("SELECT id FROM youtube_resumable_upload_sessions WHERE step_run_id=$1",[f.target.stepRunId])).rowCount,1);
});
test("G05 v2 admission remains inside the existing G03 erasure and audit fences",async()=>{
 const f=await reviewed(),repository=new PostgresS11PrivateUploadAdmissionRepository(pool);
 await repository.admit(admission(f.target,f.runtime.correlationId));
 const upload=engine(f.objectKey);
 await upload.reconciliation.execute({...f.target,signal:new AbortController().signal});
 await pool.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_WITHDRAWAL',clock_timestamp())",
  [f.target.workspaceId,f.target.channelProfileId,f.target.platformConnectionId,PILOT_FIXTURES.owner.id]);
 await assert.rejects(upload.reconciliation.execute({...f.target,signal:new AbortController().signal}));
 await assert.rejects(repository.admit(admission(f.target,f.runtime.correlationId)));
 assert.equal(upload.counts().initializes,1);
 const privacy=new PostgresYoutubeDataPrivacyRepository(pool);
 // Simulated revocation has an uncertain external result; retain the normal G03 outcome/audit gate.
 assert.equal(await privacy.recordRevocation(f.target,"UNKNOWN"),"UNKNOWN");
 await privacy.erase(f.target);
 const erased=(await pool.query("SELECT input_ref,google_data_erased_at FROM step_runs WHERE id=$1",[f.target.stepRunId])).rows[0];
 assert.equal(erased.input_ref,null);assert.ok(erased.google_data_erased_at);
 const publication=(await pool.query("SELECT metadata_approval_id,external_channel_id,external_video_id,google_data_erased_at FROM publications WHERE production_run_id=$1",[f.runtime.productionRunId])).rows[0];
 assert.equal(publication.metadata_approval_id,f.approval.id);assert.equal(publication.external_channel_id,null);assert.equal(publication.external_video_id,null);assert.ok(publication.google_data_erased_at);
 const session=(await pool.query("SELECT upload_metadata_hash,external_video_id,google_data_erased_at FROM youtube_resumable_upload_sessions WHERE step_run_id=$1",[f.target.stepRunId])).rows[0];
 assert.match(session.upload_metadata_hash,/^[0-9a-f]{64}$/);assert.equal(session.external_video_id,null);assert.ok(session.google_data_erased_at);
 await assert.rejects(pool.query("UPDATE step_runs SET input_ref=$2 WHERE id=$1",[f.target.stepRunId,{s11PrivateUploadAuthorization:{schemaVersion:"s11-upload-authorization.v2",platformConnectionId:f.target.platformConnectionId}}]));
});
test("G05 historical private v1 receipt and completed session reconcile without a new insert",async()=>{
 const f=await reviewed("APPROVE","NOT_REQUIRED",{v1:true}),repository=new PostgresS11PrivateUploadAdmissionRepository(pool);
 const authorization=await repository.admit(admission(f.target,f.runtime.correlationId));
 assert.equal(authorization.schemaVersion,"s11-private-upload-authorization.v1");assert.equal(Object.keys(authorization).length,17);
 const sessions=new PostgresYoutubeResumableUploadSessionRepository(pool),at=new Date();
 const reserved=await sessions.reserve({...f.target,objectKey:f.objectKey,totalBytes:bytes.length,occurredAt:at});
 const active=await sessions.activate({sessionId:reserved.session.id,expectedVersion:reserved.session.version,
  encryptedSessionUri:new YoutubeResumableSessionUriCipher(keyRing).encrypt("https://www.googleapis.com/upload/youtube/v3/videos?upload_id=historical-private"),occurredAt:at});
 await sessions.complete({sessionId:active.id,expectedVersion:active.version,externalVideoId:videoId,occurredAt:at});
 const upload=engine(f.objectKey);
 assert.deepEqual(await upload.reconciliation.execute({...f.target,signal:new AbortController().signal}),{status:"COMPLETED",videoId});
 assert.deepEqual(upload.counts(),{initializes:0,chunks:0,probes:0});
 const pub=(await pool.query("SELECT upload_contract_version,metadata_approval_id,privacy_status,title,description FROM publications WHERE production_run_id=$1",[f.runtime.productionRunId])).rows[0];
 assert.deepEqual(pub,{upload_contract_version:1,metadata_approval_id:null,privacy_status:"PRIVATE",title:PILOT_FIXTURES.story.title,description:""});
 await assert.rejects(repository.admit({...admission(f.target,f.runtime.correlationId),privacyStatus:"public"} as Parameters<typeof repository.admit>[0]));
 assert.deepEqual(await repository.authorizeExecution({workflowRunId:f.runtime.workflowRunId,stepRunId:f.target.stepRunId}),authorization);
});

test("G05 transport metadata hash uses only immutable internal approval authority and chosen visibility",async()=>{
 const approvalId=randomUUID(),contentHash="a".repeat(64);
 for(const privacyStatus of ["private","unlisted","public"] as const){
  const metadata={schemaVersion:"youtube-approved-upload.v2" as const,approvalId,contentHash,title:"Approved title",description:"Approved description",privacyStatus};
  const row=(await pool.query<{hash:string}>("SELECT youtube_approved_upload_metadata_hash($1,$2,$3) AS hash",[approvalId,contentHash,privacyStatus])).rows[0];
  assert.equal(row?.hash,youtubeUploadMetadataHash(metadata));
 }
});

test("G03 expires exact historical OAuth traces without revocation or replaying an unknown upload", async () => {
  const migration = "0059_youtube_oauth_audit_expiry";
  const { runtime, target, objectKey } = await reviewed();
  const repository = new PostgresS11PrivateUploadAdmissionRepository(pool);
  const authorization = await repository.admit(admission(target, runtime.correlationId));
  const command = { ...target, signal: new AbortController().signal };
  const auditIds = [randomUUID(), randomUUID(), randomUUID()];
  await pool.query(`
    INSERT INTO audit_logs
      (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,before_summary,after_summary,created_at)
    VALUES
      ($1,$4,'USER',$5,'YOUTUBE_CHANNEL_CONNECTION_VERIFIED','PLATFORM_CONNECTION',$6,NULL,$7,now()-interval '721 hours'),
      ($2,$4,'USER',$5,'YOUTUBE_CHANNEL_METADATA_SCOPE_UPGRADED','PLATFORM_CONNECTION',$6,$7,$7,now()-interval '730 hours'),
      ($3,$4,'USER',$5,'YOUTUBE_CHANNEL_CONNECTION_REAUTHENTICATED','PLATFORM_CONNECTION',$6,NULL,$7,now())
  `, [...auditIds, target.workspaceId, authorization.authorizedBy, target.platformConnectionId, {
    externalChannelId: target.externalChannelId, tokenExpiresAt: new Date().toISOString(),
  }]);
  const scope = [target.workspaceId, target.channelProfileId, target.platformConnectionId];
  const access = new PostgresYoutubeAuthorizedDataAccess(pool);
  const readAudit = async () => (await pool.query(
    "SELECT to_jsonb(a) AS row FROM audit_logs a WHERE a.id=ANY($1::uuid[]) ORDER BY a.id", [auditIds],
  )).rows;
  const identity = async () => (await pool.query(
    "SELECT to_jsonb(a)-ARRAY['before_summary','after_summary'] AS row FROM audit_logs a WHERE a.id=ANY($1::uuid[]) ORDER BY a.id", [auditIds],
  )).rows;
  const beforeAudits = await readAudit();
  const beforeIdentity = await identity();

  // Reproduce the original policy with unchanged, already-admitted S11 data.
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0063_channel_private_test_receipts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0060_cockpit_browser_auth");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, migration);
  const upload = engine(objectKey, { http: true, authorizedData: true });
  await assert.rejects(upload.reconciliation.execute(command), { code: "YOUTUBE_UPLOAD_RESULT_UNKNOWN" });
  assert.deepEqual(upload.counts(), { initializes: 0, chunks: 0, probes: 0 });
  assert.deepEqual((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "up" })).applied, [migration, "0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
  await assert.rejects(access.withAccess(target, async () => true), { code: "YOUTUBE_DATA_ACCESS_BLOCKED" });

  const state = async () => (await pool.query(`
    SELECT to_jsonb(c) AS connection,to_jsonb(s) AS step,
      (SELECT to_jsonb(a) FROM publication_attempts a WHERE a.step_run_id=s.id) AS attempt,
      (SELECT to_jsonb(r) FROM youtube_resumable_upload_sessions r WHERE r.step_run_id=s.id) AS transport,
      (SELECT to_jsonb(a) FROM audit_logs a WHERE a.action='YOUTUBE_UPLOAD_V2_AUTHORIZED' AND a.resource_id=s.id::text) AS admission
    FROM platform_connections c CROSS JOIN step_runs s WHERE c.id=$1 AND s.id=$2
  `, [target.platformConnectionId, target.stepRunId])).rows[0];
  const sealed = await state();
  assert.equal(sealed.connection.status, "ACTIVE");
  assert.equal(sealed.attempt.status, "UNKNOWN");
  assert.equal(sealed.transport.status, "RESULT_UNKNOWN");
  assert.equal(sealed.transport.session_uri_ciphertext, null);
  assert.equal(sealed.transport.next_byte_offset, 0);
  assert.equal(sealed.transport.external_video_id, null);
  assert.deepEqual(sealed.admission.after_summary, authorization);

  const expire = async (traceId: string, scopeValues = scope, actorId = authorization.authorizedBy) =>
    (await pool.query<{ receipt: string }>(
      "SELECT expire_youtube_oauth_audit_trace($1,$2,$3,$4,$5) AS receipt",
      [...scopeValues, traceId, actorId],
    )).rows[0]!.receipt;
  await assert.rejects(expire(auditIds[0]!, scope, randomUUID()), /G03 OAuth audit expiry requires an active OWNER/);
  await assert.rejects(expire(auditIds[0]!, [scope[0]!, scope[1]!, randomUUID()]), /G03 OAuth audit expiry scope is invalid/);
  await assert.rejects(expire(auditIds[2]!), /G03 OAuth audit is outside the expiry scope/);
  await assert.rejects(expire(sealed.admission.id), /G03 OAuth audit is outside the expiry scope/);
  assert.deepEqual(await readAudit(), beforeAudits);

  const first = await expire(auditIds[0]!);
  await assert.rejects(access.withAccess(target, async () => true), { code: "YOUTUBE_DATA_ACCESS_BLOCKED" });
  const second = await expire(auditIds[1]!);
  assert.equal(await expire(auditIds[0]!), first);
  assert.notEqual(first, second);
  assert.equal(await access.withAccess(target, async () => true), true);

  const after = await readAudit();
  assert.deepEqual(await identity(), beforeIdentity);
  assert.deepEqual(after.find(({ row }) => row.id === auditIds[2]), beforeAudits.find(({ row }) => row.id === auditIds[2]));
  for (const [index, receipt] of [first, second].entries()) {
    const redacted = after.find(({ row }) => row.id === auditIds[index])!.row;
    assert.equal(redacted.before_summary, null);
    assert.deepEqual(redacted.after_summary, { googleDataExpired: true, expiryReceiptId: receipt });
  }
  const proofs = (await pool.query(
    "SELECT id,actor_id,resource_id,after_summary FROM audit_logs WHERE action='YOUTUBE_OAUTH_AUDIT_TRACE_EXPIRED' AND resource_id=ANY($1::text[]) ORDER BY resource_id",
    [auditIds.slice(0, 2)],
  )).rows;
  assert.deepEqual(proofs, [
    { id: first, actor_id: authorization.authorizedBy, resource_id: auditIds[0], after_summary: { platformConnectionId: target.platformConnectionId } },
    { id: second, actor_id: authorization.authorizedBy, resource_id: auditIds[1], after_summary: { platformConnectionId: target.platformConnectionId } },
  ].sort((left, right) => left.resource_id!.localeCompare(right.resource_id!)));
  assert.equal((await pool.query(
    "SELECT count(*)::int AS n FROM youtube_data_erasure_requests WHERE platform_connection_id=$1", [target.platformConnectionId],
  )).rows[0].n, 0);
  assert.deepEqual(await state(), sealed);

  await assert.rejects(upload.reconciliation.execute(command), { code: "YOUTUBE_UPLOAD_RESULT_UNKNOWN" });
  assert.deepEqual(upload.counts(), { initializes: 0, chunks: 0, probes: 0 });
  assert.equal((await state()).transport.id, sealed.transport.id);
  assert.equal((await state()).attempt.id, sealed.attempt.id);
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0079_academy_isolated_business_demo");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0078_academy_collective_exam_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0077_academy_audiovisual_exam_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0076_academy_vps_attestation_provider");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0075_academy_official_exam_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0074_academy_codex_verified_admission");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0069_specialist_workflow_scope");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0068_supertonic_f1_voice_receipts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0063z_piper_internal_voice_receipts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0063_channel_private_test_receipts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0061_channel_provisioning_drafts");
  assert.equal((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" })).rolledBack, "0060_cockpit_browser_auth");
  await assert.rejects(runMigrations({ connectionString: requiredDatabaseUrl, direction: "down" }), /G03 OAuth audit expiry receipts prevent rollback/);
  assert.deepEqual((await runMigrations({ connectionString: requiredDatabaseUrl, direction: "up" })).applied, ["0060_cockpit_browser_auth", "0061_channel_provisioning_drafts", "0063_channel_private_test_receipts", "0063z_piper_internal_voice_receipts", "0068_supertonic_f1_voice_receipts", "0069_specialist_workflow_scope", "0074_academy_codex_verified_admission", "0075_academy_official_exam_admission", "0076_academy_vps_attestation_provider", "0077_academy_audiovisual_exam_admission", "0078_academy_collective_exam_admission", "0079_academy_isolated_business_demo"]);
});

test("explicit recovery consumes a proven pre-dispatch refusal once under concurrent delivery", async () => {
  const { runtime, target, objectKey } = await reviewed();
  await new PostgresS11PrivateUploadAdmissionRepository(pool).admit(admission(target, runtime.correlationId));
  const trace = randomUUID();
  await pool.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,created_at)
    VALUES ($1,$2,'USER',$3,'YOUTUBE_CHANNEL_CONNECTION_VERIFIED','PLATFORM_CONNECTION',$4,now()-interval '721 hours')`,
    [trace, target.workspaceId, PILOT_FIXTURES.owner.id, target.platformConnectionId]);
  const upload = engine(objectKey, { http: true, authorizedData: true });
  const command = { ...target, signal: new AbortController().signal };
  const recover = { ...command, recoverUndispatchedInitialization: true as const };
  await assert.rejects(upload.reconciliation.execute(command), {code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  assert.equal(upload.counts().initializes, 0);
  const receipts = async (action: string) => (await pool.query(
    `SELECT a.id FROM audit_logs a JOIN youtube_resumable_upload_sessions s ON s.id::text=a.resource_id
      WHERE a.workspace_id=$1 AND s.step_run_id=$2 AND a.action=$3`, [target.workspaceId, target.stepRunId, action])).rowCount;
  assert.equal(await receipts("YOUTUBE_UPLOAD_INIT_NOT_DISPATCHED"), 1, "A local G03 rejection must record positive dispatch evidence");
  await assert.rejects(upload.reconciliation.execute(recover), {code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  assert.equal(await receipts("YOUTUBE_UPLOAD_INIT_RECONCILED"), 0);
  await pool.query("SELECT expire_youtube_oauth_audit_trace($1,$2,$3,$4,$5)",
    [target.workspaceId,target.channelProfileId,target.platformConnectionId,trace,PILOT_FIXTURES.owner.id]);
  await assert.rejects(upload.reconciliation.execute(command), {code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  const outcomes = await Promise.allSettled([upload.reconciliation.execute(recover), upload.reconciliation.execute(recover)]);
  assert.ok(outcomes.some(outcome => outcome.status === "fulfilled" && outcome.value.videoId === videoId));
  for (const outcome of outcomes) if (outcome.status === "rejected") assert.equal(outcome.reason.code, "YOUTUBE_PUBLICATION_BUSY");
  assert.equal((await upload.reconciliation.execute(recover)).videoId, videoId);
  assert.deepEqual(upload.counts(), {initializes:1,chunks:1,probes:0});
  assert.equal(await receipts("YOUTUBE_UPLOAD_INIT_RECONCILED"), 1);
  const attempts = await pool.query("SELECT status FROM publication_attempts WHERE step_run_id=$1", [target.stepRunId]);
  assert.deepEqual(attempts.rows, [{status:"CONFIRMED"}]);
});

test("lost initialization response cannot authorize another POST even when it reports a G03 error", async () => {
  const {runtime,target,objectKey} = await reviewed();
  await new PostgresS11PrivateUploadAdmissionRepository(pool).admit(admission(target,runtime.correlationId));
  const upload = engine(objectKey,{http:true,authorizedData:true,unknown:true});
  const command = {...target,signal:new AbortController().signal};
  await assert.rejects(upload.reconciliation.execute(command), {code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  assert.deepEqual(upload.counts(),{initializes:1,chunks:0,probes:0});
  const recover = {...command,recoverUndispatchedInitialization:true as const};
  await assert.rejects(upload.reconciliation.execute(recover), {code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  await assert.rejects(upload.reconciliation.execute(recover), {code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  assert.deepEqual(upload.counts(),{initializes:1,chunks:0,probes:0});
  const rows = await pool.query(`SELECT a.id FROM audit_logs a JOIN youtube_resumable_upload_sessions s ON s.id::text=a.resource_id
    WHERE s.step_run_id=$1 AND a.action IN ('YOUTUBE_UPLOAD_INIT_NOT_DISPATCHED','YOUTUBE_UPLOAD_INIT_RECONCILED')`,[target.stepRunId]);
  assert.equal(rows.rowCount,0);
});

test("a crash after the reconciled dispatch leaves its single claim spent", async () => {
  const {runtime,target,objectKey}=await reviewed();
  await new PostgresS11PrivateUploadAdmissionRepository(pool).admit(admission(target,runtime.correlationId));
  const trace=randomUUID();
  await pool.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,created_at)
    VALUES ($1,$2,'USER',$3,'YOUTUBE_CHANNEL_CONNECTION_VERIFIED','PLATFORM_CONNECTION',$4,now()-interval '721 hours')`,
    [trace,target.workspaceId,PILOT_FIXTURES.owner.id,target.platformConnectionId]);
  const original=engine(objectKey,{http:true,authorizedData:true});
  const command={...target,signal:new AbortController().signal};
  await assert.rejects(original.reconciliation.execute(command),{code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  assert.equal(original.counts().initializes,0);
  await pool.query("SELECT expire_youtube_oauth_audit_trace($1,$2,$3,$4,$5)",
    [target.workspaceId,target.channelProfileId,target.platformConnectionId,trace,PILOT_FIXTURES.owner.id]);
  const losingReply=engine(objectKey,{http:true,authorizedData:true,unknown:true});
  const recovery={...command,recoverUndispatchedInitialization:true as const};
  await assert.rejects(losingReply.reconciliation.execute(recovery),{code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  await assert.rejects(losingReply.reconciliation.execute(recovery),{code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  assert.equal(losingReply.counts().initializes,1);
  const evidence=await pool.query(`SELECT a.action FROM audit_logs a JOIN youtube_resumable_upload_sessions s ON s.id::text=a.resource_id
    WHERE s.step_run_id=$1 AND a.action IN ('YOUTUBE_UPLOAD_INIT_NOT_DISPATCHED','YOUTUBE_UPLOAD_INIT_RECONCILED') ORDER BY a.action`,[target.stepRunId]);
  assert.deepEqual(evidence.rows.map(row=>row.action),["YOUTUBE_UPLOAD_INIT_NOT_DISPATCHED","YOUTUBE_UPLOAD_INIT_RECONCILED"]);
});

test("recovery mode cannot create an attempt or a transport from an unused admission", async () => {
  const {runtime,target,objectKey}=await reviewed();
  await new PostgresS11PrivateUploadAdmissionRepository(pool).admit(admission(target,runtime.correlationId));
  const upload=engine(objectKey,{http:true,authorizedData:true});
  await assert.rejects(upload.reconciliation.execute({...target,signal:new AbortController().signal,recoverUndispatchedInitialization:true}));
  const attempts=await pool.query("SELECT id FROM publication_attempts WHERE step_run_id=$1",[target.stepRunId]);
  const transports=await pool.query("SELECT id FROM youtube_resumable_upload_sessions WHERE step_run_id=$1",[target.stepRunId]);
  assert.equal(attempts.rowCount,0);
  assert.equal(transports.rowCount,0);
  assert.deepEqual(upload.counts(),{initializes:0,chunks:0,probes:0});
});

test("G04 Studio attestation is exact, G03-protected, idempotent and cannot override a contradiction",async()=>{
  const f=await reviewed("APPROVE","REQUIRED");
  await new PostgresS11PrivateUploadAdmissionRepository(pool).admit(admission(f.target,f.runtime.correlationId));
  const first=engine(f.objectKey,{http:true,disclosure:true,omitReadbackDisclosure:true});
  const input={...f.target,signal:new AbortController().signal};
  await assert.rejects(first.reconciliation.execute(input),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
  assert.deepEqual(first.counts(),{initializes:1,chunks:1,probes:0});
  const store=new PostgresPublicationAttemptStore(pool);
  const request={...f.target,videoId,containsSyntheticMedia:true,actorId:PILOT_FIXTURES.owner.id,correlationId:f.runtime.correlationId};
  await assert.rejects(store.attestStudioDisclosure({...request,videoId:"xyz123_DEF-"}),{code:"YOUTUBE_PUBLICATION_IDENTITY_CONFLICT"});
  await assert.rejects(store.attestStudioDisclosure({...request,actorId:randomUUID()}),{code:"YOUTUBE_PUBLICATION_IDENTITY_CONFLICT"});
  const trace=randomUUID();
  await pool.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,created_at)
    VALUES ($1,$2,'USER',$3,'YOUTUBE_CHANNEL_CONNECTION_VERIFIED','PLATFORM_CONNECTION',$4,now()-interval '721 hours')`,
    [trace,f.target.workspaceId,PILOT_FIXTURES.owner.id,f.target.platformConnectionId]);
  await assert.rejects(store.attestStudioDisclosure(request),{code:"YOUTUBE_PUBLICATION_IDENTITY_CONFLICT"});
  await pool.query("SELECT expire_youtube_oauth_audit_trace($1,$2,$3,$4,$5)",
    [f.target.workspaceId,f.target.channelProfileId,f.target.platformConnectionId,trace,PILOT_FIXTURES.owner.id]);
  const receipt=await store.attestStudioDisclosure(request);
  assert.deepEqual(await store.attestStudioDisclosure(request),receipt);
  const contradiction=engine(f.objectKey,{http:true,disclosure:false});
  await assert.rejects(contradiction.reconciliation.execute(input),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
  assert.equal((await pool.query("SELECT status FROM publication_attempts WHERE step_run_id=$1",[f.target.stepRunId])).rows[0]?.status,"UNKNOWN");
  assert.deepEqual(await first.reconciliation.execute(input),{status:"COMPLETED",videoId});
  assert.deepEqual(first.counts(),{initializes:1,chunks:1,probes:0});
  assert.deepEqual(contradiction.counts(),{initializes:0,chunks:0,probes:0});
  const proof=await pool.query(`SELECT audit.after_summary AS proof FROM audit_logs audit JOIN publication_attempts attempt
    ON attempt.id::text=audit.resource_id WHERE attempt.step_run_id=$1 AND audit.action='YOUTUBE_SYNTHETIC_DISCLOSURE_VERIFIED'`,[f.target.stepRunId]);
  assert.equal(proof.rows[0]?.proof.studioAttestationId,receipt.receiptId);
  assert.equal(proof.rows[0]?.proof.disclosureSource,"YOUTUBE_STUDIO_OWNER_ATTESTATION");
  assert.equal(proof.rows[0]?.proof.apiContainsSyntheticMedia,null);
  assert.equal(proof.rows[0]?.proof.containsSyntheticMedia,true);
});
