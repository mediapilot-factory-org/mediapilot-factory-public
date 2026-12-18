import {
  canonicalizeJsonValue,
  ThumbnailAuthorityError,
  type ThumbnailProductionAuthority,
  type ThumbnailProductionAuthorityReader,
} from "@mediapilot/application";
import {
  assertRightsDecisionAllowsUse,
  normalizeRightsUseContextV1,
  officialThumbnailTemplateV1,
  type ThumbnailRuntimeScopeV1,
  type RightsDecisionV1,
} from "@mediapilot/domain";
import type { Pool, QueryResultRow } from "pg";

import { PostgresAssetCatalogRepository } from "../media-production/postgres-asset-catalog.repository.js";
import { PostgresAssetResolutionSnapshotRepository } from "../media-production/postgres-asset-resolution-snapshot.repository.js";
import { PostgresThumbnailPresentationProfileRepository } from "./postgres-production-review-evidence.repository.js";

interface RuntimeRow extends QueryResultRow {
  readonly workspace_id: string;
  readonly channel_profile_id: string;
  readonly production_run_id: string;
  readonly workflow_run_id: string;
  readonly step_run_id: string;
  readonly story_id: string;
  readonly story_title: string;
  readonly resolved_step_run_id: string;
}

function unavailable(message: string): never {
  throw new ThumbnailAuthorityError("THUMBNAIL_INVALID", `Production thumbnail authority is unavailable: ${message}`);
}

/**
 * Reconstructs only immutable S10 resolution authority. It never searches or
 * substitutes a newer AssetVersion; an all-TEMPLATE_ONLY snapshot stays asset-free.
 */
export class PostgresThumbnailProductionAuthorityReader
  implements ThumbnailProductionAuthorityReader {
  private readonly snapshots: PostgresAssetResolutionSnapshotRepository;
  private readonly catalog: PostgresAssetCatalogRepository;
  private readonly presentations: PostgresThumbnailPresentationProfileRepository;

  public constructor(private readonly pool: Pool) {
    this.snapshots = new PostgresAssetResolutionSnapshotRepository(pool);
    this.catalog = new PostgresAssetCatalogRepository(pool);
    this.presentations = new PostgresThumbnailPresentationProfileRepository(pool);
  }

  public async findRuntimeForThumbnail(input: Readonly<{ workflowRunId: string; stepRunId: string }>): Promise<ThumbnailRuntimeScopeV1 | null> {
    const result = await this.pool.query<RuntimeRow>(`SELECT production.workspace_id, production.channel_profile_id, production.id AS production_run_id, workflow.id AS workflow_run_id, step.id AS step_run_id, production.story_id
      FROM workflow_runs AS workflow
      JOIN production_runs AS production ON production.workflow_run_id = workflow.id AND production.workspace_id = workflow.workspace_id
      JOIN step_runs AS step ON step.id = $2 AND step.workflow_run_id = workflow.id AND step.step_key = 'media.thumbnail' AND step.status = 'RUNNING'
      WHERE workflow.id = $1 AND workflow.status = 'RUNNING' AND production.status = 'RUNNING'`, [input.workflowRunId, input.stepRunId]);
    if (result.rowCount === 0) return null;
    const row = result.rows[0];
    if (result.rowCount !== 1 || !row) return unavailable("Runtime scope is ambiguous.");
    return { workspaceId: row.workspace_id, channelProfileId: row.channel_profile_id, productionRunId: row.production_run_id, workflowRunId: row.workflow_run_id, stepRunId: row.step_run_id, storyId: row.story_id };
  }

  public async findForThumbnail(
    input: Readonly<{ readonly workflowRunId: string; readonly stepRunId: string; readonly at: string }>,
  ): Promise<ThumbnailProductionAuthority | null> {
    const runtime = await this.runtime(input);
    if (runtime === null) return null;
    const snapshot = await this.snapshots.findByStepRun({ stepRunId: runtime.resolved_step_run_id });
    if (
      snapshot === null ||
      snapshot.workflowRunId !== runtime.workflow_run_id ||
      snapshot.workspaceId !== runtime.workspace_id ||
      snapshot.productionRunId !== runtime.production_run_id ||
      snapshot.channelProfileId !== runtime.channel_profile_id
    ) {
      return unavailable("ResolvedAssetsOutputV1 is absent or scope-divergent.");
    }
    const presentation = await this.presentations.findForProduction({
      workspaceId: runtime.workspace_id,
      channelProfileId: runtime.channel_profile_id,
      productionRunId: runtime.production_run_id,
    });
    if (presentation === null) return null;
    if (canonicalizeJsonValue(presentation.rightsUseContext) !== canonicalizeJsonValue(normalizeRightsUseContextV1(snapshot.rightsUseContext))) return unavailable("Profile context differs from frozen resolution context.");

    for (const selection of snapshot.selections) {
      if (selection.outcome !== "ASSET" || selection.asset === null) continue;
      const version = await this.catalog.findExactThumbnailVersion({
        workspaceId: runtime.workspace_id,
        channelProfileId: runtime.channel_profile_id,
        assetVersionId: selection.asset.assetVersionId,
        useContext: snapshot.rightsUseContext,
      });
      if (version === null) continue;
      if (
        version.asset.id !== selection.asset.assetId ||
        version.asset.metadata.sha256 !== selection.asset.assetSha256 ||
        version.asset.assetType !== "IMAGE" ||
        !["image/png", "image/jpeg", "image/webp"].includes(version.asset.metadata.mimeType)
      ) {
        continue;
      }
      const decisions = version.rightsDecisions.filter((decision) =>
        this.matchesThumbnailDecision(decision, version.asset.id, version.assetVersionId, version.asset.metadata.sha256, runtime, snapshot.rightsUseContext),
      );
      if (decisions.length !== 1 || decisions[0] === undefined) continue;
      try {
        assertRightsDecisionAllowsUse({
          decision: decisions[0], assetVersionId: version.assetVersionId,
          workspaceId: runtime.workspace_id, channelProfileId: runtime.channel_profile_id,
          usePurpose: "THUMBNAIL_COMPOSITION", useContext: snapshot.rightsUseContext,
          at: input.at,
        });
      } catch {
        continue;
      }
      return Object.freeze({
        workspaceId: runtime.workspace_id,
        channelProfileId: runtime.channel_profile_id,
        productionRunId: runtime.production_run_id,
        workflowRunId: runtime.workflow_run_id,
        stepRunId: runtime.step_run_id,
        storyId: runtime.story_id,
        approvedStoryTitle: runtime.story_title,
        presentation,
        useContext: normalizeRightsUseContextV1(snapshot.rightsUseContext),
        template: officialThumbnailTemplateV1,
        resolvedAssets: { stepRunId: runtime.resolved_step_run_id, contentHash: snapshot.contentHash, selectionAuthorityId: selection.association.selectionAuthorityId, position: selection.association.position },
        asset: Object.freeze({
          assetId: version.asset.id,
          assetVersionId: version.assetVersionId,
          assetSha256: version.asset.metadata.sha256,
          objectKey: version.asset.metadata.objectKey,
          sizeBytes: version.asset.metadata.sizeBytes,
          mimeType: version.asset.metadata.mimeType as "image/png" | "image/jpeg" | "image/webp",
          rightsDecision: decisions[0],
        }),
      });
    }
    if (snapshot.selections.length === 0 || !snapshot.selections.every((selection) => selection.outcome === "TEMPLATE_ONLY" && selection.asset === null)) return null;
    const selection = snapshot.selections[0]!;
    return Object.freeze({
      workspaceId: runtime.workspace_id,
      channelProfileId: runtime.channel_profile_id,
      productionRunId: runtime.production_run_id,
      workflowRunId: runtime.workflow_run_id,
      stepRunId: runtime.step_run_id,
      storyId: runtime.story_id,
      approvedStoryTitle: runtime.story_title,
      presentation,
      useContext: normalizeRightsUseContextV1(snapshot.rightsUseContext),
      template: officialThumbnailTemplateV1,
      resolvedAssets: { stepRunId: runtime.resolved_step_run_id, contentHash: snapshot.contentHash, selectionAuthorityId: selection.association.selectionAuthorityId, position: selection.association.position },
      asset: null,
    });
  }

  private matchesThumbnailDecision(
    decision: RightsDecisionV1,
    assetId: string,
    assetVersionId: string,
    assetSha256: string,
    runtime: RuntimeRow,
    useContext: unknown,
  ): boolean {
    return decision.decision === "ALLOW" &&
      decision.usePurpose === "THUMBNAIL_COMPOSITION" &&
      decision.workspaceId === runtime.workspace_id &&
      decision.channelProfileId === runtime.channel_profile_id &&
      decision.assetId === assetId && decision.assetVersionId === assetVersionId &&
      decision.assetSha256 === assetSha256 &&
      canonicalizeJsonValue(decision.useContext) === canonicalizeJsonValue(useContext);
  }

  private async runtime(
    input: Readonly<{ readonly workflowRunId: string; readonly stepRunId: string }>,
  ): Promise<RuntimeRow | null> {
    const result = await this.pool.query<RuntimeRow>(
      `SELECT production.workspace_id, production.channel_profile_id,
          production.id AS production_run_id, workflow.id AS workflow_run_id,
          step.id AS step_run_id, production.story_id, story.title AS story_title,
          resolved.id AS resolved_step_run_id
       FROM workflow_runs AS workflow
       JOIN production_runs AS production ON production.workflow_run_id = workflow.id
         AND production.workspace_id = workflow.workspace_id
       JOIN step_runs AS step ON step.id = $2 AND step.workflow_run_id = workflow.id
         AND step.step_key = 'media.thumbnail' AND step.status = 'RUNNING'
       JOIN step_runs AS resolved ON resolved.workflow_run_id = workflow.id
         AND resolved.step_key = 'media.resolve_assets' AND resolved.status = 'SUCCEEDED'
         AND resolved.asset_resolution_snapshot IS NOT NULL
       JOIN stories AS story ON story.id = production.story_id
         AND story.workspace_id = production.workspace_id AND story.status = 'APPROVED'
       WHERE workflow.id = $1 AND workflow.status = 'RUNNING'
         AND production.status = 'RUNNING'`,
      [input.workflowRunId, input.stepRunId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      return unavailable("runtime or resolved-assets StepRun is ambiguous.");
    }
    return result.rows[0];
  }
}
