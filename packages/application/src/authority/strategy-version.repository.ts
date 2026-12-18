import type {
  StrategyVersionV1,
} from "@mediapilot/domain";

export interface GetExactStrategyVersionInput {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly strategyVersionId: string;
}

export interface StrategyVersionRepository {
  insertDraft(candidate: StrategyVersionV1): Promise<StrategyVersionV1>;

  getExact(
    input: GetExactStrategyVersionInput,
  ): Promise<StrategyVersionV1 | null>;

  publish(candidate: StrategyVersionV1): Promise<StrategyVersionV1>;

  retire(candidate: StrategyVersionV1): Promise<StrategyVersionV1>;
}
