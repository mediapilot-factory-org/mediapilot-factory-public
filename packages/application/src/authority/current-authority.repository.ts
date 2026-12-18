import type {
  StrategyVersionV1,
  TemplateVersionAuthorityV1,
} from "@mediapilot/domain";

export interface CurrentStrategyVersionReference {
  readonly strategyVersionId: string;
  readonly versionNumber: number;
  readonly contentHash: string;
}

export interface CurrentTemplateVersionReference {
  readonly templateVersionId: string;
  readonly versionNumber: number;
  readonly contentHash: string;
}

export interface SetCurrentAuthorityInput {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly expectedChannelVersion: number;
  readonly strategy: CurrentStrategyVersionReference | null;
  readonly template: CurrentTemplateVersionReference | null;
}

export interface SetCurrentAuthorityResult {
  readonly channelVersion: number;
  readonly strategy: StrategyVersionV1 | null;
  readonly template: TemplateVersionAuthorityV1 | null;
}

/**
 * Internal persistence boundary. An exposed business mutation must add its
 * own authentication, authorization, actor/correlation capture, and audit.
 */
export interface CurrentAuthorityRepository {
  setCurrent(
    input: SetCurrentAuthorityInput,
  ): Promise<SetCurrentAuthorityResult>;
}
