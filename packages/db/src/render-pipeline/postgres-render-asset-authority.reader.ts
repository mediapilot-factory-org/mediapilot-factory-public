import { applyRecordedRenderVarietyRecoveryV1 } from "@mediapilot/application";

import { readRenderVarietyRecovery, assertRenderVarietyRecoveryUse } from "./render-variety-recovery-evidence.js";
import {
  assetCatalogMaximumVersionsV1,
  assetCatalogRightsDecisionsPerScopeV1,
  canonicalizeJsonValue,
  type ApprovedRenderScriptAuthority,
  type FindRenderAssetSourcesInput,
  type FindResolvedRenderPlanAssetsInput,
  type RenderAssetAuthorityReader,
  type RenderAssetPhysicalSource,
  type ResolvedAssetsOutputV1,
  type ResolvedRenderPlanAssetAuthority,
} from "@mediapilot/application";
import {
  archiveVideoAdmissionAllowsUseV1,
  assertRightsDecisionAllowsUse,
  createRenderPlanV1,
  type RenderPlanFreezeAssetV1,
  type RightsDecisionV1,
  type SceneAssetSelectionV1,
} from "@mediapilot/domain";
import type { Pool, QueryResultRow } from "pg";

import { PostgresAssetCatalogRepository } from "../media-production/postgres-asset-catalog.repository.js";
import { PostgresAssetResolutionSnapshotRepository } from "../media-production/postgres-asset-resolution-snapshot.repository.js";

interface ResolutionStepRow extends QueryResultRow {
  readonly id: string;
}

type CatalogVersion = Awaited<
  ReturnType<PostgresAssetCatalogRepository["listKnownVersions"]>
>[number];

function mismatch(message: string): never {
  throw new Error(`ResolvedAssets authority mismatch: ${message}`);
}

function sameContext(left: unknown, right: unknown): boolean {
  return canonicalizeJsonValue(left) === canonicalizeJsonValue(right);
}

function exactDecision(
  version: CatalogVersion,
  ref: Readonly<{
    rightsDecisionId: string;
    rightsDecisionHash: string;
  }>,
  usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE",
  snapshot: ResolvedAssetsOutputV1,
): RightsDecisionV1 {
  const matches = version.rightsDecisions.filter(
    (decision) =>
      decision.decisionId === ref.rightsDecisionId &&
      decision.decisionHash === ref.rightsDecisionHash &&
      decision.usePurpose === usePurpose,
  );
  if (matches.length !== 1 || matches[0] === undefined) {
    return mismatch(`the exact ${usePurpose} RightsDecision is absent or ambiguous.`);
  }
  const decision = matches[0];
  if (
    decision.assetId !== version.asset.id ||
    decision.assetVersionId !== version.assetVersionId ||
    decision.assetSha256 !== version.asset.metadata.sha256 ||
    decision.workspaceId !== snapshot.workspaceId ||
    decision.channelProfileId !== snapshot.channelProfileId ||
    !sameContext(decision.useContext, snapshot.rightsUseContext)
  ) {
    return mismatch(`the exact ${usePurpose} RightsDecision scope diverges from the durable snapshot.`);
  }
  assertRightsDecisionAllowsUse({
    decision,
    assetVersionId: version.assetVersionId,
    workspaceId: snapshot.workspaceId,
    channelProfileId: snapshot.channelProfileId,
    usePurpose,
    useContext: snapshot.rightsUseContext,
    at: snapshot.evaluatedAt,
  });
  return decision;
}

function assertCatalogAsset(
  version: CatalogVersion,
  selection: Extract<ResolvedAssetsOutputV1["selections"][number], { outcome: "ASSET" }> | ResolvedAssetsOutputV1["selections"][number],
): asserts selection is ResolvedAssetsOutputV1["selections"][number] & {
  readonly outcome: "ASSET";
  readonly searchAuthority: NonNullable<ResolvedAssetsOutputV1["selections"][number]["searchAuthority"]>;
  readonly asset: NonNullable<ResolvedAssetsOutputV1["selections"][number]["asset"]>;
} {
  if (selection.outcome !== "ASSET" || selection.searchAuthority === null || selection.asset === null) {
    return mismatch("an ASSET selection is incomplete.");
  }
  const { asset } = selection;
  const ingestion = version.ingestionDecision;
  if (
    version.asset.id !== asset.assetId ||
    version.assetVersionId !== asset.assetVersionId ||
    version.asset.workspaceId.trim() === "" ||
    version.asset.metadata.sha256 !== asset.assetSha256 ||
    ingestion === null ||
    ingestion.status !== "APPROVED" ||
    !ingestion.usable ||
    ingestion.workspaceId !== version.asset.workspaceId ||
    ingestion.assetVersionId !== version.assetVersionId ||
    ingestion.assetType !== version.asset.assetType ||
    ingestion.sha256 !== version.asset.metadata.sha256 ||
    ingestion.sizeBytes !== version.asset.metadata.sizeBytes ||
    ingestion.detectedMimeType !== version.asset.metadata.mimeType ||
    ingestion.destinationObjectKey !== version.asset.metadata.objectKey
  ) {
    return mismatch("the selected AssetVersion diverges from approved durable catalog evidence.");
  }
  const parent = asset.derivativeParent;
  const derivative = version.derivative;
  if (
    (parent === null) !== (derivative === null) ||
    (parent !== null && derivative !== null && (
      derivative.workspaceId !== version.asset.workspaceId ||
      derivative.derivativeAsset.id !== version.asset.id ||
      derivative.derivativeAsset.metadata.sha256 !== version.asset.metadata.sha256 ||
      derivative.parentAssetId !== parent.parentAssetId ||
      derivative.parentAssetVersionId !== parent.parentAssetVersionId ||
      derivative.parentAssetSha256 !== parent.parentAssetSha256
    ))
  ) {
    return mismatch("the selected derivative parentage diverges from durable catalog evidence.");
  }
}

function assertSnapshotScope(
  snapshot: ResolvedAssetsOutputV1,
  input: Readonly<{
    runtime: FindResolvedRenderPlanAssetsInput["runtime"];
    script: Pick<ApprovedRenderScriptAuthority, "id" | "outputHash">;
  }>,
): void {
  if (
    snapshot.workflowRunId !== input.runtime.workflowRunId ||
    snapshot.workspaceId !== input.runtime.workspaceId ||
    snapshot.productionRunId !== input.runtime.productionRunId ||
    snapshot.channelProfileId !== input.runtime.channelProfileId ||
    snapshot.scriptVersionId !== input.script.id ||
    snapshot.scriptOutputHash !== input.script.outputHash
  ) {
    return mismatch("snapshot WorkflowRun/Workspace/ProductionRun/ChannelProfile/Script identity is not exact.");
  }
}

export class PostgresRenderAssetAuthorityReader
  implements RenderAssetAuthorityReader {
  private readonly snapshots: PostgresAssetResolutionSnapshotRepository;
  private readonly catalog: PostgresAssetCatalogRepository;

  public constructor(private readonly pool: Pool) {
    this.snapshots = new PostgresAssetResolutionSnapshotRepository(pool);
    this.catalog = new PostgresAssetCatalogRepository(pool);
  }

  public async findResolvedForBuild(
    input: FindResolvedRenderPlanAssetsInput,
  ): Promise<ResolvedRenderPlanAssetAuthority | null> {
    const snapshot = await this.snapshotForWorkflow(input.runtime.workflowRunId);
    if (snapshot === null) return null;
    assertSnapshotScope(snapshot, input);
    return this.materialize(snapshot, input.script, input.narrativeTiming.units);
  }

  public async findPhysicalSourcesForRender(
    input: FindRenderAssetSourcesInput,
  ): Promise<readonly RenderAssetPhysicalSource[]> {
    const snapshot = await this.snapshotForWorkflow(input.runtime.workflowRunId);
    if (snapshot === null) return mismatch("the durable media.resolve_assets snapshot is absent.");
    const plan = input.freeze.frozenRenderPlan;
    assertSnapshotScope(snapshot, {
      runtime: input.runtime,
      script: { id: plan.scriptVersionId, outputHash: plan.scriptContentHash },
    });
    const versions = await this.catalogVersions(snapshot);
    let resolved = await this.materialize(
      snapshot,
      {
        id: plan.scriptVersionId,
        workspaceId: input.runtime.workspaceId,
        storyId: input.runtime.storyId,
        status: "APPROVED",
        outputHash: plan.scriptContentHash,
        units: plan.narrativeTiming.units.map(({ scriptUnitId, position }) => ({ id: scriptUnitId, position })),
      },
      plan.narrativeTiming.units,
      versions,
    );
    const recovery = await readRenderVarietyRecovery(this.pool, input.runtime.workflowRunId);
    if (recovery !== null) {
      assertRenderVarietyRecoveryUse(recovery, input.runtime, snapshot);
      if (input.freeze.freezeContentHash !== recovery.evidence.expectedFreezeHash || input.freeze.freezeIdentity !== recovery.evidence.expectedFreezeIdentity) {
        return mismatch("physical sources require the exact recovered freeze.");
      }
      const { schemaVersion: _schema, contentHash: _hash, ...original } = input.freeze.sourceRenderPlan;
      const source = createRenderPlanV1({ ...original, scenes: resolved.scenes });
      resolved = applyRecordedRenderVarietyRecoveryV1(recovery.evidence, source, resolved);
    }
    this.assertFreezeMatchesResolved(input, resolved);
    const storyboardScenes = new Map(resolved.scenes.filter((scene) => scene.storyboard !== undefined).map((scene) => [scene.sceneId, scene.storyboard!]));
    const byVersion = new Map(versions.map((version) => [version.assetVersionId, version]));
    return Object.freeze(resolved.assets.map((selected): RenderAssetPhysicalSource => {
      const version = byVersion.get(selected.assetVersionId);
      if (version === undefined) return mismatch("the selected AssetVersion is absent from the durable catalog.");
      const mimeType = version.asset.metadata.mimeType;
      const storyboard = storyboardScenes.get(selected.sceneId);
      const interval = storyboard?.shots.find((shot) => shot.usageSlot === selected.usageSlot)?.videoInterval;
      const decision = version.ingestionDecision;
      if ((mimeType !== "image/jpeg" && mimeType !== "image/png" && mimeType !== "image/webp" && mimeType !== "video/mp4") ||
        (mimeType === "video/mp4") !== (interval !== undefined)) {
        return mismatch("the selected physical render source is not compatible with its exact storyboard shot.");
      }
      const archiveVideo = interval !== undefined && decision?.schemaVersion === "direct-video-asset-ingestion-decision.v1" &&
        archiveVideoAdmissionAllowsUseV1(decision, selected.rightsDecision, interval)
        ? { authorizedInterval: decision.authorizedVideoInterval, rightsEvidenceSha256: decision.rightsEvidenceSha256 } : undefined;
      if (interval !== undefined && archiveVideo === undefined) return mismatch("archive video source lacks exact rights for its frozen interval.");
      const author = version.asset.provenance.author;
      const attribution = author.status === "KNOWN" ? author.value : null;
      if (storyboard !== undefined && (
        attribution === null || storyboard.shots.find((shot) => shot.usageSlot === selected.usageSlot)?.attribution !== attribution
      )) {
        return mismatch("the expected storyboard image attribution diverges from the frozen catalog credit.");
      }
      return Object.freeze({
        sceneId: selected.sceneId,
        ...(storyboard === undefined ? {} : { usageSlot: selected.usageSlot, attribution: attribution! }),
        assetId: selected.assetId,
        assetVersionId: selected.assetVersionId,
        assetSha256: selected.assetSha256,
        rightsDecisionId: selected.rightsDecision.decisionId,
        rightsDecisionHash: selected.rightsDecision.decisionHash,
        objectKey: version.asset.metadata.objectKey,
        mimeType,
        ...(archiveVideo === undefined ? {} : { archiveVideo: Object.freeze(archiveVideo) }),
        sizeBytes: version.asset.metadata.sizeBytes,
      });
    }));
  }

  private async snapshotForWorkflow(
    workflowRunId: string,
  ): Promise<ResolvedAssetsOutputV1 | null> {
    const result = await this.pool.query<ResolutionStepRow>(
      `SELECT id
       FROM step_runs
       WHERE workflow_run_id = $1
         AND step_key = 'media.resolve_assets'
         AND status = 'SUCCEEDED'
         AND asset_resolution_snapshot IS NOT NULL
       ORDER BY created_at, id`,
      [workflowRunId],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      return mismatch("the WorkflowRun has an ambiguous durable media.resolve_assets StepRun.");
    }
    const snapshot = await this.snapshots.findByStepRun({ stepRunId: result.rows[0].id });
    if (snapshot === null || snapshot.stepRunId !== result.rows[0].id) {
      return mismatch("the durable snapshot envelope is absent or divergent.");
    }
    return snapshot;
  }

  private async catalogVersions(
    snapshot: ResolvedAssetsOutputV1,
  ): Promise<readonly CatalogVersion[]> {
    const versions = await this.catalog.listKnownVersions({
      workspaceId: snapshot.workspaceId,
      channelProfileId: snapshot.channelProfileId,
      rightsUseContext: snapshot.rightsUseContext,
      maximumVersions: assetCatalogMaximumVersionsV1 + 1,
      maximumRightsDecisionsPerScope: assetCatalogRightsDecisionsPerScopeV1,
    });
    if (versions.length > assetCatalogMaximumVersionsV1) {
      return mismatch("the durable catalog exceeds the exact S10BIS-012 bound.");
    }
    const ids = versions.map(({ assetVersionId }) => assetVersionId);
    if (new Set(ids).size !== ids.length) return mismatch("the durable catalog has duplicate AssetVersion identities.");
    return versions;
  }

  private async materialize(
    snapshot: ResolvedAssetsOutputV1,
    script: ApprovedRenderScriptAuthority,
    timingUnits: readonly Readonly<{
      scriptUnitId: string;
      position: number;
      startMs: number;
      endMs: number;
    }>[],
    availableVersions?: readonly CatalogVersion[],
  ): Promise<ResolvedRenderPlanAssetAuthority> {
    if (
      snapshot.selections.length !== script.units.length ||
      snapshot.selections.length !== timingUnits.length
    ) {
      return mismatch("snapshot selections do not exactly cover ScriptVersion and NarrativeTiming.");
    }
    const versions = availableVersions ?? await this.catalogVersions(snapshot);
    const byVersion = new Map(versions.map((version) => [version.assetVersionId, version]));
    const scenes = [];
    const sceneSelections: SceneAssetSelectionV1[] = [];
    const assets: RenderPlanFreezeAssetV1[] = [];
    for (const [index, selection] of snapshot.selections.entries()) {
      const scriptUnit = script.units[index];
      const timing = timingUnits[index];
      const association = selection.association;
      if (
        scriptUnit === undefined || timing === undefined ||
        association.position !== index + 1 ||
        association.position !== scriptUnit.position ||
        association.position !== timing.position ||
        association.scriptUnitId !== scriptUnit.id ||
        association.scriptUnitId !== timing.scriptUnitId ||
        association.selectionAuthorityId !== `scene-v1-${String(index + 1).padStart(6, "0")}`
      ) {
        return mismatch("scene association does not exactly match ScriptVersion and NarrativeTiming.");
      }
      if (selection.outcome === "TEMPLATE_ONLY") {
        if (selection.asset !== null || selection.searchAuthority !== null) {
          return mismatch("TEMPLATE_ONLY selection invented Asset evidence.");
        }
        sceneSelections.push(Object.freeze({
          sceneId: association.selectionAuthorityId,
          outcome: "TEMPLATE_ONLY",
          reasonCode: "NO_ELIGIBLE_ASSET",
          asset: null,
        }));
        scenes.push(Object.freeze({
          sceneId: association.selectionAuthorityId,
          position: association.position,
          startMs: timing.startMs,
          endMs: timing.endMs,
          durationMs: timing.endMs - timing.startMs,
          narrativeUnitIds: Object.freeze([association.scriptUnitId]),
          layoutId: null,
          assets: Object.freeze([]),
        }));
        continue;
      }
      const storyboard = snapshot.storyboard?.units[index];
      const shots = storyboard === undefined ? [selection] :
        storyboard.shots.map((shot) => ({ ...selection, ...shot }));
      const sceneAssets = shots.map((shot, shotIndex) => {
        const selected = shot.asset;
        if (selected === null || shot.searchAuthority === null) {
          return mismatch("ASSET selection is missing separate SEARCH or RENDER_PLAN_FREEZE evidence.");
        }
        const version = byVersion.get(selected.assetVersionId);
        if (version === undefined) return mismatch("selected AssetVersion is absent from the durable catalog.");
        assertCatalogAsset(version, shot);
        const searchDecision = exactDecision(version, shot.searchAuthority, "SEARCH", snapshot);
        const freezeDecision = exactDecision(version, selected, "RENDER_PLAN_FREEZE", snapshot);
        const storyShot = storyboard?.scene.shots[shotIndex];
        const interval = storyShot?.videoInterval;
        if ((version.asset.assetType === "VIDEO_CLIP") !== (interval !== undefined) ||
            (interval !== undefined && (!archiveVideoAdmissionAllowsUseV1(version.ingestionDecision, searchDecision, interval) ||
              !archiveVideoAdmissionAllowsUseV1(version.ingestionDecision, freezeDecision, interval)))) {
          return mismatch("archive video must bind an authorized interval to both exact rights decisions.");
        }
        const usageSlot = storyShot?.usageSlot ?? association.usageSlot;
        if (shotIndex === 0) sceneSelections.push(Object.freeze({
          sceneId: association.selectionAuthorityId,
          outcome: "ASSET",
          reasonCode: null,
          asset: selected,
        }));
        assets.push(Object.freeze({
          sceneId: association.selectionAuthorityId,
          usageSlot,
          assetId: selected.assetId,
          assetVersionId: selected.assetVersionId,
          assetSha256: selected.assetSha256,
          rightsDecision: freezeDecision,
          derivative: version.derivative,
        }));
        return Object.freeze({
          usageSlot,
          assetVersionId: selected.assetVersionId,
          assetSha256: selected.assetSha256,
          rightsDecisionId: freezeDecision.decisionId,
          rightsDecisionHash: freezeDecision.decisionHash,
        });
      });
      scenes.push(Object.freeze({
        sceneId: association.selectionAuthorityId,
        position: association.position,
        startMs: timing.startMs,
        endMs: timing.endMs,
        durationMs: timing.endMs - timing.startMs,
        narrativeUnitIds: Object.freeze([association.scriptUnitId]),
        layoutId: null,
        assets: Object.freeze(sceneAssets),
        ...(storyboard === undefined ? {} : { storyboard: storyboard.scene }),
      }));
    }
    return Object.freeze({
      resolvedAt: snapshot.evaluatedAt,
      scenes: Object.freeze(scenes),
      sceneSelections: Object.freeze(sceneSelections),
      assets: Object.freeze(assets.sort((left, right) => {
        const leftKey = left.sceneId + "\u0000" + left.usageSlot;
        const rightKey = right.sceneId + "\u0000" + right.usageSlot;
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
      })),
    });
  }

  private assertFreezeMatchesResolved(
    input: FindRenderAssetSourcesInput,
    resolved: ResolvedRenderPlanAssetAuthority,
  ): void {
    const freeze = input.freeze;
    if (
      canonicalizeJsonValue(freeze.frozenRenderPlan.scenes) !== canonicalizeJsonValue(resolved.scenes) ||
      canonicalizeJsonValue(freeze.sceneSelections) !== canonicalizeJsonValue(resolved.sceneSelections) ||
      canonicalizeJsonValue(freeze.assets) !== canonicalizeJsonValue(resolved.assets)
    ) {
      return mismatch("the frozen RenderPlan asset graph diverges from its immutable 012 snapshot and catalog evidence.");
    }
  }
}
