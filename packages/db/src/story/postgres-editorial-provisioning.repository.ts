import type {
  CreateEditorialSourceInput,
  CreateEditorialSourceItemInput,
  CreateVerifiedStoryFactInput,
  DecideSourceItemSafetyInput,
  EditorialProvisioningRepository,
  EditorialSource,
  EditorialSourceItem,
  MarkStoryReadyForReviewInput,
  StartStoryResearchInput,
  VerifiedStoryFact,
  VerifiedStorySource,
  VerifyStorySourceInput,
} from "@mediapilot/application";
import {
  DomainError,
  assertChannelProfileAllowsStoryResearch,
  assertStoryCanBeMarkedReadyForReview,
  assertStoryCanStartResearch,
  type Story,
  type StoryRiskLevel,
  type StoryStatus,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

interface SourceRow extends QueryResultRow {
  id: string; workspace_id: string; name: string;
  source_type: EditorialSource["sourceType"]; base_url: string | null;
  language: string | null; trust_score: number; status: "ACTIVE";
  created_at: Date;
}
interface ItemRow extends QueryResultRow {
  id: string; source_id: string; external_id: string | null;
  canonical_url: string; title: string; published_at: Date | null;
  fetched_at: Date; content_text: string; content_hash: string;
  safety_status: EditorialSourceItem["safetyStatus"];
}
interface StoryRow extends QueryResultRow {
  id: string; workspace_id: string; channel_profile_id: string;
  topic_candidate_id: string | null; title: string; angle: string;
  promise: string | null; why_now: string | null; viewer_value: string | null;
  editorial_opportunity_ref: string | null; differentiation_statement: string | null;
  audience: string; summary: string; status: StoryStatus; risk_level: StoryRiskLevel;
  facts_version: number; frozen_strategy_version_id: string | null;
  frozen_template_version_id: string | null; approved_by: string | null;
  approved_at: Date | null; created_at: Date; updated_at: Date; version: number;
}
interface StorySourceRow extends QueryResultRow {
  story_id: string; source_item_id: string; role: VerifiedStorySource["role"];
  claim_notes: string | null; verified_at: Date; verified_by: string;
}
interface FactRow extends QueryResultRow {
  id: string; story_id: string; statement: string;
  fact_type: VerifiedStoryFact["factType"]; confidence: string;
  status: "VERIFIED"; source_refs: string[]; created_at: Date;
}
interface AuditVersionRow extends QueryResultRow {
  actor_id: string;
  created_at: Date;
  story_version: string | null;
  facts_version: string | null;
  transition_version: string | null;
}

function mapSource(row: SourceRow): EditorialSource {
  return { id: row.id, workspaceId: row.workspace_id, name: row.name,
    sourceType: row.source_type, baseUrl: row.base_url, language: row.language,
    trustScore: row.trust_score, status: row.status, createdAt: row.created_at };
}
function mapItem(row: ItemRow): EditorialSourceItem {
  return { id: row.id, sourceId: row.source_id, externalId: row.external_id,
    canonicalUrl: row.canonical_url, title: row.title, publishedAt: row.published_at,
    fetchedAt: row.fetched_at, contentText: row.content_text,
    contentHash: row.content_hash, safetyStatus: row.safety_status };
}
function mapStory(row: StoryRow): Story {
  return { id: row.id, workspaceId: row.workspace_id,
    channelProfileId: row.channel_profile_id, topicCandidateId: row.topic_candidate_id,
    title: row.title, angle: row.angle, promise: row.promise, whyNow: row.why_now,
    viewerValue: row.viewer_value, editorialOpportunityRef: row.editorial_opportunity_ref,
    differentiationStatement: row.differentiation_statement, audience: row.audience,
    summary: row.summary, status: row.status, riskLevel: row.risk_level,
    factsVersion: row.facts_version, frozenStrategyVersionId: row.frozen_strategy_version_id,
    frozenTemplateVersionId: row.frozen_template_version_id, approvedBy: row.approved_by,
    approvedAt: row.approved_at, createdAt: row.created_at, updatedAt: row.updated_at,
    version: row.version };
}
function notFound(message: string, details: Record<string, unknown>): never {
  throw new DomainError("EDITORIAL_PROVISIONING_NOT_FOUND", message, details);
}
function conflict(message: string, details: Record<string, unknown>): never {
  throw new DomainError("EDITORIAL_PROVISIONING_CONFLICT", message, details);
}
function sameDate(left: Date | null, right: Date | null): boolean {
  return left?.toISOString() === right?.toISOString();
}
function sameRefs(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export class PostgresEditorialProvisioningRepository implements EditorialProvisioningRepository {
  public constructor(private readonly pool: Pool) {}

  public async createSource(input: CreateEditorialSourceInput): Promise<EditorialSource> {
    return this.transaction(async (client) => {
      const inserted = await client.query<SourceRow>(`
        INSERT INTO sources (id, workspace_id, name, source_type, base_url, language,
          trust_score, fetch_policy, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, '{"mode":"MANUAL"}'::jsonb, 'ACTIVE')
        ON CONFLICT (id) DO NOTHING RETURNING *`,
      [input.id, input.workspaceId, input.name, input.sourceType, input.baseUrl,
        input.language, input.trustScore]);
      const created = inserted.rows[0];
      if (created) {
        await this.audit(client, input, "EDITORIAL_SOURCE_CREATED", "SOURCE", input.id,
          { sourceType: input.sourceType, status: "ACTIVE" });
        return mapSource(created);
      }
      const existing = (await client.query<SourceRow>(
        "SELECT * FROM sources WHERE id = $1 FOR UPDATE", [input.id])).rows[0];
      if (!existing) return conflict("A Source with the same authority already exists.", { sourceId: input.id });
      if (existing.workspace_id !== input.workspaceId || existing.name !== input.name ||
        existing.source_type !== input.sourceType || existing.base_url !== input.baseUrl ||
        existing.language !== input.language || existing.trust_score !== input.trustScore ||
        existing.status !== "ACTIVE") {
        return conflict("The Source identity was replayed with divergent content.", { sourceId: input.id });
      }
      return mapSource(existing);
    });
  }

  public async createSourceItem(input: CreateEditorialSourceItemInput): Promise<EditorialSourceItem> {
    return this.transaction(async (client) => {
      const source = await client.query<{ workspace_id: string }>(
        "SELECT workspace_id FROM sources WHERE id = $1 AND workspace_id = $2 FOR UPDATE",
        [input.sourceId, input.workspaceId]);
      if (!source.rows[0]) return notFound("The Source was not found in the actor workspace.", { sourceId: input.sourceId });
      const inserted = await client.query<ItemRow>(`
        INSERT INTO source_items (id, source_id, external_id, canonical_url, title,
          published_at, content_text, content_hash, metadata, safety_status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '{"provisionedBy":"core-api"}'::jsonb, 'PENDING')
        ON CONFLICT (id) DO NOTHING RETURNING *`,
      [input.id, input.sourceId, input.externalId, input.canonicalUrl, input.title,
        input.publishedAt, input.contentText, input.contentHash]);
      const created = inserted.rows[0];
      if (created) {
        await this.audit(client, input, "EDITORIAL_SOURCE_ITEM_CREATED", "SOURCE_ITEM", input.id,
          { sourceId: input.sourceId, contentHash: input.contentHash, safetyStatus: "PENDING" });
        return mapItem(created);
      }
      const existing = (await client.query<ItemRow>(
        "SELECT * FROM source_items WHERE id = $1 FOR UPDATE", [input.id])).rows[0];
      if (!existing || existing.source_id !== input.sourceId || existing.external_id !== input.externalId ||
        existing.canonical_url !== input.canonicalUrl || existing.title !== input.title ||
        !sameDate(existing.published_at, input.publishedAt) || existing.content_text !== input.contentText ||
        existing.content_hash !== input.contentHash) {
        return conflict("The SourceItem identity was replayed with divergent content.", { sourceItemId: input.id });
      }
      return mapItem(existing);
    });
  }

  public async decideSourceItemSafety(input: DecideSourceItemSafetyInput): Promise<EditorialSourceItem> {
    return this.transaction(async (client) => {
      const result = await client.query<ItemRow & { workspace_id: string }>(`
        SELECT item.*, source.workspace_id FROM source_items item
        JOIN sources source ON source.id = item.source_id
        WHERE item.id = $1 AND source.workspace_id = $2 FOR UPDATE OF item`,
      [input.sourceItemId, input.workspaceId]);
      const item = result.rows[0];
      if (!item) return notFound("The SourceItem was not found in the actor workspace.", { sourceItemId: input.sourceItemId });
      if (item.safety_status === input.decision) return mapItem(item);
      if (item.safety_status !== "PENDING") {
        return conflict("A final SourceItem safety decision cannot be overwritten.",
          { sourceItemId: input.sourceItemId, currentDecision: item.safety_status });
      }
      const updated = (await client.query<ItemRow>(
        "UPDATE source_items SET safety_status = $2 WHERE id = $1 RETURNING *",
        [input.sourceItemId, input.decision])).rows[0]!;
      await this.audit(client, input, "SOURCE_ITEM_SAFETY_DECIDED", "SOURCE_ITEM", input.sourceItemId,
        { decision: input.decision });
      return mapItem(updated);
    });
  }

  public async startStoryResearch(input: StartStoryResearchInput): Promise<Story> {
    return this.transaction(async (client) => {
      const story = await this.lockStory(client, input.workspaceId, input.storyId);
      this.assertStoryVersion(story, input.expectedStoryVersion);
      assertStoryCanStartResearch(story);
      const profile = (await client.query<{ status: string }>(`
        SELECT status FROM channel_profiles
        WHERE workspace_id = $1 AND id = $2
        FOR SHARE`, [input.workspaceId, story.channelProfileId])).rows[0];
      if (!profile) {
        return notFound("The Story Channel Profile was not found.",
          { channelProfileId: story.channelProfileId });
      }
      assertChannelProfileAllowsStoryResearch(profile.status);
      const researching = (await client.query<StoryRow>(`
        UPDATE stories
        SET status = 'RESEARCHING', version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 AND status = 'DRAFT'
        RETURNING *`, [input.storyId, input.expectedStoryVersion])).rows[0];
      if (!researching) {
        return conflict("The Story changed while research was being started.", { storyId: input.storyId });
      }
      await this.audit(client, input, "STORY_RESEARCH_STARTED", "STORY", input.storyId,
        { status: "RESEARCHING", version: researching.version, approved: false });
      return mapStory(researching);
    });
  }

  public async verifyStorySource(input: VerifyStorySourceInput): Promise<VerifiedStorySource> {
    return this.transaction(async (client) => {
      const story = await this.lockStory(client, input.workspaceId, input.storyId);
      const prior = (await client.query<StorySourceRow>(
        "SELECT * FROM story_sources WHERE story_id = $1 AND source_item_id = $2",
        [input.storyId, input.sourceItemId])).rows[0];
      if (prior) {
        const verification = await this.getAuditVersion(
          client,
          input.workspaceId,
          "STORY_SOURCE_VERIFIED",
          `${input.storyId}:${input.sourceItemId}`,
        );
        if (prior.role !== input.role || prior.claim_notes !== input.claimNotes ||
          prior.verified_by !== input.actorId || verification.actor_id !== input.actorId) {
          return conflict("The StorySource identity was replayed with divergent verification.",
            { storyId: input.storyId, sourceItemId: input.sourceItemId });
        }
        const originalStoryVersion = this.requireAuditVersion(
          verification.story_version,
          "storyVersion",
        );
        this.assertReplayExpectedVersion(input.expectedStoryVersion, originalStoryVersion);
        return { storyId: prior.story_id, sourceItemId: prior.source_item_id, role: prior.role,
          claimNotes: prior.claim_notes, verifiedAt: prior.verified_at,
          verifiedBy: prior.verified_by,
          storyVersion: originalStoryVersion };
      }
      this.assertResearchingStoryVersion(story, input.expectedStoryVersion);
      const item = await client.query<{ safety_status: string }>(`
        SELECT item.safety_status FROM source_items item JOIN sources source ON source.id = item.source_id
        WHERE item.id = $1 AND source.workspace_id = $2`, [input.sourceItemId, input.workspaceId]);
      if (!item.rows[0]) return notFound("The SourceItem was not found in the Story workspace.", { sourceItemId: input.sourceItemId });
      if (item.rows[0].safety_status !== "SAFE") {
        throw new DomainError("EDITORIAL_PROVISIONING_INVALID", "Only a SAFE SourceItem can be verified for a Story.",
          { sourceItemId: input.sourceItemId, safetyStatus: item.rows[0].safety_status });
      }
      const linked = (await client.query<StorySourceRow>(`
        INSERT INTO story_sources (story_id, source_item_id, role, claim_notes, verified_at, verified_by)
        VALUES ($1, $2, $3, $4, now(), $5) RETURNING *`,
      [input.storyId, input.sourceItemId, input.role, input.claimNotes, input.actorId])).rows[0]!;
      const version = await this.bumpStoryVersion(client, input.storyId);
      await this.audit(client, input, "STORY_SOURCE_VERIFIED", "STORY_SOURCE",
        `${input.storyId}:${input.sourceItemId}`, { role: input.role, verifiedBy: input.actorId, storyVersion: version });
      return { storyId: linked.story_id, sourceItemId: linked.source_item_id, role: linked.role,
        claimNotes: linked.claim_notes, verifiedAt: linked.verified_at,
        verifiedBy: linked.verified_by, storyVersion: version };
    });
  }

  public async createVerifiedStoryFact(input: CreateVerifiedStoryFactInput): Promise<VerifiedStoryFact> {
    return this.transaction(async (client) => {
      const story = await this.lockStory(client, input.workspaceId, input.storyId);
      const prior = (await client.query<FactRow>("SELECT * FROM story_facts WHERE id = $1", [input.id])).rows[0];
      if (prior) {
        const refs = prior.source_refs;
        const verification = await this.getAuditVersion(
          client,
          input.workspaceId,
          "STORY_FACT_VERIFIED",
          input.id,
        );
        if (prior.story_id !== input.storyId || prior.statement !== input.statement ||
          prior.fact_type !== input.factType || Number(prior.confidence) !== input.confidence ||
          prior.status !== "VERIFIED" || !sameRefs(refs, input.sourceRefs) ||
          verification.actor_id !== input.actorId) {
          return conflict("The StoryFact identity was replayed with divergent content.", { storyFactId: input.id });
        }
        const originalStoryVersion = this.requireAuditVersion(
          verification.story_version,
          "storyVersion",
        );
        this.assertReplayExpectedVersion(input.expectedStoryVersion, originalStoryVersion);
        return { id: prior.id, storyId: prior.story_id, statement: prior.statement,
          factType: prior.fact_type, confidence: Number(prior.confidence), status: "VERIFIED",
          sourceRefs: refs, createdAt: prior.created_at, verifiedAt: verification.created_at,
          verifiedBy: verification.actor_id,
          storyVersion: originalStoryVersion,
          factsVersion: this.requireAuditVersion(verification.facts_version, "factsVersion") };
      }
      this.assertResearchingStoryVersion(story, input.expectedStoryVersion);
      const refs = await client.query<{ source_item_id: string }>(`
        SELECT source_item_id FROM story_sources
        WHERE story_id = $1 AND verified_at IS NOT NULL AND source_item_id = ANY($2::uuid[])
        ORDER BY array_position($2::uuid[], source_item_id)`, [input.storyId, input.sourceRefs]);
      if (refs.rowCount !== input.sourceRefs.length) {
        throw new DomainError("EDITORIAL_PROVISIONING_INVALID",
          "Every sourceRef must identify a verified SourceItem attached to the Story.", { sourceRefs: input.sourceRefs });
      }
      const fact = (await client.query<FactRow>(`
        INSERT INTO story_facts (id, story_id, statement, fact_type, confidence, status, source_refs)
        VALUES ($1, $2, $3, $4, $5, 'VERIFIED', $6::jsonb) RETURNING *`,
      [input.id, input.storyId, input.statement, input.factType, input.confidence,
        JSON.stringify(input.sourceRefs)])).rows[0]!;
      const versions = (await client.query<{ version: number; facts_version: number }>(`
        UPDATE stories SET version = version + 1, facts_version = facts_version + 1, updated_at = now()
        WHERE id = $1 RETURNING version, facts_version`, [input.storyId])).rows[0]!;
      await this.audit(client, input, "STORY_FACT_VERIFIED", "STORY_FACT", input.id,
        { storyId: input.storyId, verifiedBy: input.actorId, sourceRefs: input.sourceRefs,
          storyVersion: versions.version, factsVersion: versions.facts_version });
      return { id: fact.id, storyId: fact.story_id, statement: fact.statement,
        factType: fact.fact_type, confidence: Number(fact.confidence), status: "VERIFIED",
        sourceRefs: fact.source_refs, createdAt: fact.created_at, verifiedAt: fact.created_at,
        verifiedBy: input.actorId, storyVersion: versions.version,
        factsVersion: versions.facts_version };
    });
  }

  public async markStoryReadyForReview(input: MarkStoryReadyForReviewInput): Promise<Story> {
    return this.transaction(async (client) => {
      const story = await this.lockStory(client, input.workspaceId, input.storyId);
      if (story.status === "READY_FOR_REVIEW") {
        const transition = await this.getAuditVersion(
          client,
          input.workspaceId,
          "STORY_READY_FOR_REVIEW",
          input.storyId,
        );
        if (transition.actor_id !== input.actorId) {
          return conflict("The READY_FOR_REVIEW transition belongs to another actor.",
            { storyId: input.storyId });
        }
        this.assertReplayExpectedVersion(
          input.expectedStoryVersion,
          this.requireAuditVersion(transition.transition_version, "version"),
        );
        return story;
      }
      this.assertResearchingStoryVersion(story, input.expectedStoryVersion);
      const row = (await client.query<{ has_primary: boolean; verified_count: string; unresolved_count: string }>(`
        SELECT EXISTS (SELECT 1 FROM story_sources WHERE story_id = $1 AND role = 'PRIMARY'
          AND verified_at IS NOT NULL AND verified_by IS NOT NULL) AS has_primary,
          (SELECT count(*) FROM story_facts WHERE story_id = $1 AND status = 'VERIFIED') AS verified_count,
          (SELECT count(*) FROM story_facts WHERE story_id = $1 AND status IN ('UNVERIFIED','DISPUTED')) AS unresolved_count`,
        [input.storyId])).rows[0]!;
      assertStoryCanBeMarkedReadyForReview(story, { hasVerifiedPrimarySource: row.has_primary,
        verifiedFactCount: Number(row.verified_count), unresolvedFactCount: Number(row.unresolved_count) });
      const ready = (await client.query<StoryRow>(`
        UPDATE stories SET status = 'READY_FOR_REVIEW', version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 RETURNING *`, [input.storyId, input.expectedStoryVersion])).rows[0];
      if (!ready) return conflict("The Story changed while it was being submitted for review.", { storyId: input.storyId });
      await this.audit(client, input, "STORY_READY_FOR_REVIEW", "STORY", input.storyId,
        { status: "READY_FOR_REVIEW", version: ready.version, approved: false });
      return mapStory(ready);
    });
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const value = await work(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505") {
        return conflict("An editorial authority conflicts with an existing identity.", {});
      }
      throw error;
    } finally { client.release(); }
  }

  private async lockStory(client: PoolClient, workspaceId: string, storyId: string): Promise<Story> {
    const row = (await client.query<StoryRow>(
      "SELECT * FROM stories WHERE workspace_id = $1 AND id = $2 FOR UPDATE", [workspaceId, storyId])).rows[0];
    if (!row) return notFound("The Story was not found in the actor workspace.", { storyId });
    return mapStory(row);
  }

  private assertStoryVersion(story: Story, expectedVersion: number): void {
    if (story.version !== expectedVersion) {
      throw new DomainError("STORY_VERSION_CONFLICT", "The Story version does not match the expected version.",
        { expectedVersion, currentVersion: story.version });
    }
  }

  private assertResearchingStoryVersion(story: Story, expectedVersion: number): void {
    this.assertStoryVersion(story, expectedVersion);
    if (story.status !== "RESEARCHING") {
      throw new DomainError("STORY_INVALID_STATE", "Editorial evidence can only change while research is active.",
        { currentStatus: story.status });
    }
  }

  private async getAuditVersion(
    client: PoolClient,
    workspaceId: string,
    action: string,
    resourceId: string,
  ): Promise<AuditVersionRow> {
    const row = (await client.query<AuditVersionRow>(`
      SELECT actor_id, created_at,
        after_summary ->> 'storyVersion' AS story_version,
        after_summary ->> 'factsVersion' AS facts_version,
        after_summary ->> 'version' AS transition_version
      FROM audit_logs
      WHERE workspace_id = $1 AND action = $2 AND resource_id = $3
      ORDER BY created_at ASC LIMIT 1`, [workspaceId, action, resourceId])).rows[0];
    if (!row) {
      return conflict("The durable audit authority required for replay is missing.",
        { action, resourceId });
    }
    return row;
  }

  private requireAuditVersion(value: string | null, field: string): number {
    const parsed = value === null ? Number.NaN : Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return conflict("The durable audit authority contains an invalid version.", { field });
    }
    return parsed;
  }

  private assertReplayExpectedVersion(
    expectedStoryVersion: number,
    originalResultStoryVersion: number,
  ): void {
    if (originalResultStoryVersion !== expectedStoryVersion + 1) {
      throw new DomainError(
        "STORY_VERSION_CONFLICT",
        "The replay expected version does not match the original operation.",
        {
          expectedVersion: expectedStoryVersion,
          originalExpectedVersion: originalResultStoryVersion - 1,
          originalResultVersion: originalResultStoryVersion,
        },
      );
    }
  }

  private async bumpStoryVersion(client: PoolClient, storyId: string): Promise<number> {
    return (await client.query<{ version: number }>(
      "UPDATE stories SET version = version + 1, updated_at = now() WHERE id = $1 RETURNING version",
      [storyId])).rows[0]!.version;
  }

  private async audit(
    client: PoolClient,
    input: { workspaceId: string; actorId: string; correlationId: string },
    action: string, resourceType: string, resourceId: string,
    summary: Record<string, unknown>,
  ): Promise<void> {
    await client.query(`INSERT INTO audit_logs (id, workspace_id, actor_type, actor_id, action,
      resource_type, resource_id, correlation_id, after_summary)
      VALUES (gen_random_uuid(), $1, 'USER', $2, $3, $4, $5, $6, $7::jsonb)`,
    [input.workspaceId, input.actorId, action, resourceType, resourceId,
      input.correlationId, JSON.stringify(summary)]);
  }
}
