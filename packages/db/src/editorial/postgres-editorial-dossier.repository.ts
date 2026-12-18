import { readProductionStartAuthorization } from "../production-bootstrap/postgres-production-start.repository.js";
import { assertProductionStartDossierV1,productionStartFailure } from "@mediapilot/application";
import { randomUUID } from "node:crypto";
import { canonicalizeJsonValue, dossierContentHash, editorialInvalid, editorialTargetKey, editorialRevisionTargetKey,
  type EditorialDossier, type EditorialDossierRepository, type EditorialFallbackAuthorization, type EditorialTarget } from "@mediapilot/application";
import type { Pool, PoolClient } from "pg";

export class PostgresEditorialDossierRepository implements EditorialDossierRepository {
  public constructor(private readonly pool: Pool) {}
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query("BEGIN"); const result = await work(client); await client.query("COMMIT"); return result; }
    catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }
  private async lock(client: PoolClient, target: EditorialTarget): Promise<void> {
    const result = await client.query(`SELECT story.id FROM stories story
      JOIN channel_profiles channel ON channel.id=story.channel_profile_id AND channel.workspace_id=story.workspace_id
      JOIN prompt_versions prompt ON prompt.id=$6
      JOIN prompt_definitions definition ON definition.id=prompt.prompt_definition_id AND definition.workspace_id=story.workspace_id
      WHERE story.id=$1 AND story.workspace_id=$2 AND story.channel_profile_id=$3
        AND story.version=$4 AND story.facts_version=$5 AND story.status='APPROVED'
        AND prompt.status IN ('PUBLISHED','RETIRED') AND definition.key='script.youtube-long.fr'
      FOR UPDATE OF story`, [target.storyId, target.workspaceId, target.channelProfileId, target.storyVersion, target.factsVersion, target.promptVersionId]);
    if (result.rowCount !== 1) editorialInvalid("EDITORIAL_DOSSIER_TARGET_MISMATCH", "durable.target");
  }
  private async audit(client: PoolClient, target: EditorialTarget, actorId: string, action: string, resourceId: string, summary: object): Promise<void> {
    await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
      VALUES($1,$2,$3,$4,$5,'EDITORIAL_DOSSIER',$6,$7,$8::jsonb)`,
      [randomUUID(), target.workspaceId, actorId === "editorial-selector" ? "SERVICE" : "USER", actorId, action, resourceId, target.correlationId, JSON.stringify(summary)]);
  }
  public async put(dossier: EditorialDossier, actorId: string): Promise<"CREATED" | "EXISTING"> {
    return this.transaction(async client => {
      await this.lock(client, dossier.target);
      const key = editorialTargetKey(dossier.target);
      const previous = (await client.query<{ dossier: unknown }>("SELECT dossier FROM editorial_dossiers WHERE target_key=$1", [key])).rows[0];
      if (previous) {
        if (canonicalizeJsonValue(previous.dossier) !== canonicalizeJsonValue(dossier)) return editorialInvalid("EDITORIAL_DOSSIER_CONFLICT", "duplicate");
        return "EXISTING";
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["editorial-correlation:"+dossier.target.workspaceId+":"+dossier.target.correlationId]);
      if ((await client.query("SELECT target_key FROM editorial_dossiers WHERE workspace_id=$1 AND target->>'correlationId'=$2 AND parent_target_key IS NOT NULL",[dossier.target.workspaceId,dossier.target.correlationId])).rowCount!==0) return editorialInvalid("EDITORIAL_DOSSIER_CONFLICT","reserved.revision.correlation");
      if ((await client.query("SELECT id FROM editorial_generation_claims WHERE target_key=$1", [key])).rowCount !== 0) return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED", "claim");
      const sources = await this.readSources(client, dossier.target);
      for (const source of dossier.sources) {
        if (!sources.some(existing => existing.sourceItemId === source.sourceItemId && existing.url === source.url && existing.title === source.title)) {
          return editorialInvalid("EDITORIAL_DOSSIER_SOURCE_MISMATCH", "source.url");
        }
      }
      await client.query(`INSERT INTO editorial_dossiers(target_key,workspace_id,story_id,target,dossier,content_hash,editorial_id,revision,imported_by)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9)`, [key, dossier.target.workspaceId, dossier.target.storyId,
        JSON.stringify(dossier.target), JSON.stringify(dossier), dossier.contentHash, dossier.editorialId, dossier.revision, actorId]);
      await this.audit(client, dossier.target, actorId, "EDITORIAL_DOSSIER_IMPORTED", dossier.editorialId, { contentHash: dossier.contentHash, revision: dossier.revision, approval: "PENDING_REVIEW" });
      return "CREATED";
    });
  }
  public async putRevision(dossier: EditorialDossier, parentContentHash: string, actorId: string): Promise<"CREATED" | "EXISTING"> {
    if (!/^[0-9a-f]{64}$/u.test(parentContentHash) || dossierContentHash(dossier) !== dossier.contentHash) return editorialInvalid("EDITORIAL_DOSSIER_HASH_MISMATCH", "revision");
    return this.transaction(async client => {
      await this.lock(client, dossier.target);
      const parents = await client.query<{target_key:string;dossier:EditorialDossier}>(
        "SELECT target_key,dossier FROM editorial_dossiers WHERE workspace_id=$1 AND story_id=$2 AND content_hash=$3 FOR SHARE",
        [dossier.target.workspaceId,dossier.target.storyId,parentContentHash]);
      const parent = parents.rows[0];
      if (parents.rowCount !== 1 || !parent || dossierContentHash(parent.dossier) !== parentContentHash ||
          parent.dossier.editorialId !== dossier.editorialId || dossier.revision !== parent.dossier.revision + 1 ||
          editorialTargetKey(parent.dossier.target) !== editorialTargetKey(dossier.target) ||
          parent.dossier.target.correlationId === dossier.target.correlationId || dossier.contentHash === parentContentHash) {
        return editorialInvalid("EDITORIAL_DOSSIER_CONFLICT", "revision.parent");
      }
      const key = editorialRevisionTargetKey(dossier);
      const summary = {parentContentHash,parentTargetKey:parent.target_key,targetKey:key,contentHash:dossier.contentHash,revision:dossier.revision,approval:"PENDING_REVIEW"};
      const old = (await client.query<{dossier:unknown}>("SELECT dossier FROM editorial_dossiers WHERE target_key=$1",[key])).rows[0];
      if (old) {
        const audits = await client.query("SELECT actor_id,after_summary FROM audit_logs WHERE workspace_id=$1 AND action='EDITORIAL_DOSSIER_REVISION_IMPORTED' AND resource_id=$2",[dossier.target.workspaceId,key]);
        if (canonicalizeJsonValue(old.dossier) !== canonicalizeJsonValue(dossier) || audits.rowCount !== 1 ||
            audits.rows[0].actor_id !== actorId || canonicalizeJsonValue(audits.rows[0].after_summary) !== canonicalizeJsonValue(summary)) return editorialInvalid("EDITORIAL_DOSSIER_CONFLICT","revision.replay");
        return "EXISTING";
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["editorial-correlation:"+dossier.target.workspaceId+":"+dossier.target.correlationId]);
      const used = await client.query(`SELECT id::text FROM workflow_runs WHERE workspace_id=$1 AND correlation_id=$2::uuid
        UNION ALL SELECT id::text FROM provider_runs WHERE workspace_id=$1 AND metadata->>'correlationId'=$2::text
        UNION ALL SELECT id::text FROM story_approved_kickoff_receipts WHERE workspace_id=$1 AND correlation_id=$2::uuid
        UNION ALL SELECT target_key FROM editorial_dossiers WHERE workspace_id=$1 AND target->>'correlationId'=$2::text
        UNION ALL SELECT id::text FROM editorial_generation_claims WHERE workspace_id=$1 AND target->>'correlationId'=$2::text`,[dossier.target.workspaceId,dossier.target.correlationId]);
      if (used.rowCount !== 0) return editorialInvalid("EDITORIAL_DOSSIER_CONFLICT","revision.correlation");
      const sources = await this.readSources(client,dossier.target);
      for (const source of dossier.sources) if (!sources.some(s=>s.sourceItemId===source.sourceItemId && s.url===source.url && s.title===source.title)) return editorialInvalid("EDITORIAL_DOSSIER_SOURCE_MISMATCH","revision.source");
      await client.query("INSERT INTO editorial_dossiers(target_key,workspace_id,story_id,target,dossier,content_hash,editorial_id,revision,imported_by,parent_target_key) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10)",
        [key,dossier.target.workspaceId,dossier.target.storyId,JSON.stringify(dossier.target),JSON.stringify(dossier),dossier.contentHash,dossier.editorialId,dossier.revision,actorId,parent.target_key]);
      await this.audit(client,dossier.target,actorId,"EDITORIAL_DOSSIER_REVISION_IMPORTED",key,summary);
      return "CREATED";
    });
  }
  /** Only an exact durable start grant selects a revision. Never choose latest. */
  private async selection(client: Pick<PoolClient,"query">, target: EditorialTarget) {
    const rows = (await client.query(`SELECT a.* FROM production_start_authorizations a
      JOIN story_approved_kickoff_receipts r ON r.id=a.kickoff_receipt_id
      WHERE r.workspace_id=$1 AND r.channel_profile_id=$2 AND r.story_id=$3 AND r.story_version=$4 AND r.correlation_id=$5`,
      [target.workspaceId,target.channelProfileId,target.storyId,target.storyVersion,target.correlationId])).rows;
    const starts = rows.map(row=>readProductionStartAuthorization(row).command);
    if (starts.length === 0) {
      const key=editorialTargetKey(target);
      return {key,priority:(await client.query<{dossier:EditorialDossier}>("SELECT dossier FROM editorial_dossiers WHERE target_key=$1 AND workspace_id=$2",[key,target.workspaceId])).rows[0],start:null};
    }
    const start=starts[0]!;
    if (starts.some(c=>c.editorialDossierContentHash!==start.editorialDossierContentHash || c.expectedFactsVersion!==target.factsVersion)) return productionStartFailure("PRODUCTION_START_CONFLICT");
    const selected=await client.query<{target_key:string;parent_target_key:string|null;dossier:EditorialDossier}>("SELECT target_key,parent_target_key,dossier FROM editorial_dossiers WHERE workspace_id=$1 AND story_id=$2 AND content_hash=$3",[target.workspaceId,target.storyId,start.editorialDossierContentHash]);
    const priority=selected.rows[0];
    if (selected.rowCount!==1 || !priority || canonicalizeJsonValue(priority.dossier.target)!==canonicalizeJsonValue(target) ||
        priority.target_key!==(priority.parent_target_key===null?editorialTargetKey(target):editorialRevisionTargetKey(priority.dossier))) return productionStartFailure("PRODUCTION_START_CONFLICT");
    for(const command of starts)assertProductionStartDossierV1(command,priority.dossier);
    return {key:priority.target_key,priority,start};
  }
  public async load(target: EditorialTarget): Promise<unknown | null> {
    return (await this.selection(this.pool,target)).priority?.dossier ?? null;
  }
  private async readSources(client: Pick<PoolClient, "query">, target: EditorialTarget): Promise<EditorialDossier["sources"]> {
    const rows = (await client.query<{ source_item_id: string; canonical_url: string; title: string; fact_ids: string[] }>(`
      SELECT item.id AS source_item_id,item.canonical_url,item.title,jsonb_agg(DISTINCT fact.id::text) AS fact_ids
      FROM stories story JOIN story_sources link ON link.story_id=story.id AND link.verified_at IS NOT NULL
      JOIN source_items item ON item.id=link.source_item_id
      JOIN sources origin ON origin.id=item.source_id AND origin.workspace_id=story.workspace_id
      JOIN story_facts fact ON fact.story_id=story.id AND fact.status='VERIFIED' AND fact.source_refs ? item.id::text
      WHERE story.id=$1 AND story.workspace_id=$2 AND story.channel_profile_id=$3
        AND story.version=$4 AND story.facts_version=$5
      GROUP BY item.id,item.canonical_url,item.title ORDER BY item.id`,
      [target.storyId,target.workspaceId,target.channelProfileId,target.storyVersion,target.factsVersion])).rows;
    return rows.map(row => ({ sourceItemId: row.source_item_id, url: row.canonical_url, title: row.title, factIds: [...row.fact_ids].sort() }));
  }
  public sources(target: EditorialTarget) { return this.readSources(this.pool, target); }

  public async initialKickoffCorrelation(scope: Pick<EditorialTarget,
    "workspaceId" | "channelProfileId" | "storyId" | "storyVersion" | "factsVersion">): Promise<string | null> {
    const { rows } = await this.pool.query<{ correlation_id: string }>(`
      SELECT receipt.correlation_id
      FROM story_approved_kickoff_receipts receipt
      JOIN stories story ON story.id = receipt.story_id AND story.workspace_id = receipt.workspace_id
        AND story.channel_profile_id = receipt.channel_profile_id AND story.version = receipt.story_version
        AND story.frozen_strategy_version_id = receipt.strategy_version_id
        AND story.frozen_template_version_id = receipt.template_version_id
      WHERE story.workspace_id = $1 AND story.channel_profile_id = $2 AND story.id = $3
        AND story.version = $4 AND story.facts_version = $5 AND story.status = 'APPROVED'
        AND receipt.previous_kickoff_receipt_id IS NULL
      LIMIT 2`,
    [scope.workspaceId, scope.channelProfileId, scope.storyId, scope.storyVersion, scope.factsVersion]);
    return rows.length === 1 ? rows[0]!.correlation_id : null;
  }
  public async authorizeFallback(input: EditorialFallbackAuthorization): Promise<void> {
    if (!Number.isSafeInteger(input.maximumMinor) || input.maximumMinor < 1 || !/^[A-Z]{3}$/.test(input.currency)) return editorialInvalid("EDITORIAL_FALLBACK_BUDGET_EXCEEDED", "authorization");
    await this.transaction(async client => {
      await this.lock(client, input.target);
      const key = editorialTargetKey(input.target);
      if ((await client.query("SELECT id FROM editorial_generation_claims WHERE target_key=$1", [key])).rowCount !== 0) return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED", "claim");
      const old = (await client.query<{ target: unknown; maximum_minor: string; currency: string; authorized_by: string }>("SELECT * FROM editorial_fallback_authorizations WHERE target_key=$1", [key])).rows[0];
      if (old) {
        if (canonicalizeJsonValue(old.target) !== canonicalizeJsonValue(input.target) || Number(old.maximum_minor) !== input.maximumMinor || old.currency !== input.currency || old.authorized_by !== input.actorId) return editorialInvalid("EDITORIAL_DOSSIER_CONFLICT", "authorization");
        return;
      }
      await client.query(`INSERT INTO editorial_fallback_authorizations(target_key,workspace_id,story_id,target,maximum_minor,currency,authorized_by)
        VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)`, [key,input.target.workspaceId,input.target.storyId,JSON.stringify(input.target),input.maximumMinor,input.currency,input.actorId]);
      await this.audit(client,input.target,input.actorId,"EDITORIAL_FALLBACK_AUTHORIZED",key,{ maximumMinor:input.maximumMinor,currency:input.currency });
    });
  }
  public async claim(input: Parameters<EditorialDossierRepository["claim"]>[0]): Promise<string> {
    return this.transaction(async client => {
      await this.lock(client,input.target);
      const selected=await this.selection(client,input.target);
      const key=selected.key;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["editorial-correlation:"+input.target.workspaceId+":"+input.target.correlationId]);
      if((await client.query("SELECT target_key FROM editorial_dossiers WHERE workspace_id=$1 AND target->>'correlationId'=$2 AND parent_target_key IS NOT NULL AND target_key<>$3",[input.target.workspaceId,input.target.correlationId,key])).rowCount!==0)return editorialInvalid("EDITORIAL_DOSSIER_CONFLICT","reserved.revision.correlation");
      if ((await client.query("SELECT id FROM editorial_generation_claims WHERE target_key=$1",[key])).rowCount !== 0) return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED","claim");
      const prior=(await client.query(`SELECT id FROM provider_runs WHERE workspace_id=$1 AND operation='script.generate-version'
        AND metadata->>'correlationId'=$2 AND metadata->>'promptVersion'=$3`,[input.target.workspaceId,input.target.correlationId,input.target.promptVersionId])).rowCount;
      if (prior !== 0) return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED","lineage");
      const priority=selected.priority;
      if(selected.start) {
        const c=selected.start;
        if(input.route!=="IMPORT" || !priority || input.contentHash!==c.editorialDossierContentHash)return productionStartFailure("PRODUCTION_START_CONFLICT");
        assertProductionStartDossierV1(c,priority.dossier);
      }
      if (input.route === "IMPORT") {
        if (!priority || canonicalizeJsonValue(priority.dossier.target)!==canonicalizeJsonValue(input.target) || priority.dossier.contentHash!==input.contentHash || dossierContentHash(priority.dossier)!==input.contentHash) return editorialInvalid("EDITORIAL_DOSSIER_TARGET_MISMATCH","priority");
      } else {
        // Any queued dossier blocks paid fallback, even if an earlier read did not see it.
        if(priority) return editorialInvalid("EDITORIAL_DOSSIER_PENDING","priority");
        const authorization=(await client.query<{target:unknown;maximum_minor:string;currency:string}>("SELECT * FROM editorial_fallback_authorizations WHERE target_key=$1",[key])).rows[0];
        if(!authorization || canonicalizeJsonValue(authorization.target)!==canonicalizeJsonValue(input.target)) return editorialInvalid("EDITORIAL_FALLBACK_NOT_AUTHORIZED","authorization");
        if(authorization.currency!==input.currency || Number(authorization.maximum_minor)<input.maximumMinor) return editorialInvalid("EDITORIAL_FALLBACK_BUDGET_EXCEEDED","authorization");
      }
      const id=randomUUID();
      await client.query(`INSERT INTO editorial_generation_claims(id,target_key,workspace_id,story_id,target,route,reason,reserved_minor,currency,content_hash,status)
        VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,'CLAIMED')`,[id,key,input.target.workspaceId,input.target.storyId,JSON.stringify(input.target),input.route,input.route==="IMPORT"?"PRIORITY_PRESENT":input.reason,input.maximumMinor,input.currency,input.contentHash]);
      await this.audit(client,input.target,"editorial-selector","EDITORIAL_ROUTE_CLAIMED",id,{route:input.route,reason:input.reason,reservedMinor:input.maximumMinor,currency:input.currency});
      return id;
    });
  }
  public async revisionKeyForClaim(claimId:string):Promise<string|null> {
    const result=await this.pool.query<{target_key:string;parent_target_key:string|null}>("SELECT claim.target_key,dossier.parent_target_key FROM editorial_generation_claims claim JOIN editorial_dossiers dossier ON dossier.target_key=claim.target_key WHERE claim.id=$1 AND claim.route='IMPORT' AND claim.status IN ('CLAIMED','COMPLETE')",[claimId]);
    if(result.rowCount!==1)return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED","revision.claim");
    return result.rows[0]!.parent_target_key===null?null:result.rows[0]!.target_key;
  }
  public async recordImport(target:EditorialTarget,dossier:EditorialDossier,claimId:string):Promise<string>{
    const id=randomUUID();
    const result=await this.pool.query(`INSERT INTO provider_runs(id,workspace_id,provider_type,provider_name,model_name,operation,request_fingerprint,status,metadata,started_at,finished_at,latency_ms)
      SELECT $1,$2,'EDITORIAL_IMPORT',$3,'external-model-unattested','script.generate-version',$4,'SUCCEEDED',$5::jsonb,now(),now(),0
      FROM editorial_generation_claims WHERE id=$6 AND target=$7::jsonb AND workspace_id=$2 AND status='CLAIMED' AND route='IMPORT' AND content_hash=$4`,
      [id,target.workspaceId,dossier.provenance.origin==="CODEX"?"codex-editorial-import":"chatgpt-editorial-import",dossier.contentHash,
        JSON.stringify({version:1,origin:"EDITORIAL_IMPORT",claimId,editorialId:dossier.editorialId,revision:dossier.revision,contentHash:dossier.contentHash,
          correlationId:target.correlationId,promptVersion:target.promptVersionId,inputHash:target.inputHash,declaredProvenance:dossier.provenance}),claimId,JSON.stringify(target)]);
    if(result.rowCount!==1) return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED","import.claim");
    return id;
  }
  public async finish(claimId:string,scriptVersionId:string,dossier:EditorialDossier):Promise<void>{
    const result=await this.pool.query(`UPDATE editorial_generation_claims claim SET status='COMPLETE',script_version_id=$2,dossier=$3::jsonb
      FROM script_versions script JOIN stories story ON story.id=script.story_id
      WHERE claim.id=$1 AND claim.status='CLAIMED' AND script.id=$2 AND script.story_id=claim.story_id
        AND story.workspace_id=claim.workspace_id AND script.input_hash=claim.target->>'inputHash'`,[claimId,scriptVersionId,JSON.stringify(dossier)]);
    if(result.rowCount!==1) return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED","finish");
  }
  public async block(claimId:string):Promise<void>{ await this.pool.query("UPDATE editorial_generation_claims SET status='BLOCKED' WHERE id=$1 AND status='CLAIMED'",[claimId]); }
}
