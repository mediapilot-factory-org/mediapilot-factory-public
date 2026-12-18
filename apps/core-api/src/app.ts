import { YOUTUBE_DATA_SCOPES, type ChannelPrivateTestRepository } from "@mediapilot/application";
import type { ProductionStartRepository } from "@mediapilot/application";
import { registerProductionStartRoutes } from "./modules/story/production-start.routes.js";
import { registerEditorialReviewRoutes } from "./modules/review/editorial-review.routes.js";
import { registerCockpitBrowserAuthRoutes, registerEditorialBrowserAuthRoutes } from "./modules/review/editorial-browser-auth.routes.js";
import { registerChannelProvisioningRoutes } from "./modules/channel-provisioning/channel-provisioning.routes.js";
import { browserRequest } from "./modules/review/editorial-browser-auth.routes.js";
import type { ChannelAuthorityPublisher, ChannelProvisioningRepository, CockpitRepository, WorkspaceBrowserScope } from "@mediapilot/application";
import { registerCockpitRoutes } from "./modules/cockpit/cockpit.routes.js";
import type { CockpitMediaStorage, CockpitReferenceMedia } from "./modules/cockpit/cockpit-reference-media.js";
import type { EditorialBrowserAuth } from "./security/editorial-browser-auth.js";
import type { EditorialReviewRepository } from "@mediapilot/application";
import { registerGoogleLegalPages } from "./modules/youtube/google-legal.routes.js";
import type { GoogleLegalGate } from "@mediapilot/application";
import { registerEditorialDossierRoutes, type EditorialDossierRouteDependencies } from "./modules/story/editorial-dossier.routes.js";
import { registerScientificPilotFinalMuxContinuationRoutes } from "./modules/workflow/scientific-pilot-final-mux-continuation.routes.js";
import type { ScientificPilotFinalMuxContinuationRepository } from "@mediapilot/application";
import type { PostgresPublicationAttemptStore } from "@mediapilot/db";
import { registerS11PrivateUploadAdmissionRoutes, registerYoutubeStudioDisclosureRoute } from "./modules/youtube/s11-private-upload-admission.routes.js";
import type { S11PrivateUploadAdmissionRepository } from "@mediapilot/application";
import { registerRenderVarietyRecoveryRoutes } from "./modules/workflow/render-variety-recovery.routes.js";
import { registerRenderVideoRecoveryRoutes } from "./modules/workflow/render-video-recovery.routes.js";
import { registerRenderVideoContinuationRoutes } from "./modules/workflow/render-video-continuation.routes.js";
import type { RenderVarietyRecoveryRepository, RenderVideoRecoveryRepository } from "@mediapilot/application";
import type { RenderVideoContinuationRepository } from "@mediapilot/application/render-video-continuation";
import {
  AdmitDirectImagePublicationV1,
  ApproveStory,
  CreateEditorialSource,
  CreateEditorialSourceItem,
  CreateVerifiedStoryFact,
  CreateStory,
  DecideSourceItemSafety,
  GetStory,
  ListWorkflowDeadLetters,
  MarkStoryReadyForReview,
  StartStoryResearch,
  ReconcileStepJob,
  QuarantineDirectImage,
  ProvisionDirectImageRightsCatalogV1,
  ProvisionThumbnailAuthorityV1,
  ReadProductionReviewEvidenceV1,
  SubmitProductionReview,
  SubmitScriptReview,
  RetryWorkflowStep,
  VerifyStorySource,
  type EditorialProvisioningRepository,
  type StoryRepository,
  type ApiActorRepository,
  type WorkflowDeadLetterRepository,
  type StepJobReconciliationRepository,
  type ProductionReviewAuthorityReader,
  type ProductionReviewDecisionRepository,
  type ScriptReviewDecisionRepository,
  type DirectImageQuarantineRepository,
  type ProductionObjectStorage,
  type YoutubeMetadataApprovalRepository,
} from "@mediapilot/application";
import Fastify, { type FastifyInstance } from "fastify";

import { registerHealthRoutes } from "./modules/health/health.routes.js";
import type { CoreReadinessCheck } from "./modules/health/health.routes.js";
import { registerStoryRoutes } from "./modules/story/story.routes.js";
import { registerEditorialProvisioningRoutes } from "./modules/story/editorial-provisioning.routes.js";
import { registerWorkflowDeadLetterRoutes } from "./modules/workflow/workflow-dead-letter.routes.js";
import { registerStepJobReconciliationRoutes } from "./modules/workflow/step-job-reconciliation.routes.js";
import { ApiAccess } from "./security/api-access.js";
import { registerReviewRoutes } from "./modules/review/review.routes.js";
import { registerDirectImageQuarantineRoutes } from "./modules/asset/direct-image-quarantine.routes.js";
import { registerDirectImagePublicationRoutes, registerDirectImageProvisioningRoutes } from "./modules/asset/direct-image-provisioning.routes.js";
import { registerThumbnailProvisioningRoutes } from "./modules/asset/thumbnail-provisioning.routes.js";
import { registerReviewEvidenceRoutes } from "./modules/review/review-evidence.routes.js";
import { registerYoutubeOAuthRoutes } from "./modules/youtube/youtube-oauth.routes.js";
import { YoutubeOAuthStateCodec } from "./modules/youtube/youtube-oauth.js";
import type { YoutubeOAuthConnectionCompletion, YoutubeConnectionRenewal } from "./modules/youtube/youtube-connection.js";
import type { YoutubeOAuthConfig } from "./youtube-oauth-config.js";
import { registerYoutubeMetadataApprovalRoutes } from "./modules/youtube/youtube-metadata-approval.routes.js";

export interface BuildAppOptions {
  productionStartRepository?: ProductionStartRepository;
  editorialBrowserAuth?: EditorialBrowserAuth;
  cockpitRepository?: CockpitRepository;
  cockpitMasterStorage?: CockpitMediaStorage;
  cockpitReferenceMedia?: CockpitReferenceMedia;
  cockpitReferenceMediaStorage?: CockpitMediaStorage;
  channelProvisioningRepository?: ChannelProvisioningRepository;
  channelAuthorityPublisher?: ChannelAuthorityPublisher;
  channelPrivateTestRepository?: ChannelPrivateTestRepository;
  channelPrivateTestEnabled?: boolean;
  cockpitBrowserAuth?: EditorialBrowserAuth<WorkspaceBrowserScope>;
  editorialReviewRepository?: EditorialReviewRepository;
  editorialDossier?: Omit<EditorialDossierRouteDependencies, "access">;
  s11PrivateUploadAdmissionRepository?: S11PrivateUploadAdmissionRepository;
  youtubeStudioDisclosureRepository?: Pick<PostgresPublicationAttemptStore,"attestStudioDisclosure">;
  youtubeMetadataApprovalRepository?: YoutubeMetadataApprovalRepository;
  renderVarietyRecoveryRepository?: RenderVarietyRecoveryRepository;
  renderVideoRecoveryRepository?: RenderVideoRecoveryRepository;
  renderVideoContinuationRepository?: RenderVideoContinuationRepository;
  scientificPilotFinalMuxContinuationRepository?: ScientificPilotFinalMuxContinuationRepository;
  logger?: boolean;
  storyRepository?: StoryRepository;
  editorialProvisioningRepository?: EditorialProvisioningRepository;
  workflowDeadLetterRepository?: WorkflowDeadLetterRepository;
  stepJobReconciliationRepository?: StepJobReconciliationRepository;
  productionReviewAuthorityReader?: ProductionReviewAuthorityReader;
  productionReviewDecisionRepository?: ProductionReviewDecisionRepository;
  scriptReviewDecisionRepository?: ScriptReviewDecisionRepository;
  apiActorRepository?: ApiActorRepository;
  readinessChecks?: readonly CoreReadinessCheck[];
  directImageQuarantineRepository?: DirectImageQuarantineRepository;
  directImageObjectStorage?: ProductionObjectStorage;
  directImageProvisioning?: Pick<ProvisionDirectImageRightsCatalogV1, "execute">;
  directImagePublication?: Pick<AdmitDirectImagePublicationV1, "execute">;
  thumbnailProvisioning?: Pick<ProvisionThumbnailAuthorityV1, "execute">;
  productionReviewEvidence?: Pick<ReadProductionReviewEvidenceV1, "scope" | "metadata" | "bytes" | "verifyAuthority">;
  youtubeOAuth?: Readonly<{
    config: YoutubeOAuthConfig;
    legal?: GoogleLegalGate;
    stateCodec?: Pick<YoutubeOAuthStateCodec, "issue" | "verify">;
    completion?: YoutubeOAuthConnectionCompletion;
    renewal?: Pick<YoutubeConnectionRenewal,"execute">;
  }>;
}

export function buildApp(
  options: BuildAppOptions = {},
): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? true,
    // Preserve active HTTP responses until their handlers finish during shutdown.
    forceCloseConnections: false,
  });

  const hasBusinessRoutes = options.cockpitRepository !== undefined || options.channelProvisioningRepository !== undefined || options.productionStartRepository !== undefined || options.editorialReviewRepository !== undefined || options.editorialDossier !== undefined || options.scientificPilotFinalMuxContinuationRepository !== undefined ||
    options.s11PrivateUploadAdmissionRepository !== undefined ||
    options.youtubeStudioDisclosureRepository !== undefined ||
    options.renderVarietyRecoveryRepository !== undefined ||
    options.renderVideoRecoveryRepository !== undefined ||
    options.renderVideoContinuationRepository !== undefined ||
    options.storyRepository !== undefined ||
    options.editorialProvisioningRepository !== undefined ||
    options.workflowDeadLetterRepository !== undefined ||
    options.directImageQuarantineRepository !== undefined ||
    options.directImageObjectStorage !== undefined ||
    options.directImageProvisioning !== undefined ||
    options.directImagePublication !== undefined ||
    options.thumbnailProvisioning !== undefined || options.productionReviewEvidence !== undefined ||
    options.youtubeOAuth !== undefined || options.youtubeMetadataApprovalRepository !== undefined;
  if (hasBusinessRoutes && options.apiActorRepository === undefined) {
    throw new Error(
      "An ApiActorRepository is required whenever authenticated API routes are enabled.",
    );
  }
  const access = options.apiActorRepository === undefined
    ? undefined
    : new ApiAccess(options.apiActorRepository);
  registerHealthRoutes(app, options.readinessChecks, access);
  registerCockpitBrowserAuthRoutes(app, options.cockpitBrowserAuth);
  registerCockpitRoutes(app, {
    ...(options.cockpitBrowserAuth ? {auth: options.cockpitBrowserAuth} : {}),
    ...(options.cockpitRepository ? {repository: options.cockpitRepository} : {}),
    ...(options.cockpitMasterStorage ? {masterStorage: options.cockpitMasterStorage} : {}),
    ...(options.cockpitReferenceMedia ? {referenceMedia: options.cockpitReferenceMedia} : {}),
    ...(options.cockpitReferenceMediaStorage ? {referenceStorage: options.cockpitReferenceMediaStorage} : {}),
    ...(access ? {access} : {}),
  });

  const cockpitAuth = options.cockpitBrowserAuth;
  async function authenticateCockpitOwner(request: Parameters<typeof browserRequest>[0], write: boolean) {
    if (!cockpitAuth || !access) throw new Error("Cockpit OWNER session unavailable.");
    const { workspaceId } = cockpitAuth.scope;
    const actor = await cockpitAuth.authenticate({ ...browserRequest(request), scope: { workspaceId }, write });
    await access.requireWorkspaceRole({ actor, workspaceId, allowedRoles: ["OWNER"] });
    return { workspaceId, actorId: actor.userId };
  }
  if (options.channelProvisioningRepository) {
    if (!cockpitAuth || !access) throw new Error("Channel provisioning requires the cockpit OWNER session.");
    registerChannelProvisioningRoutes(app, {
      repository: options.channelProvisioningRepository,
      ...(options.channelAuthorityPublisher ? { authorityPublisher: options.channelAuthorityPublisher } : {}),
      ...(options.channelPrivateTestRepository ? { privateTest: options.channelPrivateTestRepository } : {}),
      privateTestEnabled: options.channelPrivateTestEnabled === true,
      ...(options.youtubeOAuth?.legal ? {
        requirePrivateTestConsent: (scope) => options.youtubeOAuth!.legal!.require({ ...scope, scopes: YOUTUBE_DATA_SCOPES }),
      } : {}),
      authenticate: authenticateCockpitOwner,
    });
  }
  if(options.productionStartRepository)registerProductionStartRoutes(app,{access:access!,repository:options.productionStartRepository,
    ...(cockpitAuth?{cockpitAuth}:{})});
  registerGoogleLegalPages(app, options.youtubeOAuth?.legal);
  if(options.editorialBrowserAuth&&!options.editorialReviewRepository)throw new Error("Browser authentication requires the existing editorial review authority.");
  if (options.editorialReviewRepository) {
    registerEditorialBrowserAuthRoutes(app,options.editorialBrowserAuth);
    registerEditorialReviewRoutes(app, { access: access!, repository: options.editorialReviewRepository, ...(options.editorialBrowserAuth?{browserAuth:options.editorialBrowserAuth}:{}), ...(cockpitAuth?{cockpitAuth}:{}),
      ...(options.cockpitRepository?{cockpitRepository:options.cockpitRepository}:{}) });
  }
  if (options.editorialDossier) registerEditorialDossierRoutes(app, { ...options.editorialDossier, access: access! },cockpitAuth);
  if (options.s11PrivateUploadAdmissionRepository) registerS11PrivateUploadAdmissionRoutes(app, { access: access!, repository: options.s11PrivateUploadAdmissionRepository });
  if (options.youtubeStudioDisclosureRepository) registerYoutubeStudioDisclosureRoute(app, {
    access: access!, repository: options.youtubeStudioDisclosureRepository,
  });
  if (options.youtubeMetadataApprovalRepository) registerYoutubeMetadataApprovalRoutes(app, { access: access!, repository: options.youtubeMetadataApprovalRepository });
  if (options.renderVarietyRecoveryRepository) registerRenderVarietyRecoveryRoutes(app, { access: access!, repository: options.renderVarietyRecoveryRepository });
  if (options.renderVideoRecoveryRepository) registerRenderVideoRecoveryRoutes(app, { access: access!, repository: options.renderVideoRecoveryRepository });
  if (options.renderVideoContinuationRepository) registerRenderVideoContinuationRoutes(app, { access: access!, repository: options.renderVideoContinuationRepository });
  if (options.scientificPilotFinalMuxContinuationRepository) registerScientificPilotFinalMuxContinuationRoutes(app, { access: access!, repository: options.scientificPilotFinalMuxContinuationRepository });
  if (options.thumbnailProvisioning) registerThumbnailProvisioningRoutes(app, { access: access!, provision: options.thumbnailProvisioning });
  if (options.productionReviewEvidence) registerReviewEvidenceRoutes(app, {
    access: access!, read: options.productionReviewEvidence,
    ...(cockpitAuth ? { cockpitBrowserAuth: cockpitAuth } : {}),
  });
  if (options.youtubeOAuth) {
    if (options.youtubeOAuth.completion === undefined) {
      throw new Error("YouTube OAuth routes require verified connection completion.");
    }
    registerYoutubeOAuthRoutes(app, {
      access: access!,
      config: options.youtubeOAuth.config,
      stateCodec: options.youtubeOAuth.stateCodec ?? new YoutubeOAuthStateCodec(options.youtubeOAuth.config.clientSecret),
      completion: options.youtubeOAuth.completion,
      ...(cockpitAuth && options.channelProvisioningRepository ? {
        cockpit: { authenticate: authenticateCockpitOwner, repository: options.channelProvisioningRepository },
      } : {}),
      ...(options.youtubeOAuth.legal===undefined?{}:{legal:options.youtubeOAuth.legal}),
      ...(options.youtubeOAuth.renewal===undefined?{}:{renewal:options.youtubeOAuth.renewal}),
    });
  }

  if (options.storyRepository) {
    registerStoryRoutes(app, {
      access: access!,
      createStory: new CreateStory(options.storyRepository),
      getStory: new GetStory(options.storyRepository),
      approveStory: new ApproveStory(options.storyRepository),
    }, cockpitAuth);
  }

  if (options.directImageQuarantineRepository !== undefined || options.directImageObjectStorage !== undefined) {
    if (options.directImageQuarantineRepository === undefined || options.directImageObjectStorage === undefined || access === undefined) {
      throw new Error("Direct IMAGE quarantine routes require actor, database, and object-storage authorities.");
    }
    registerDirectImageQuarantineRoutes(app, {
      access,
      quarantine: new QuarantineDirectImage(options.directImageQuarantineRepository, options.directImageObjectStorage),
    });
  }

  if (options.directImageProvisioning !== undefined) {
    if (access === undefined) throw new Error("Direct IMAGE provisioning routes require actor authority.");
    registerDirectImageProvisioningRoutes(app, { access, provision: options.directImageProvisioning });
  }

  if (options.directImagePublication !== undefined) {
    if (access === undefined) throw new Error("Direct IMAGE publication requires actor authority.");
    registerDirectImagePublicationRoutes(app, { access, admit: options.directImagePublication });
  }

  if (options.editorialProvisioningRepository) {
    registerEditorialProvisioningRoutes(app, {
      access: access!,
      createSource: new CreateEditorialSource(options.editorialProvisioningRepository),
      createSourceItem: new CreateEditorialSourceItem(options.editorialProvisioningRepository),
      decideSafety: new DecideSourceItemSafety(options.editorialProvisioningRepository),
      verifyStorySource: new VerifyStorySource(options.editorialProvisioningRepository),
      createVerifiedFact: new CreateVerifiedStoryFact(options.editorialProvisioningRepository),
      markReady: new MarkStoryReadyForReview(options.editorialProvisioningRepository),
      startResearch: new StartStoryResearch(options.editorialProvisioningRepository),
      ...(cockpitAuth && options.storyRepository ? { cockpit: {auth:cockpitAuth,stories:options.storyRepository} } : {}),
    });
  }

  if (options.workflowDeadLetterRepository) {
    registerWorkflowDeadLetterRoutes(app, {
      ...(cockpitAuth ? {cockpitAuth} : {}),
      access: access!,
      listDeadLetters: new ListWorkflowDeadLetters(
        options.workflowDeadLetterRepository,
      ),
      retryWorkflowStep: new RetryWorkflowStep(
        options.workflowDeadLetterRepository,
      ),
    });
  }

  if (options.stepJobReconciliationRepository) {
    if (access === undefined) {
      throw new Error("Reconciliation routes require an ApiActorRepository.");
    }
    registerStepJobReconciliationRoutes(app, {
      ...(options.cockpitBrowserAuth ? {cockpitBrowserAuth: options.cockpitBrowserAuth} : {}),
      access,
      reconcile: new ReconcileStepJob(options.stepJobReconciliationRepository),
    });
  }

  const reviewDependencies = [
    options.productionReviewAuthorityReader,
    options.productionReviewDecisionRepository,
    options.scriptReviewDecisionRepository,
  ];
  if (reviewDependencies.some((dependency) => dependency !== undefined)) {
    if (
      access === undefined ||
      options.productionReviewAuthorityReader === undefined ||
      options.productionReviewDecisionRepository === undefined ||
      options.scriptReviewDecisionRepository === undefined
    ) {
      throw new Error("Review routes require actor, Script, and Production review authorities.");
    }
    registerReviewRoutes(app, {
      ...(options.cockpitBrowserAuth ? {cockpitBrowserAuth: options.cockpitBrowserAuth} : {}),
      access,
      script: new SubmitScriptReview(options.scriptReviewDecisionRepository),
      production: new SubmitProductionReview(
        options.productionReviewAuthorityReader,
        options.productionReviewDecisionRepository,
        options.productionReviewEvidence,
      ),
    });
  }

  return app;
}
