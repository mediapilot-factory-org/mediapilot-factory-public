import {
  createAssetUsageLedgerEntryV1,
  type AssetUsageLedgerEntryV1,
  type CreateAssetUsageLedgerEntryV1Input,
} from "@mediapilot/domain";

export const assetUsageLedgerReconciliationRequiredCode =
  "ASSET_USAGE_LEDGER_RECONCILIATION_REQUIRED";

export class AssetUsageLedgerReconciliationError extends Error {
  public readonly code = assetUsageLedgerReconciliationRequiredCode;
  public readonly cause: unknown;

  public constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "AssetUsageLedgerReconciliationError";
    this.cause = cause;
  }
}

export interface AssetUsageLedgerRecordResult {
  readonly outcome: "RECORDED" | "REPLAYED";
  readonly entry: AssetUsageLedgerEntryV1;
}

export interface AssetUsageLedgerCursor {
  readonly occurredAt: string;
  readonly usageIdentity: string;
}

export interface AssetUsageLedgerQuery {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly assetId?: string;
  readonly assetVersionId?: string;
  readonly derivativeId?: string;
  readonly storyId?: string;
  readonly sceneId?: string;
  readonly renderPlanId?: string;
  readonly rightsDecisionId?: string;
  readonly productionRunId?: string;
  readonly publicationId?: string;
  readonly limit: number;
  readonly cursor?: AssetUsageLedgerCursor;
}

export interface AssetUsageLedgerPage {
  readonly items: readonly AssetUsageLedgerEntryV1[];
  readonly nextCursor: AssetUsageLedgerCursor | null;
}

export interface AssetUsageLedgerRepository {
  record(entry: AssetUsageLedgerEntryV1): Promise<AssetUsageLedgerRecordResult>;
  list(input: AssetUsageLedgerQuery): Promise<AssetUsageLedgerPage>;
}

export class RecordAssetUsage {
  public constructor(private readonly repository: AssetUsageLedgerRepository) {}

  public async execute(
    input: CreateAssetUsageLedgerEntryV1Input,
  ): Promise<AssetUsageLedgerRecordResult> {
    return this.repository.record(createAssetUsageLedgerEntryV1(input));
  }
}
