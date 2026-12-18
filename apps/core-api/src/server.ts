import { PostgresProductionStartRepository } from "@mediapilot/db";
import { PostgresEditorialReviewRepository } from "@mediapilot/db";
import { PostgresChannelProvisioningRepository, PostgresChannelPrivateTestRepository, PostgresCockpitRepository, PostgresEditorialBrowserAuthRepository } from "@mediapilot/db";
import { loadCockpitBrowserAuthConfig, loadEditorialBrowserAuthConfig } from "./security/editorial-browser-auth-config.js";
import { EditorialBrowserAuth } from "./security/editorial-browser-auth.js";
import { GithubOwnerIdentity } from "./security/github-owner-identity.js";
import { readFile } from "node:fs/promises";
import { PostgresGoogleLegalGate } from "@mediapilot/db";
import { parseApprovedGoogleLegalNotice } from "@mediapilot/application";
import { PostgresEditorialDossierRepository, PostgresEditorialRuntimeAuthorityReader, PostgresStrategyVersionRepository, PostgresTemplateVersionAuthorityRepository, PostgresStoryContextRepository } from "@mediapilot/db";
import { ResolveApprovedStoryAuthorities, BuildCanonicalEditorialScriptContext, BuildStoryPromptContext, ConservativeUtf8TokenEstimator } from "@mediapilot/application";
import { createConfiguredYoutubeQuotaMeter } from "@mediapilot/db";
import { PostgresScientificPilotFinalMuxContinuationRepository } from "@mediapilot/db";
import { PostgresPublicationAttemptStore, PostgresS11PrivateUploadAdmissionRepository } from "@mediapilot/db";
import {
  PostgresStoryRepository,
  PostgresRenderVarietyRecoveryRepository,
  PostgresRenderVideoRecoveryRepository,
  PostgresEditorialProvisioningRepository,
  PostgresApiActorRepository,
  PostgresWorkflowDeadLetterRepository,
  PostgresStepJobReconciliationRepository,
  PostgresProductionReviewAuthorityReader,
  PostgresProductionReviewDecisionRepository,
  PostgresScriptReviewDecisionRepository,
  PostgresDirectImageQuarantineRepository,
  PostgresAssetCatalogRepository,
  PostgresAssetGcRepository,
  PostgresThumbnailPresentationProfileRepository,
  PostgresYoutubeConnectionRepository,
  PostgresYoutubeMetadataApprovalRepository,
  createDatabasePool,
} from "@mediapilot/db";
import { PostgresRenderVideoContinuationRepository } from "@mediapilot/db/render-video-continuation";
import { AdmitDirectImagePublicationV1, ProvisionDirectImageRightsCatalogV1, ProvisionThumbnailAuthorityV1, ReadProductionReviewEvidenceV1, ThumbnailExecutionAuthorityV1, ProductionObjectStorageThumbnailRenderer, YoutubeAccessTokenCipher, YoutubeRefreshTokenCipher } from "@mediapilot/application";
import { S3ProductionObjectStorage, createS3ProductionObjectStorageConfig } from "@mediapilot/object-storage-s3";

import { buildApp } from "./app.js";
import { parseCockpitReferenceMedia } from "./modules/cockpit/cockpit-reference-media.js";
import { registerCoreShutdown } from "./graceful-shutdown.js";
import {
  loadDirectImageProvisioningUseContext,
  parseBooleanEnvironmentFlag,
} from "./direct-image-quarantine-config.js";
import {
  loadYoutubeOAuthConfig,
  loadYoutubeTokenKeyRingConfig,
} from "./youtube-oauth-config.js";
import { GoogleYoutubeChannelVerifier } from "./modules/youtube/youtube-channel-verifier.js";
import { YoutubeConnectionCompletion, YoutubeConnectionRenewal } from "./modules/youtube/youtube-connection.js";
import { GoogleYoutubeOAuthCodeExchanger } from "./modules/youtube/youtube-oauth.js";

const host = process.env.HOST ?? "0.0.0.0";
const rawPort = process.env.PORT ?? "3000";
const port = Number.parseInt(rawPort, 10);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`Invalid PORT value: ${rawPort}`);
}

const youtubeOAuthConfig = loadYoutubeOAuthConfig(process.env);
const youtubeTokenKeyRing = loadYoutubeTokenKeyRingConfig(process.env);
const pool = createDatabasePool();
const browserConfig=loadEditorialBrowserAuthConfig(process.env);
const editorialBrowserAuth=browserConfig?new EditorialBrowserAuth({config:browserConfig,repository:new PostgresEditorialBrowserAuthRepository(pool),provider:new GithubOwnerIdentity(browserConfig)}):undefined;
const cockpitConfig = loadCockpitBrowserAuthConfig(process.env);
const cockpitBrowserAuth = cockpitConfig && new EditorialBrowserAuth({
  config: cockpitConfig,
  repository: new PostgresEditorialBrowserAuthRepository(pool, cockpitConfig.scope),
  provider: new GithubOwnerIdentity(cockpitConfig),
});
const storyRepository = new PostgresStoryRepository(pool);
const workflowDeadLetterRepository =
  new PostgresWorkflowDeadLetterRepository(pool);
const youtubeConnectionCompletion = new YoutubeConnectionCompletion({
  exchanger: new GoogleYoutubeOAuthCodeExchanger(youtubeOAuthConfig),
  verifier: new GoogleYoutubeChannelVerifier(undefined,createConfiguredYoutubeQuotaMeter(pool)),
  accessTokenCipher: new YoutubeAccessTokenCipher(youtubeTokenKeyRing),
  refreshTokenCipher: new YoutubeRefreshTokenCipher(youtubeTokenKeyRing),
  repository: new PostgresYoutubeConnectionRepository(pool),
});
const youtubeConnectionRenewal = new YoutubeConnectionRenewal({
  exchanger:new GoogleYoutubeOAuthCodeExchanger(youtubeOAuthConfig),
  verifier:new GoogleYoutubeChannelVerifier(undefined,createConfiguredYoutubeQuotaMeter(pool)),
  accessTokenCipher:new YoutubeAccessTokenCipher(youtubeTokenKeyRing),
  refreshTokenCipher:new YoutubeRefreshTokenCipher(youtubeTokenKeyRing),
  repository:new PostgresYoutubeConnectionRepository(pool),
});
const directImageQuarantineEnabled = parseBooleanEnvironmentFlag(
  "MEDIAPILOT_DIRECT_IMAGE_QUARANTINE_ENABLED",
  process.env.MEDIAPILOT_DIRECT_IMAGE_QUARANTINE_ENABLED,
);
const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") throw new Error(`${name} is required`);
  return value;
};
const thumbnailAuthorityEnabled = parseBooleanEnvironmentFlag("MEDIAPILOT_THUMBNAIL_AUTHORITY_ENABLED", process.env.MEDIAPILOT_THUMBNAIL_AUTHORITY_ENABLED);
const supertonicEnabled = parseBooleanEnvironmentFlag("MEDIAPILOT_SUPERTONIC_F1_ENABLED", process.env.MEDIAPILOT_SUPERTONIC_F1_ENABLED);
const referenceMedia = cockpitConfig && parseCockpitReferenceMedia(process.env.MEDIAPILOT_COCKPIT_APOLLO_REFERENCE_V1_JSON);
if (referenceMedia && referenceMedia.workspaceId !== cockpitConfig?.scope.workspaceId) {
  throw new Error("The Apollo reference media must use the configured cockpit workspace.");
}
const existingStorageEnabled = directImageQuarantineEnabled || thumbnailAuthorityEnabled;
const productionStorage = (existingStorageEnabled || referenceMedia !== undefined) ? new S3ProductionObjectStorage({
  config: createS3ProductionObjectStorageConfig({
    endpoint: required("MEDIAPILOT_S3_ENDPOINT"), region: required("MEDIAPILOT_S3_REGION"),
    bucket: required("MEDIAPILOT_S3_BUCKET"), accessKeyId: required("MEDIAPILOT_S3_ACCESS_KEY_ID"),
    secretAccessKey: required("MEDIAPILOT_S3_SECRET_ACCESS_KEY"),
    forcePathStyle: parseBooleanEnvironmentFlag("MEDIAPILOT_S3_FORCE_PATH_STYLE", process.env.MEDIAPILOT_S3_FORCE_PATH_STYLE),
    keyPrefix: process.env.MEDIAPILOT_S3_KEY_PREFIX,
  }),
}) : undefined;
const directImageObjectStorage = existingStorageEnabled ? productionStorage : undefined;
const directImageProvisioning = directImageObjectStorage === undefined || !directImageQuarantineEnabled
  ? undefined
  : new ProvisionDirectImageRightsCatalogV1(
      directImageObjectStorage,
      new PostgresAssetGcRepository(pool),
      new PostgresAssetCatalogRepository(pool),
      loadDirectImageProvisioningUseContext(process.env),
    );

const legalNoticeFile=process.env.MEDIAPILOT_APPROVED_LEGAL_NOTICE_FILE;
const legalNotice=legalNoticeFile ? parseApprovedGoogleLegalNotice(JSON.parse(await readFile(legalNoticeFile,"utf8"))) : null;
const channelProvisioningRepository = new PostgresChannelProvisioningRepository(pool);

const app = buildApp({
  ...(editorialBrowserAuth?{editorialBrowserAuth}:{}),
  ...(cockpitBrowserAuth ? {
    cockpitBrowserAuth,
    cockpitRepository: new PostgresCockpitRepository(pool, supertonicEnabled),
    ...(directImageObjectStorage ? { cockpitMasterStorage: directImageObjectStorage } : {}),
    ...(referenceMedia && productionStorage ? { cockpitReferenceMedia: referenceMedia, cockpitReferenceMediaStorage: productionStorage } : {}),
    channelProvisioningRepository,
    channelAuthorityPublisher: channelProvisioningRepository,
    channelPrivateTestRepository: new PostgresChannelPrivateTestRepository(pool),
    channelPrivateTestEnabled: parseBooleanEnvironmentFlag("MEDIAPILOT_S12_PRIVATE_TEST_ENABLED", process.env.MEDIAPILOT_S12_PRIVATE_TEST_ENABLED),
  } : {}),
  editorialReviewRepository: new PostgresEditorialReviewRepository(pool),
  productionStartRepository: new PostgresProductionStartRepository(pool, supertonicEnabled),
  editorialDossier: { repository: new PostgresEditorialDossierRepository(pool), stories: storyRepository,
    authorities: new ResolveApprovedStoryAuthorities(new PostgresEditorialRuntimeAuthorityReader(pool), storyRepository, new PostgresStrategyVersionRepository(pool), new PostgresTemplateVersionAuthorityRepository(pool)),
    context: new BuildCanonicalEditorialScriptContext(new BuildStoryPromptContext(new PostgresStoryContextRepository(pool), new ConservativeUtf8TokenEstimator()), 8, false, 6),
  },
  s11PrivateUploadAdmissionRepository: new PostgresS11PrivateUploadAdmissionRepository(pool),
  youtubeStudioDisclosureRepository: new PostgresPublicationAttemptStore(pool),
  youtubeMetadataApprovalRepository: new PostgresYoutubeMetadataApprovalRepository(pool),
  youtubeOAuth: {
    config: youtubeOAuthConfig,
    legal: new PostgresGoogleLegalGate(pool,legalNotice),
    completion: youtubeConnectionCompletion,
    renewal: youtubeConnectionRenewal,
  },
  renderVarietyRecoveryRepository: new PostgresRenderVarietyRecoveryRepository(pool),
  renderVideoRecoveryRepository: new PostgresRenderVideoRecoveryRepository(pool),
  renderVideoContinuationRepository: new PostgresRenderVideoContinuationRepository(pool),
  scientificPilotFinalMuxContinuationRepository: new PostgresScientificPilotFinalMuxContinuationRepository(pool),
  readinessChecks: [{
    name: "postgresql-authorities",
    async check() {
      const result = await pool.query<{
        credential_table: string | null;
        migration_applied: boolean;
      }>(`
        SELECT
          to_regclass('api_credentials')::text AS credential_table,
          EXISTS (
            SELECT 1
            FROM schema_migrations
            WHERE name = '0025_runtime_hardening'
              AND checksum IS NOT NULL
          ) AS migration_applied
      `);
      const row = result.rows[0];
      if (row?.credential_table === null || row?.migration_applied !== true) {
        throw new Error("Runtime authentication authority migration is absent");
      }
    },
  }, ...(directImageObjectStorage === undefined ? [] : [{
    name: "object-storage",
    async check() { await directImageObjectStorage.head("readiness/probe"); },
  }])],
  apiActorRepository: new PostgresApiActorRepository(pool),
  storyRepository,
  editorialProvisioningRepository:
    new PostgresEditorialProvisioningRepository(pool),
  workflowDeadLetterRepository,
  stepJobReconciliationRepository:
    new PostgresStepJobReconciliationRepository(pool),
  productionReviewAuthorityReader:
    new PostgresProductionReviewAuthorityReader(pool),
  productionReviewDecisionRepository:
    new PostgresProductionReviewDecisionRepository(pool),
  scriptReviewDecisionRepository:
    new PostgresScriptReviewDecisionRepository(pool),
  ...(directImageObjectStorage === undefined || !directImageQuarantineEnabled ? {} : {
    directImageQuarantineRepository: new PostgresDirectImageQuarantineRepository(pool),
    directImageObjectStorage,
    directImageProvisioning: directImageProvisioning!,
    directImagePublication: new AdmitDirectImagePublicationV1(directImageObjectStorage, new PostgresAssetGcRepository(pool), new PostgresAssetCatalogRepository(pool)),
  }),
  ...(directImageObjectStorage === undefined || !thumbnailAuthorityEnabled ? {} : {
    thumbnailProvisioning: new ProvisionThumbnailAuthorityV1(directImageObjectStorage, new PostgresAssetGcRepository(pool), new PostgresAssetCatalogRepository(pool), new PostgresThumbnailPresentationProfileRepository(pool), loadDirectImageProvisioningUseContext(process.env)),
    productionReviewEvidence: new ReadProductionReviewEvidenceV1(new PostgresProductionReviewAuthorityReader(pool), new PostgresProductionReviewDecisionRepository(pool), new ThumbnailExecutionAuthorityV1(directImageObjectStorage, new PostgresAssetGcRepository(pool)), new ProductionObjectStorageThumbnailRenderer(directImageObjectStorage)),
  }),
});

app.addHook("onClose", async () => {
  await pool.end();
});

registerCoreShutdown(app);

try {
  await app.listen({
    host,
    port,
  });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exit(1);
}
