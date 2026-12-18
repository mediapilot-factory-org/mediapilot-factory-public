import type { TemplateZoneV1 } from "@mediapilot/domain";

import type {
  ChannelDraftIdentity,
  ChannelDraftInput,
  ChannelProvisioningDraft,
} from "./channel-provisioning.js";

export interface ChannelProvisioningAuthority {
  readonly workspaceId: string;
  readonly actorId: string;
}

export interface ChannelProvisioningScope extends ChannelProvisioningAuthority {
  readonly channelProfileId: string;
}

export interface ChannelProvisioningRepository {
  list(authority: ChannelProvisioningAuthority): Promise<readonly ChannelProvisioningDraft[]>;
  get(scope: ChannelProvisioningScope): Promise<ChannelProvisioningDraft | null>;
  create(scope: ChannelProvisioningScope, draft: ChannelDraftInput): Promise<ChannelProvisioningDraft>;
  update(scope: ChannelProvisioningScope, expectedVersion: number, draft: ChannelDraftInput): Promise<ChannelProvisioningDraft>;
  copy(scope: ChannelProvisioningScope, sourceChannelProfileId: string, identity: ChannelDraftIdentity): Promise<ChannelProvisioningDraft>;
}

export interface ChannelProductionTemplateInput {
  readonly templateVersion: string;
  readonly targetDurationMs: number;
  readonly maximumConcurrentAssets: number;
  readonly zones: readonly TemplateZoneV1[];
}

export interface ChannelAuthorityPublication {
  readonly version: number;
  readonly strategyVersion: number;
  readonly templateVersion: number;
}

export interface ChannelAuthorityOverview {
  readonly version: number;
  readonly canPublish: boolean;
  readonly published: Readonly<{
    strategyVersion: number;
    templateVersion: number;
    template: ChannelProductionTemplateInput | null;
  }> | null;
}

export interface ChannelAuthorityPublisher {
  inspectAuthorities(scope: ChannelProvisioningScope): Promise<ChannelAuthorityOverview>;
  publishAuthorities(
    scope: ChannelProvisioningScope,
    expectedVersion: number,
    template: ChannelProductionTemplateInput,
  ): Promise<ChannelAuthorityPublication>;
}
