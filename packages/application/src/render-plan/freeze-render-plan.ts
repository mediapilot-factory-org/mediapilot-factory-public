import {
  createRenderPlanFreezeV1,
  type CreateRenderPlanFreezeV1Input,
  type RenderPlanFreezeV1,
} from "@mediapilot/domain";

export const renderPlanFreezeReconciliationRequiredCode =
  "RENDER_PLAN_FREEZE_RECONCILIATION_REQUIRED";

export class RenderPlanFreezeReconciliationError extends Error {
  public readonly code = renderPlanFreezeReconciliationRequiredCode;
  public readonly cause: unknown;

  public constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "RenderPlanFreezeReconciliationError";
    this.cause = cause;
  }
}

export interface RenderPlanFreezePersistResult {
  readonly outcome: "FROZEN" | "REPLAYED";
  readonly freeze: RenderPlanFreezeV1;
}

/** A persistence port deliberately excludes all providers, network clients and asset search. */
export interface RenderPlanFreezeRepository {
  freeze(snapshot: RenderPlanFreezeV1): Promise<RenderPlanFreezePersistResult>;
  findByRenderPlan(input: Readonly<{ workspaceId: string; renderPlanId: string }>): Promise<RenderPlanFreezeV1 | null>;
}

export class FreezeRenderPlan {
  public constructor(private readonly repository: RenderPlanFreezeRepository) {}

  public async execute(input: CreateRenderPlanFreezeV1Input): Promise<RenderPlanFreezePersistResult> {
    return this.repository.freeze(createRenderPlanFreezeV1(input));
  }
}
