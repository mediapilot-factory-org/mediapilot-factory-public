import { assertCompletePreS11StepHandlerRegistry } from "../bullmq/pre-s11-production-step-handler-registry.js";
import type { StepJobHandlerRegistration } from "../bullmq/bullmq-pre-s11-step-worker.js";
import {
  createEditorialScriptReviewProductionHandlers,
  type CreateEditorialScriptReviewHandlersInput,
} from "./editorial-script-review-handler-composition.js";
import {
  createVoiceAssetProductionHandlers,
  type CreateVoiceAssetProductionHandlersInput,
} from "./voice-asset-handler-composition.js";
import {
  createRenderPipelineProductionHandlers,
  type CreateRenderPipelineHandlersInput,
} from "./render-pipeline-handler-composition.js";
import {
  createQcThumbnailProductionReviewHandlers,
  type CreateQcThumbnailProductionReviewHandlersInput,
} from "./qc-thumbnail-production-review-handler-composition.js";

export interface CreatePreS11ProductionWorkerHandlersInput {
  readonly editorial: CreateEditorialScriptReviewHandlersInput;
  readonly voiceAssets: CreateVoiceAssetProductionHandlersInput;
  readonly render: CreateRenderPipelineHandlersInput;
  readonly qcThumbnailReview: CreateQcThumbnailProductionReviewHandlersInput;
}

/** The sole activation composition: ADR-028 permits exactly these ten jobs. */
export function createPreS11ProductionWorkerHandlers(
  input: CreatePreS11ProductionWorkerHandlersInput,
): readonly StepJobHandlerRegistration[] {
  const registrations = Object.freeze([
    ...createEditorialScriptReviewProductionHandlers(input.editorial),
    ...createVoiceAssetProductionHandlers(input.voiceAssets),
    ...createRenderPipelineProductionHandlers(input.render),
    ...createQcThumbnailProductionReviewHandlers(input.qcThumbnailReview),
  ]);
  assertCompletePreS11StepHandlerRegistry(registrations);
  return registrations;
}
