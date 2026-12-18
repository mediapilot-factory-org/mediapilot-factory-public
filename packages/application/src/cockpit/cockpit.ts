import type { EditorialDossier } from "../editorial/editorial-dossier.js";
import type { ProductionStartCommandV1 } from "../production-bootstrap/authorize-production-start.js";

export interface CockpitEditorialInputs {
  readonly dossier: EditorialDossier;
  readonly thumbnailProfiles: readonly NonNullable<ProductionStartCommandV1["thumbnailPresentationProfile"]>[];
  readonly voiceQualification?: Extract<ProductionStartCommandV1["voiceQualification"], { use: "INTERNAL_QUALIFICATION" }>;
  readonly supertonicVoiceQualification?: Extract<ProductionStartCommandV1["voiceQualification"], { use: "COMMERCIAL_NARRATION" }>;
  readonly supertonicRuntimeEnabled?: boolean;
  readonly piperSuccessor?: Readonly<{
    productionRunId: string;
    kickoffReceiptId: string;
    storyboardHash: string;
    storyboardJson: string;
    thumbnailPresentationProfile: NonNullable<ProductionStartCommandV1["thumbnailPresentationProfile"]>;
  }>;
}

export interface CockpitPageFilter {
  readonly limit: number;
  readonly offset: number;
  readonly status?: string;
  readonly q?: string;
  readonly channelId?: string;
}

export type CockpitRecord = Readonly<Record<string, unknown>>;

export interface CockpitMaster {
  readonly channelProfileId: string;
  readonly objectKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly generationKey: string;
}

export interface CockpitAudioMaster extends CockpitMaster {
  readonly artifactId: string;
}

export interface CockpitRepository {
  overview(workspaceId: string): Promise<CockpitRecord>;
  videos(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]>;
  video(workspaceId: string, storyId: string): Promise<CockpitRecord | null>;
  editorialInputs?(workspaceId: string, storyId: string, dossierHash: string): Promise<CockpitEditorialInputs | null>;
  productions(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]>;
  production(workspaceId: string, runId: string): Promise<CockpitRecord | null>;
  /** Read-only engine evidence, not proof of specialist identity. */
  agentWork?(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]>;
  productionMaster?(workspaceId: string, runId: string): Promise<CockpitMaster | null>;
  productionAudioMaster?(workspaceId: string, runId: string): Promise<CockpitAudioMaster | null>;
  channels(workspaceId: string, filter: CockpitPageFilter): Promise<readonly CockpitRecord[]>;
  setPaused(input: {
    workspaceId: string;
    channelId: string;
    actorId: string;
    correlationId: string;
    expectedVersion: number;
    paused: boolean;
  }): Promise<CockpitRecord | null>;
}
