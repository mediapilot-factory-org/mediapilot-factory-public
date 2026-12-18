import {
  AssetCatalogIntegrityError,
  assetCatalogMaximumVersionsV1,
  assetCatalogRightsDecisionsPerScopeV1,
  canonicalizeJsonValue,
  type RecordDirectImagePublicationAdmissionV1,
  type AssetCatalogReader,
  type AssetCatalogVersionV1,
  type ListAssetCatalogVersionsInput,
} from "@mediapilot/application";
import {
  createAsset,
  assertRightsDecisionAllowsUse,
  recordHumanRightsDecisionV1,
  normalizeRightsUseContextV1,
  rehydrateAssetDerivativeV1,
  rehydrateAssetCatalogIngestionDecisionV1,
  rehydrateRightsDecisionV1,
  type Asset,
  type AssetCatalogIngestionDecisionV1,
  type AssetDerivativeV1,
  type RightsDecisionV1,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

interface AssetCatalogRow extends QueryResultRow {
  readonly asset_version_id: string;
  readonly asset_id: string;
  readonly workspace_id: string;
  readonly asset_snapshot: unknown;
  readonly tags: unknown;
  readonly entities: unknown;
  readonly provenance_complete: boolean;
  readonly ingestion_decision_snapshot: unknown | null;
  readonly derivative_snapshot: unknown | null;
  readonly rights_decisions: unknown;
}

export interface RecordAssetCatalogVersionInput
  extends AssetCatalogVersionV1 {}

function rollback(client: PoolClient): Promise<unknown> {
  return client.query("ROLLBACK").catch(() => undefined);
}

function labels(value: readonly string[], field: string): readonly string[] {
  if (!Array.isArray(value) || value.length > 32) {
    throw new Error(`${field} must be a bounded array.`);
  }
  const normalized = value.map((item) => {
    if (
      typeof item !== "string" ||
      item.trim() === "" ||
      item !== item.trim() ||
      item.length > 128
    ) {
      throw new Error(`${field} contains invalid text.`);
    }
    return item.toLocaleLowerCase("fr-FR");
  }).sort();
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(`${field} must contain unique labels.`);
  }
  return Object.freeze(normalized);
}

function assetSnapshot(asset: Asset): Readonly<Record<string, unknown>> {
  return Object.freeze({
    id: asset.id,
    workspaceId: asset.workspaceId,
    assetType: asset.assetType,
    title: asset.title,
    metadata: asset.metadata,
    provenance: Object.freeze({
      ...asset.provenance,
      occurredAt: Object.freeze({
        status: asset.provenance.occurredAt.status,
        value:
          asset.provenance.occurredAt.value?.toISOString() ?? null,
      }),
    }),
    createdAt: asset.createdAt.toISOString(),
  });
}

function exactObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function rehydrateAsset(value: unknown): Asset {
  const input = exactObject(value, "Asset snapshot");
  const provenance = exactObject(input.provenance, "Asset provenance");
  const occurredAt = exactObject(
    provenance.occurredAt,
    "Asset provenance occurredAt",
  );
  const createdAt = new Date(input.createdAt as string);
  const occurredAtValue = occurredAt.value === null
    ? null
    : new Date(occurredAt.value as string);
  return createAsset({
    id: input.id as string,
    workspaceId: input.workspaceId as string,
    assetType: input.assetType as Asset["assetType"],
    title: input.title as string,
    metadata: input.metadata as Asset["metadata"],
    provenance: {
      ...(provenance as unknown as Asset["provenance"]),
      occurredAt: {
        status: occurredAt.status as Asset["provenance"]["occurredAt"]["status"],
        value: occurredAtValue,
      },
    },
    createdAt,
  });
}

function parseRights(value: unknown): readonly RightsDecisionV1[] {
  if (!Array.isArray(value)) {
    throw new Error("Asset RightsDecision list is invalid.");
  }
  if (value.length > assetCatalogRightsDecisionsPerScopeV1 * 2) {
    throw new Error("Asset RightsDecision list exceeds the bounded exact-scope contract.");
  }
  return Object.freeze(value.map(rehydrateRightsDecisionV1));
}

function parseLabels(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`${field} is invalid.`);
  }
  return labels(value, field);
}

function parseRow(row: AssetCatalogRow): AssetCatalogVersionV1 {
  const asset = rehydrateAsset(row.asset_snapshot);
  if (
    row.asset_version_id.trim() === "" ||
    asset.workspaceId !== row.workspace_id ||
    typeof row.provenance_complete !== "boolean"
  ) {
    throw new Error("Asset catalog identity is invalid.");
  }
  const ingestionDecision = row.ingestion_decision_snapshot === null
      ? null
      : rehydrateAssetCatalogIngestionDecisionV1(
        row.ingestion_decision_snapshot as AssetCatalogIngestionDecisionV1,
      );
  if (
    ingestionDecision !== null &&
    (
      ingestionDecision.assetVersionId !== row.asset_version_id ||
      ingestionDecision.workspaceId !== row.workspace_id
    )
  ) {
    throw new Error("Asset ingestion authority diverges from its catalog identity.");
  }
  const rightsDecisions = parseRights(row.rights_decisions);
  if (
    rightsDecisions.some(
      (decision) =>
        decision.assetVersionId !== row.asset_version_id ||
        decision.assetId !== asset.id ||
        decision.workspaceId !== row.workspace_id ||
        decision.assetSha256 !== asset.metadata.sha256,
    )
  ) {
    throw new Error("Asset RightsDecision evidence diverges from its catalog identity.");
  }
  const derivative = row.derivative_snapshot === null
    ? null
    : rehydrateAssetDerivativeV1(row.derivative_snapshot);
  return Object.freeze({
    assetVersionId: row.asset_version_id,
    asset,
    tags: parseLabels(row.tags, "Asset catalog tags"),
    entities: parseLabels(row.entities, "Asset catalog entities"),
    provenanceComplete: row.provenance_complete,
    ingestionDecision,
    rightsDecisions,
    derivative,
  });
}

function sameJson(left: unknown, right: unknown): boolean {
  return canonicalizeJsonValue(left) === canonicalizeJsonValue(right);
}

async function requireExactVersion(
  client: PoolClient,
  input: Readonly<{
    assetVersionId: string;
    assetId: string;
    workspaceId: string;
    assetSnapshot: unknown;
    tags: readonly string[];
    entities: readonly string[];
    provenanceComplete: boolean;
    ingestionDecision: AssetCatalogIngestionDecisionV1 | null;
    derivative: AssetDerivativeV1 | null;
  }>,
): Promise<void> {
  const result = await client.query<AssetCatalogRow>(
    `
      SELECT
        asset_version_id, asset_id, workspace_id, asset_snapshot,
        tags, entities, provenance_complete,
        ingestion_decision_snapshot, derivative_snapshot,
        '[]'::jsonb AS rights_decisions
      FROM asset_catalog_versions
      WHERE asset_version_id = $1
    `,
    [input.assetVersionId],
  );
  const row = result.rows[0];
  if (!row) throw new Error("AssetVersion persistence could not be reconciled.");
  if (
    row.asset_id !== input.assetId ||
    row.workspace_id !== input.workspaceId ||
    !sameJson(row.asset_snapshot, input.assetSnapshot) ||
    !sameJson(row.tags, input.tags) ||
    !sameJson(row.entities, input.entities) ||
    row.provenance_complete !== input.provenanceComplete ||
    !sameJson(row.ingestion_decision_snapshot, input.ingestionDecision) ||
    !sameJson(row.derivative_snapshot, input.derivative)
  ) {
    throw new AssetCatalogIntegrityError("AssetVersion id is already bound to divergent catalog evidence.");
  }
}

export class PostgresAssetCatalogRepository
  implements AssetCatalogReader {
  public constructor(private readonly pool: Pool) {}

  public async recordKnownVersion(
    input: RecordAssetCatalogVersionInput,
  ): Promise<void> {
    const asset = createAsset(input.asset);
    const assetVersionId = input.assetVersionId.trim();
    if (assetVersionId === "" || assetVersionId.length > 256) {
      throw new Error("assetVersionId is invalid.");
    }
    const normalizedTags = labels(input.tags, "tags");
    const normalizedEntities = labels(input.entities, "entities");
    const ingestion = input.ingestionDecision === null
      ? null
      : rehydrateAssetCatalogIngestionDecisionV1(input.ingestionDecision);
    if (
      ingestion !== null &&
      (
        ingestion.assetVersionId !== assetVersionId ||
        ingestion.workspaceId !== asset.workspaceId
      )
    ) {
      throw new Error("Asset ingestion decision scope is invalid.");
    }
    const derivative = input.derivative === null
      ? null
      : rehydrateAssetDerivativeV1(input.derivative);
    const rights = input.rightsDecisions.map(rehydrateRightsDecisionV1);
    if (
      rights.some(
        (decision) =>
          decision.assetVersionId !== assetVersionId ||
          decision.assetId !== asset.id ||
          decision.workspaceId !== asset.workspaceId ||
          decision.assetSha256 !== asset.metadata.sha256,
      )
    ) {
      throw new Error("Asset RightsDecision scope is invalid.");
    }
    const snapshot = assetSnapshot(asset);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `
          INSERT INTO asset_catalog_versions (
            asset_version_id, asset_id, workspace_id,
            asset_snapshot, tags, entities, provenance_complete,
            ingestion_decision_snapshot, derivative_snapshot
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          ON CONFLICT DO NOTHING
        `,
        [
          assetVersionId,
          asset.id,
          asset.workspaceId,
          snapshot,
          JSON.stringify(normalizedTags),
          JSON.stringify(normalizedEntities),
          input.provenanceComplete,
          ingestion,
          derivative,
        ],
      );
      await requireExactVersion(client, {
        assetVersionId,
        assetId: asset.id,
        workspaceId: asset.workspaceId,
        assetSnapshot: snapshot,
        tags: normalizedTags,
        entities: normalizedEntities,
        provenanceComplete: input.provenanceComplete,
        ingestionDecision: ingestion,
        derivative,
      });
      for (const decision of rights) {
        await client.query(
          `
            INSERT INTO asset_catalog_rights_decisions (
              decision_id, asset_version_id, workspace_id,
              channel_profile_id, use_purpose, use_context_snapshot,
              decision_hash, decision_snapshot, evaluated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (decision_id) DO NOTHING
          `,
          [
            decision.decisionId,
            assetVersionId,
            asset.workspaceId,
            decision.channelProfileId,
            decision.usePurpose,
            decision.useContext,
            decision.decisionHash,
            decision,
            decision.evaluatedAt,
          ],
        );
        const persisted = await client.query<{
          decision_hash: string;
          decision_snapshot: unknown;
        }>(
          `
            SELECT decision_hash, decision_snapshot
            FROM asset_catalog_rights_decisions
            WHERE decision_id = $1
          `,
          [decision.decisionId],
        );
        const row = persisted.rows[0];
        if (!row) throw new Error("RightsDecision persistence could not be reconciled.");
        if (
          row.decision_hash !== decision.decisionHash ||
          !sameJson(row.decision_snapshot, decision)
        ) {
          throw new AssetCatalogIntegrityError("RightsDecision id is already bound to divergent catalog evidence.");
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }


  /** Atomically append one purpose/context authority and its durable OWNER audit. */
  public async recordPublicationAdmission(input: RecordDirectImagePublicationAdmissionV1): Promise<"RECORDED" | "REPLAYED"> {
    const version = input.version;
    const asset = createAsset(version.asset);
    const decision = rehydrateRightsDecisionV1(input.decision);
    const { contentHash: humanHash, ...humanInput } = input.humanDecision;
    const human = recordHumanRightsDecisionV1(humanInput);
    const evidenceRef = decision.evidenceRefs.find(ref => ref.evidenceId === human.evidenceIds[0]);
    if (decision.channelProfileId === null || decision.usePurpose !== "PUBLICATION" || decision.decision !== "ALLOW" || decision.decidedByType !== "HUMAN" ||
      decision.assetVersionId !== version.assetVersionId || decision.assetId !== asset.id ||
      decision.assetSha256 !== asset.metadata.sha256 || decision.workspaceId !== asset.workspaceId ||
      decision.decidedById !== input.actorId || human.decidedBy !== input.actorId || human.contentHash !== humanHash ||
      human.usePurpose !== "PUBLICATION" || human.assetVersionId !== version.assetVersionId ||
      human.workspaceId !== asset.workspaceId || human.channelProfileId !== decision.channelProfileId ||
      !sameJson(human.useContext, decision.useContext) || human.decision !== "ALLOW" ||
      decision.humanDecisionRef?.decisionId !== human.decisionId ||
      decision.humanDecisionRef?.decisionVersion !== human.decisionVersion ||
      decision.humanDecisionRef?.decisionHash !== human.contentHash ||
      decision.evidenceRefs.length !== 1 || evidenceRef?.contentHash !== input.evidence.sha256 ||
      !/^[0-9a-f]{64}$/u.test(input.requestHash) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(input.admissionId)) {
      throw new AssetCatalogIntegrityError("PUBLICATION admission is not bound to its exact OWNER, media, purpose and evidence.");
    }
    assertRightsDecisionAllowsUse({ decision, workspaceId: asset.workspaceId, channelProfileId: decision.channelProfileId,
      assetVersionId: version.assetVersionId, usePurpose: "PUBLICATION", useContext: decision.useContext, at: decision.evaluatedAt });
    const summary = {
      schemaVersion: "direct-image-publication-admission.v1", admissionId: input.admissionId,
      actorId: input.actorId, requestHash: input.requestHash, assetVersionId: version.assetVersionId,
      assetSha256: asset.metadata.sha256, decision, humanDecision: human,
      evidence: input.evidence, parentEvidence: input.parentEvidence,
    };
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`publication-request:${asset.workspaceId}:${input.admissionId}`]);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`publication-scope:${asset.workspaceId}:${version.assetVersionId}:${decision.channelProfileId}:${canonicalizeJsonValue(decision.useContext)}`]);
      const present = await client.query("SELECT asset_version_id FROM asset_catalog_versions WHERE workspace_id=$1 AND asset_version_id=$2 FOR UPDATE", [asset.workspaceId, version.assetVersionId]);
      if (present.rows.length !== 1) throw new AssetCatalogIntegrityError("PUBLICATION requires an already catalogued exact AssetVersion.");
      await requireExactVersion(client, {
        assetVersionId: version.assetVersionId, assetId: asset.id, workspaceId: asset.workspaceId,
        assetSnapshot: assetSnapshot(asset), tags: labels(version.tags, "tags"), entities: labels(version.entities, "entities"),
        provenanceComplete: version.provenanceComplete, ingestionDecision: version.ingestionDecision, derivative: version.derivative,
      });
      const prior = await client.query<{ after_summary: unknown }>(
        "SELECT after_summary FROM audit_logs WHERE workspace_id=$1 AND action='DIRECT_IMAGE_PUBLICATION_ADMITTED' AND resource_type='ASSET_VERSION' AND resource_id=$2 FOR UPDATE",
        [asset.workspaceId, input.admissionId],
      );
      const scoped = await client.query<{ decision_snapshot: unknown; decision_hash: string }>(
        "SELECT decision_snapshot,decision_hash FROM asset_catalog_rights_decisions WHERE workspace_id=$1 AND channel_profile_id=$2 AND asset_version_id=$3 AND use_purpose='PUBLICATION' AND use_context_snapshot=$4::jsonb",
        [asset.workspaceId, decision.channelProfileId, version.assetVersionId, JSON.stringify(decision.useContext)],
      );
      if (prior.rows.length > 0) {
        if (prior.rows.length !== 1 || !sameJson(prior.rows[0]!.after_summary, summary) ||
          scoped.rows.length !== 1 || scoped.rows[0]!.decision_hash !== decision.decisionHash ||
          !sameJson(scoped.rows[0]!.decision_snapshot, decision)) {
          throw new AssetCatalogIntegrityError("PUBLICATION replay conflicts with its immutable audit or scoped Rights.");
        }
        await client.query("COMMIT");
        return "REPLAYED";
      }
      if (scoped.rows.length !== 0) throw new AssetCatalogIntegrityError("PUBLICATION context already has an independent authority; it cannot be silently replaced.");
      await client.query(`
        INSERT INTO asset_catalog_rights_decisions (
          decision_id,asset_version_id,workspace_id,channel_profile_id,use_purpose,
          use_context_snapshot,decision_hash,decision_snapshot,evaluated_at
        ) VALUES ($1,$2,$3,$4,'PUBLICATION',$5,$6,$7,$8) ON CONFLICT (decision_id) DO NOTHING`,
        [decision.decisionId,version.assetVersionId,asset.workspaceId,decision.channelProfileId,
          decision.useContext,decision.decisionHash,decision,decision.evaluatedAt]);
      const saved = await client.query<{ decision_snapshot: unknown; decision_hash: string }>(
        "SELECT decision_snapshot,decision_hash FROM asset_catalog_rights_decisions WHERE decision_id=$1", [decision.decisionId]);
      if (saved.rows.length !== 1 || saved.rows[0]!.decision_hash !== decision.decisionHash ||
        !sameJson(saved.rows[0]!.decision_snapshot, decision)) throw new AssetCatalogIntegrityError("PUBLICATION decision identifier is bound to divergent authority.");
      await client.query(`
        INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary,created_at)
        VALUES (gen_random_uuid(),$1,'USER',$2,'DIRECT_IMAGE_PUBLICATION_ADMITTED','ASSET_VERSION',$3,$4,$5::jsonb,$6)`,
        [asset.workspaceId,input.actorId,input.admissionId,input.correlationId,JSON.stringify(summary),decision.evaluatedAt]);
      await client.query("COMMIT");
      return "RECORDED";
    } catch (error) { await rollback(client); throw error; }
    finally { client.release(); }
  }

  public async listKnownVersions(
    input: ListAssetCatalogVersionsInput,
  ): Promise<readonly AssetCatalogVersionV1[]> {
    if (
      input.workspaceId.trim() === "" ||
      !Number.isSafeInteger(input.maximumVersions) ||
      input.maximumVersions < 1 ||
      input.maximumVersions > assetCatalogMaximumVersionsV1 + 1 ||
      input.channelProfileId.trim() === "" ||
      input.maximumRightsDecisionsPerScope !==
        assetCatalogRightsDecisionsPerScopeV1
    ) {
      throw new Error("Asset catalog query is invalid.");
    }
    const rightsUseContext = normalizeRightsUseContextV1(input.rightsUseContext);
    const result = await this.pool.query<AssetCatalogRow>(
      `
        SELECT
          version.asset_version_id,
          version.asset_id,
          version.workspace_id,
          version.asset_snapshot,
          version.tags,
          version.entities,
          version.provenance_complete,
          version.ingestion_decision_snapshot,
          version.derivative_snapshot,
          COALESCE((
            SELECT jsonb_agg(
              bounded.decision_snapshot
              ORDER BY bounded.use_purpose,
                bounded.evaluated_at DESC,
                bounded.decision_id
            )
            FROM (
              (
                SELECT
                  rights.decision_snapshot,
                  rights.use_purpose,
                  rights.evaluated_at,
                  rights.decision_id
                FROM asset_catalog_rights_decisions AS rights
                WHERE rights.asset_version_id = version.asset_version_id
                  AND rights.workspace_id = version.workspace_id
                  AND rights.channel_profile_id = $3
                  AND rights.use_purpose = 'SEARCH'
                  AND rights.use_context_snapshot = $4::jsonb
                ORDER BY rights.evaluated_at DESC, rights.decision_id
                LIMIT $5
              )
              UNION ALL
              (
                SELECT
                  rights.decision_snapshot,
                  rights.use_purpose,
                  rights.evaluated_at,
                  rights.decision_id
                FROM asset_catalog_rights_decisions AS rights
                WHERE rights.asset_version_id = version.asset_version_id
                  AND rights.workspace_id = version.workspace_id
                  AND rights.channel_profile_id = $3
                  AND rights.use_purpose = 'RENDER_PLAN_FREEZE'
                  AND rights.use_context_snapshot = $4::jsonb
                ORDER BY rights.evaluated_at DESC, rights.decision_id
                LIMIT $5
              )
            ) AS bounded
          ), '[]'::jsonb) AS rights_decisions
        FROM asset_catalog_versions AS version
        WHERE version.workspace_id = $1
        ORDER BY version.created_at, version.asset_version_id
        LIMIT $2
      `,
      [
        input.workspaceId,
        input.maximumVersions,
        input.channelProfileId,
        JSON.stringify(rightsUseContext),
        input.maximumRightsDecisionsPerScope,
      ],
    );
    return Object.freeze(result.rows.map(parseRow));
  }

  /**
   * Loads one already-frozen AssetVersion with its one exact thumbnail-use
   * decision. This deliberately has no latest-version lookup semantics.
   */
  public async findExactThumbnailVersion(
    input: Readonly<{
      readonly workspaceId: string;
      readonly channelProfileId: string;
      readonly assetVersionId: string;
      readonly useContext: ListAssetCatalogVersionsInput["rightsUseContext"];
    }>,
  ): Promise<AssetCatalogVersionV1 | null> {
    if (
      input.workspaceId.trim() === "" ||
      input.channelProfileId.trim() === "" ||
      input.assetVersionId.trim() === ""
    ) {
      throw new Error("Exact thumbnail AssetVersion query is invalid.");
    }
    const useContext = normalizeRightsUseContextV1(input.useContext);
    const result = await this.pool.query<AssetCatalogRow>(
      `
        SELECT version.asset_version_id, version.asset_id, version.workspace_id,
          version.asset_snapshot, version.tags, version.entities,
          version.provenance_complete, version.ingestion_decision_snapshot,
          version.derivative_snapshot,
          COALESCE(jsonb_agg(rights.decision_snapshot ORDER BY rights.evaluated_at DESC, rights.decision_id)
            FILTER (WHERE rights.decision_id IS NOT NULL), '[]'::jsonb) AS rights_decisions
        FROM asset_catalog_versions AS version
        LEFT JOIN asset_catalog_rights_decisions AS rights
          ON rights.asset_version_id = version.asset_version_id
          AND rights.workspace_id = version.workspace_id
          AND rights.channel_profile_id = $2
          AND rights.use_purpose = 'THUMBNAIL_COMPOSITION'
          AND rights.use_context_snapshot = $4::jsonb
        WHERE version.workspace_id = $1
          AND version.asset_version_id = $3
        GROUP BY version.asset_version_id, version.asset_id, version.workspace_id,
          version.asset_snapshot, version.tags, version.entities,
          version.provenance_complete, version.ingestion_decision_snapshot,
          version.derivative_snapshot
      `,
      [input.workspaceId, input.channelProfileId, input.assetVersionId, JSON.stringify(useContext)],
    );
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("Exact thumbnail AssetVersion authority is ambiguous.");
    }
    return parseRow(result.rows[0]);
  }

  /** One exact version and its scoped B2/C decisions, never a latest search. */
  public async findExactProvisionedVersion(input: Readonly<{
    workspaceId: string; channelProfileId: string; assetVersionId: string;
    useContext: ListAssetCatalogVersionsInput["rightsUseContext"];
  }>): Promise<AssetCatalogVersionV1 | null> {
    const useContext = normalizeRightsUseContextV1(input.useContext);
    const result = await this.pool.query<AssetCatalogRow>(`
      SELECT version.asset_version_id, version.asset_id, version.workspace_id,
        version.asset_snapshot, version.tags, version.entities, version.provenance_complete,
        version.ingestion_decision_snapshot, version.derivative_snapshot,
        COALESCE((SELECT jsonb_agg(rights.decision_snapshot ORDER BY rights.decision_id)
          FROM asset_catalog_rights_decisions AS rights
          WHERE rights.asset_version_id = version.asset_version_id
            AND rights.workspace_id = version.workspace_id AND rights.channel_profile_id = $2
            AND rights.use_context_snapshot = $4::jsonb
            AND rights.use_purpose IN ('SEARCH', 'RENDER_PLAN_FREEZE', 'THUMBNAIL_COMPOSITION')), '[]'::jsonb) AS rights_decisions
      FROM asset_catalog_versions AS version
      WHERE version.workspace_id = $1 AND version.asset_version_id = $3`,
    [input.workspaceId, input.channelProfileId, input.assetVersionId, JSON.stringify(useContext)]);
    if (result.rows.length === 0) return null;
    if (result.rows.length !== 1 || !result.rows[0]) throw new AssetCatalogIntegrityError("Exact provisioned AssetVersion is ambiguous.");
    return parseRow(result.rows[0]);
  }
}
