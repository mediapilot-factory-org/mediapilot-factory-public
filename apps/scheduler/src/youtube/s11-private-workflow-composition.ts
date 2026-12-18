import { S11PrivateUploadStepHandler, type ProductionObjectStorage, type YoutubeAccessTokenKeyRingConfig } from "@mediapilot/application";
import { PostgresS11PrivateUploadAdmissionRepository } from "@mediapilot/db";
import type { StepJobHandlerRegistration } from "../bullmq/bullmq-pre-s11-step-worker.js";
import { createYoutubePrivateResumableUpload } from "./youtube-private-resumable-upload-composition.js";

/** Reuses S11-004/005; this constructor performs no provider request or queue activation. */
export function createS11PrivateUploadRegistration(input: Readonly<{
  pool: ConstructorParameters<typeof PostgresS11PrivateUploadAdmissionRepository>[0];
  storage: ProductionObjectStorage;
  tokenKeyRing: YoutubeAccessTokenKeyRingConfig;
  temporaryRoot: string;
  fetchImplementation?: typeof fetch;
}>): StepJobHandlerRegistration {
  return {jobType:"platform.upload",stepKey:"platform.upload",
    handler:new S11PrivateUploadStepHandler(new PostgresS11PrivateUploadAdmissionRepository(input.pool),createYoutubePrivateResumableUpload(input))};
}
