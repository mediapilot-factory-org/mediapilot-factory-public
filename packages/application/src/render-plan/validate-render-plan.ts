import {
  validateRenderPlanFreezeV1,
  type RenderPlanValidationReportV1,
} from "@mediapilot/domain";

import type { AssetUsageLedgerRepository } from "../asset-usage/asset-usage-ledger.js";
import type { RenderPlanFreezeRepository } from "./freeze-render-plan.js";

export const validateRenderPlanErrorCodes = Object.freeze([
  "RENDER_PLAN_VALIDATION_FREEZE_NOT_FOUND",
  "RENDER_PLAN_VALIDATION_EVIDENCE_UNREADABLE",
  "RENDER_PLAN_VALIDATION_REPOSITORY_UNAVAILABLE",
] as const);

export type ValidateRenderPlanErrorCode = (typeof validateRenderPlanErrorCodes)[number];

export class ValidateRenderPlanError extends Error {
  public constructor(public readonly code: ValidateRenderPlanErrorCode, message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "ValidateRenderPlanError";
  }
}

export interface ValidateRenderPlanInput {
  readonly workspaceId: string;
  readonly renderPlanId: string;
}

/** Read-only orchestration: it loads immutable evidence and delegates every verdict to Domain. */
export class ValidateRenderPlan {
  public constructor(
    private readonly freezes: RenderPlanFreezeRepository,
    private readonly ledger: Pick<AssetUsageLedgerRepository, "list">,
  ) {}

  public async execute(input: ValidateRenderPlanInput): Promise<RenderPlanValidationReportV1> {
    let freeze;
    try {
      freeze = await this.freezes.findByRenderPlan(input);
    } catch (error) {
      throw new ValidateRenderPlanError("RENDER_PLAN_VALIDATION_REPOSITORY_UNAVAILABLE", "RenderPlan freeze repository is unavailable.", error);
    }
    if (freeze === null) throw new ValidateRenderPlanError("RENDER_PLAN_VALIDATION_FREEZE_NOT_FOUND", "RenderPlan freeze was not found.");
    const entries = [];
    let cursor: undefined | { readonly occurredAt: string; readonly usageIdentity: string };
    try {
      do {
        const page = await this.ledger.list({ workspaceId: freeze.workspaceId, channelProfileId: freeze.channelProfileId, renderPlanId: freeze.renderPlanId, limit: 100, ...(cursor === undefined ? {} : { cursor }) });
        entries.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
    } catch (error) {
      throw new ValidateRenderPlanError("RENDER_PLAN_VALIDATION_REPOSITORY_UNAVAILABLE", "Usage Ledger repository is unavailable.", error);
    }
    try {
      return validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: entries });
    } catch (error) {
      throw new ValidateRenderPlanError("RENDER_PLAN_VALIDATION_EVIDENCE_UNREADABLE", "Durable RenderPlan validation evidence is unreadable.", error);
    }
  }
}
