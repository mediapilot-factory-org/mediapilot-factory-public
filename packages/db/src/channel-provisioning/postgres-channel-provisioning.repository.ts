import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  copyChannelDraftInput,
  createAiTechChannelDraftInput,
  parseChannelDraftInput,
  type ChannelAuthorityOverview,
  type ChannelAuthorityPublication,
  type ChannelAuthorityPublisher,
  type ChannelDraftIdentity,
  type ChannelDraftInput,
  type ChannelProvisioningAuthority,
  type ChannelProvisioningDraft,
  type ChannelProvisioningRepository,
  type ChannelProvisioningScope,
  type ChannelProductionTemplateInput,
} from "@mediapilot/application";
import {
  createStrategyVersionDraftV1,
  createTemplateVersionAuthorityDraftV1,
  createTemplateVersionV1,
  DomainError,
  publishStrategyVersionV1,
  publishTemplateVersionAuthorityV1,
  rehydrateStrategyVersionV1,
  rehydrateTemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import type { Pool, PoolClient, QueryResultRow } from "pg";

import { PostgresCurrentAuthorityRepository } from "../authority/postgres-current-authority.repository.js";
import { PostgresStrategyVersionRepository } from "../authority/postgres-strategy-version.repository.js";
import { PostgresTemplateVersionAuthorityRepository } from "../authority/postgres-template-version-authority.repository.js";

const columns = "id, workspace_id, name, slug, niche, language, country, timezone, status, version, provisioning_settings";
const setupSchema = "channel-provisioning-draft.v1";

interface DraftRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  niche: string;
  language: string;
  country: string | null;
  timezone: string;
  status: ChannelProvisioningDraft["status"];
  version: number;
  provisioning_settings: {
    schemaVersion: typeof setupSchema;
    proposedHandle: unknown;
    description: unknown;
    expectedYoutubeChannelId: unknown;
    settings: unknown;
  };
}

function draftInput(draft: ChannelProvisioningDraft): ChannelDraftInput {
  const { workspaceId: _workspaceId, channelProfileId: _id, status: _status, version: _version, ...input } = draft;
  return input;
}

function readDraft(row: DraftRow): ChannelProvisioningDraft {
  const { provisioning_settings: setup } = row;
  if (setup.schemaVersion !== setupSchema) {
    throw new DomainError("CHANNEL_PROVISIONING_INVALID", "Unsupported channel draft version.");
  }
  const input = parseChannelDraftInput({
    name: row.name,
    slug: row.slug,
    niche: row.niche,
    language: row.language,
    country: row.country,
    timezone: row.timezone,
    proposedHandle: setup.proposedHandle,
    description: setup.description,
    expectedYoutubeChannelId: setup.expectedYoutubeChannelId,
    settings: setup.settings,
  });
  return { ...input, workspaceId: row.workspace_id, channelProfileId: row.id, version: row.version, status: row.status };
}

function storedSettings(draft: ChannelDraftInput): string {
  return JSON.stringify({
    schemaVersion: setupSchema,
    proposedHandle: draft.proposedHandle,
    description: draft.description,
    expectedYoutubeChannelId: draft.expectedYoutubeChannelId,
    settings: draft.settings,
  });
}

function conflict(message: string): never {
  throw new DomainError("CHANNEL_PROVISIONING_CONFLICT", message);
}

async function requireOwner(client: PoolClient, input: ChannelProvisioningAuthority): Promise<void> {
  const result = await client.query(
    "SELECT 1 FROM workspace_memberships AS membership " +
    "JOIN workspaces AS workspace ON workspace.id = membership.workspace_id " +
    "JOIN users AS owner ON owner.id = membership.user_id " +
    "WHERE membership.workspace_id = $1 AND membership.user_id = $2 AND membership.role = 'OWNER' " +
    "AND workspace.status = 'ACTIVE' AND owner.status = 'ACTIVE' " +
    "FOR SHARE OF membership, workspace, owner",
    [input.workspaceId, input.actorId],
  );
  if (result.rowCount !== 1) {
    throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "Channel draft scope is not available.");
  }
}

async function findDraft(
  client: PoolClient,
  scope: ChannelProvisioningScope,
  lock = false,
): Promise<ChannelProvisioningDraft | null> {
  const result = await client.query<DraftRow>(
    "SELECT " + columns + " FROM channel_profiles WHERE workspace_id = $1 AND id = $2 " +
    "AND provisioning_settings IS NOT NULL" + (lock ? " FOR UPDATE" : ""),
    [scope.workspaceId, scope.channelProfileId],
  );
  const row = result.rows[0];
  return row === undefined ? null : readDraft(row);
}

async function copySourceInput(
  client: PoolClient,
  scope: ChannelProvisioningScope,
  sourceChannelProfileId: string,
  identity: ChannelDraftIdentity,
): Promise<ChannelDraftInput> {
  const profile = await findDraft(client, { ...scope, channelProfileId: sourceChannelProfileId });
  if (profile !== null) return copyChannelDraftInput(profile, identity);

  const legacy = await client.query<{
    niche: string;
    language: string;
    country: string | null;
    timezone: string;
    strategy: unknown;
  }>(
    "SELECT profile.niche, profile.language, profile.country, profile.timezone, strategy.snapshot AS strategy " +
    "FROM channel_profiles AS profile JOIN strategy_versions AS strategy " +
    "ON strategy.id = profile.current_strategy_version_id AND strategy.channel_profile_id = profile.id " +
    "AND strategy.workspace_id = profile.workspace_id AND strategy.status = 'PUBLISHED' " +
    "WHERE profile.workspace_id = $1 AND profile.id = $2 AND profile.provisioning_settings IS NULL",
    [scope.workspaceId, sourceChannelProfileId],
  );
  const source = legacy.rows[0];
  if (source === undefined) {
    throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "The source channel policy was not found.");
  }
  const defaults = createAiTechChannelDraftInput(identity);
  const { editorialLanguage: _editorialLanguage, ...strategy } = rehydrateStrategyVersionV1(source.strategy).content;
  return parseChannelDraftInput({
    ...defaults,
    niche: source.niche,
    language: source.language,
    country: source.country,
    timezone: source.timezone,
    settings: { ...defaults.settings, strategy },
  });
}

async function audit(
  client: PoolClient,
  scope: ChannelProvisioningScope,
  action: "CHANNEL_DRAFT_CREATED" | "CHANNEL_DRAFT_COPIED" | "CHANNEL_DRAFT_UPDATED",
  version: number,
  previousVersion: number | null,
  sourceChannelProfileId: string | null,
): Promise<void> {
  await client.query(
    "INSERT INTO audit_logs (id, workspace_id, actor_type, actor_id, action, resource_type, resource_id, before_summary, after_summary) " +
    "VALUES ($1, $2, 'USER', $3, $4, 'CHANNEL_PROFILE', $5, $6, $7)",
    [
      randomUUID(), scope.workspaceId, scope.actorId, action, scope.channelProfileId,
      previousVersion === null ? null : JSON.stringify({ version: previousVersion }),
      JSON.stringify({ version, ...(sourceChannelProfileId === null ? {} : { sourceChannelProfileId }) }),
    ],
  );
}

async function createDraft(
  client: PoolClient,
  scope: ChannelProvisioningScope,
  input: ChannelDraftInput,
  sourceChannelProfileId: string | null,
): Promise<ChannelProvisioningDraft> {
  const result = await client.query<DraftRow>(
    "INSERT INTO channel_profiles (id, workspace_id, name, slug, niche, language, country, timezone, status, provisioning_settings) " +
    "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'DRAFT', $9::jsonb) " +
    "ON CONFLICT DO NOTHING RETURNING " + columns,
    [
      scope.channelProfileId, scope.workspaceId, input.name, input.slug, input.niche, input.language,
      input.country, input.timezone, storedSettings(input),
    ],
  );
  const row = result.rows[0];
  if (row === undefined) {
    const existing = await findDraft(client, scope, true);
    if (existing === null || !isDeepStrictEqual(draftInput(existing), input)) {
      return conflict("The channel draft id or slug is already in use.");
    }
    const original = await client.query<{ source_id: string | null }>(
      "SELECT after_summary->>'sourceChannelProfileId' AS source_id FROM audit_logs " +
      "WHERE workspace_id = $1 AND resource_type = 'CHANNEL_PROFILE' AND resource_id = $2 " +
      "AND action IN ('CHANNEL_DRAFT_CREATED', 'CHANNEL_DRAFT_COPIED')",
      [scope.workspaceId, scope.channelProfileId],
    );
    if (original.rowCount !== 1 || original.rows[0]?.source_id !== sourceChannelProfileId) {
      return conflict("The channel draft was created by a different operation.");
    }
    return existing;
  }
  await audit(client, scope, sourceChannelProfileId === null ? "CHANNEL_DRAFT_CREATED" : "CHANNEL_DRAFT_COPIED",
    row.version, null, sourceChannelProfileId);
  return readDraft(row);
}

export class PostgresChannelProvisioningRepository implements ChannelProvisioningRepository, ChannelAuthorityPublisher {
  public constructor(private readonly pool: Pick<Pool, "connect">) {}

  private async inWorkspace<T>(authority: ChannelProvisioningAuthority, operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await requireOwner(client, authority);
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        return conflict("The channel draft id or slug is already in use.");
      }
      throw error;
    } finally {
      client.release();
    }
  }

  public list(authority: ChannelProvisioningAuthority): Promise<readonly ChannelProvisioningDraft[]> {
    return this.inWorkspace(authority, async (client) => {
      const result = await client.query<DraftRow>(
        "SELECT " + columns + " FROM channel_profiles WHERE workspace_id = $1 " +
        "AND provisioning_settings IS NOT NULL ORDER BY name, id",
        [authority.workspaceId],
      );
      return result.rows.map(readDraft);
    });
  }

  public get(scope: ChannelProvisioningScope): Promise<ChannelProvisioningDraft | null> {
    return this.inWorkspace(scope, (client) => findDraft(client, scope));
  }

  public create(scope: ChannelProvisioningScope, draft: ChannelDraftInput): Promise<ChannelProvisioningDraft> {
    return this.inWorkspace(scope, (client) => createDraft(client, scope, parseChannelDraftInput(draft), null));
  }

  public copy(scope: ChannelProvisioningScope, sourceChannelProfileId: string, identity: ChannelDraftIdentity): Promise<ChannelProvisioningDraft> {
    return this.inWorkspace(scope, async (client) => {
      const input = await copySourceInput(client, scope, sourceChannelProfileId, identity);
      return createDraft(client, scope, input, sourceChannelProfileId);
    });
  }

  public update(
    scope: ChannelProvisioningScope,
    expectedVersion: number,
    draft: ChannelDraftInput,
  ): Promise<ChannelProvisioningDraft> {
    return this.inWorkspace(scope, async (client) => {
      const input = parseChannelDraftInput(draft);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [scope.workspaceId + ":" + scope.channelProfileId + ":youtube-oauth"]);
      const profile = await findDraft(client, scope, true);
      if (profile === null) {
        throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "The channel draft was not found.");
      }
      if (profile.version !== expectedVersion || (profile.status !== "DRAFT" && profile.status !== "ONBOARDING")) {
        return conflict("The channel draft version or status has changed.");
      }
      if (isDeepStrictEqual(draftInput(profile), input)) return profile;
      const privateTest = await client.query(
        "SELECT 1 FROM channel_private_test_receipts WHERE workspace_id = $1 AND channel_profile_id = $2",
        [scope.workspaceId, scope.channelProfileId],
      );
      if (privateTest.rowCount !== 0) return conflict("Le profil est gelé par son reçu de test privé.");
      if (profile.expectedYoutubeChannelId !== input.expectedYoutubeChannelId) {
        const connected = await client.query(
          "SELECT 1 FROM platform_connections WHERE workspace_id = $1 AND channel_profile_id = $2 AND platform = 'YOUTUBE' LIMIT 1",
          [scope.workspaceId, scope.channelProfileId],
        );
        if (connected.rowCount !== 0) return conflict("The expected YouTube identity is bound to an existing connection.");
      }
      const result = await client.query<DraftRow>(
        "UPDATE channel_profiles SET name = $3, slug = $4, niche = $5, language = $6, country = $7, timezone = $8, " +
        "provisioning_settings = $9::jsonb, updated_at = GREATEST(updated_at, now()), version = version + 1 " +
        "WHERE workspace_id = $1 AND id = $2 AND version = $10 RETURNING " + columns,
        [scope.workspaceId, scope.channelProfileId, input.name, input.slug, input.niche, input.language,
          input.country, input.timezone, storedSettings(input), expectedVersion],
      );
      const row = result.rows[0];
      if (row === undefined) return conflict("The channel draft version has changed.");
      await audit(client, scope, "CHANNEL_DRAFT_UPDATED", row.version, profile.version, null);
      return readDraft(row);
    });
  }

  public inspectAuthorities(scope: ChannelProvisioningScope): Promise<ChannelAuthorityOverview> {
    return this.inWorkspace(scope, async (client) => {
      const result = await client.query<{
        version: number;
        status: ChannelProvisioningDraft["status"];
        has_test: boolean;
        strategy_version: number | null;
        template_snapshot: unknown;
      }>(
        "SELECT profile.version, profile.status, strategy.version_number AS strategy_version, " +
        "template.snapshot AS template_snapshot, EXISTS (SELECT 1 FROM channel_private_test_receipts test " +
        "WHERE test.workspace_id=profile.workspace_id AND test.channel_profile_id=profile.id) AS has_test " +
        "FROM channel_profiles profile " +
        "LEFT JOIN strategy_versions strategy ON strategy.id=profile.current_strategy_version_id " +
        "AND strategy.workspace_id=profile.workspace_id AND strategy.channel_profile_id=profile.id AND strategy.status='PUBLISHED' " +
        "LEFT JOIN template_versions template ON template.id=profile.current_template_version_id " +
        "AND template.workspace_id=profile.workspace_id AND template.channel_profile_id=profile.id AND template.status='PUBLISHED' " +
        "WHERE profile.workspace_id=$1 AND profile.id=$2 AND profile.provisioning_settings IS NOT NULL",
        [scope.workspaceId, scope.channelProfileId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "Le brouillon de chaîne est introuvable.");
      }
      const template = row.template_snapshot === null ? null : rehydrateTemplateVersionAuthorityV1(row.template_snapshot);
      const content = template?.content;
      return {
        version: row.version,
        canPublish: !row.has_test && (row.status === "DRAFT" || row.status === "ONBOARDING"),
        published: row.strategy_version === null || template === null ? null : {
          strategyVersion: row.strategy_version,
          templateVersion: template.versionNumber,
          template: content?.duration.formatClass !== "DOCUMENTARY_LAUNCH" ? null : {
            templateVersion: content.templateVersion,
            targetDurationMs: content.duration.targetMs,
            maximumConcurrentAssets: content.maximumConcurrentAssets,
            zones: content.zones,
          },
        },
      };
    });
  }

  public publishAuthorities(
    scope: ChannelProvisioningScope,
    expectedVersion: number,
    template: ChannelProductionTemplateInput,
  ): Promise<ChannelAuthorityPublication> {
    return this.inWorkspace(scope, async (client) => {
      const draft = await findDraft(client, scope, true);
      if (draft === null) {
        throw new DomainError("CHANNEL_PROVISIONING_NOT_FOUND", "Le brouillon de chaîne est introuvable.");
      }
      if ((draft.status !== "DRAFT" && draft.status !== "ONBOARDING")
        || (draft.version !== expectedVersion && draft.version !== expectedVersion + 1)) {
        return conflict("La version ou l’état du brouillon a changé.");
      }

      const values = [scope.workspaceId, scope.channelProfileId];
      const result = await client.query<{
        strategy_id: string | null;
        template_id: string | null;
        next_strategy: number;
        next_template: number;
      }>(
        "SELECT current_strategy_version_id AS strategy_id, current_template_version_id AS template_id, " +
        "(SELECT COALESCE(max(version_number), 0) + 1 FROM strategy_versions WHERE workspace_id=$1 AND channel_profile_id=$2) AS next_strategy, " +
        "(SELECT COALESCE(max(version_number), 0) + 1 FROM template_versions WHERE workspace_id=$1 AND channel_profile_id=$2) AS next_template " +
        "FROM channel_profiles WHERE workspace_id=$1 AND id=$2", values,
      );
      const versions = result.rows[0];
      if (versions === undefined) return conflict("Les versions du profil sont introuvables.");

      const occurredAt = new Date().toISOString();
      const versionScope = { workspaceId: scope.workspaceId, channelProfileId: scope.channelProfileId };
      const strategyDraft = (strategyVersionId: string, versionNumber: number) => createStrategyVersionDraftV1({
        ...versionScope, strategyVersionId, versionNumber,
        content: { ...draft.settings.strategy, editorialLanguage: draft.language },
        createdAt: occurredAt, createdBy: scope.actorId,
      });
      const templateDraft = (templateVersionId: string, versionNumber: number) => createTemplateVersionAuthorityDraftV1({
        content: createTemplateVersionV1({
          ...versionScope, templateVersionId, versionNumber, templateVersion: template.templateVersion, status: "DRAFT",
          canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
          duration: {
            formatClass: "DOCUMENTARY_LAUNCH", minimumDesiredMs: 480_000, targetMs: template.targetDurationMs,
            maximumDesiredMs: 720_000, audioMasterAuthoritative: true,
          },
          maximumConcurrentAssets: template.maximumConcurrentAssets, zones: template.zones,
          createdAt: occurredAt, publishedAt: null, publishedBy: null,
        }),
        createdBy: scope.actorId,
      });
      const strategies = new PostgresStrategyVersionRepository(client);
      const templates = new PostgresTemplateVersionAuthorityRepository(client);
      if (versions.strategy_id !== null && versions.template_id !== null) {
        const strategy = await strategies.getExact({ ...versionScope, strategyVersionId: versions.strategy_id });
        const currentTemplate = await templates.getExact({ ...versionScope, templateVersionId: versions.template_id });
        if (strategy?.status === "PUBLISHED" && currentTemplate?.status === "PUBLISHED"
          && strategy.contentHash === strategyDraft(strategy.strategyVersionId, strategy.versionNumber).contentHash
          && currentTemplate.contentHash === templateDraft(currentTemplate.templateVersionId, currentTemplate.versionNumber).contentHash) {
          return { version: draft.version, strategyVersion: strategy.versionNumber, templateVersion: currentTemplate.versionNumber };
        }
      }
      if (draft.version !== expectedVersion) return conflict("Les autorités du brouillon ont changé.");
      const test = await client.query(
        "SELECT 1 FROM channel_private_test_receipts WHERE workspace_id=$1 AND channel_profile_id=$2", values,
      );
      if (test.rowCount !== 0) return conflict("Le profil possède déjà une tentative de test privé.");

      const pendingStrategy = strategyDraft(randomUUID(), versions.next_strategy);
      const pendingTemplate = templateDraft(randomUUID(), versions.next_template);
      const publication = { publishedAt: occurredAt, publishedBy: scope.actorId };
      await strategies.insertDraft(pendingStrategy);
      const strategy = await strategies.publish(publishStrategyVersionV1(pendingStrategy, publication));
      await templates.insertDraft(pendingTemplate);
      const publishedTemplate = await templates.publish(publishTemplateVersionAuthorityV1(pendingTemplate, publication));
      const strategyRef = {
        strategyVersionId: strategy.strategyVersionId, versionNumber: strategy.versionNumber, contentHash: strategy.contentHash,
      };
      const templateRef = {
        templateVersionId: publishedTemplate.templateVersionId, versionNumber: publishedTemplate.versionNumber,
        contentHash: publishedTemplate.contentHash,
      };
      const current = await new PostgresCurrentAuthorityRepository(client).setCurrent({
        ...versionScope, expectedChannelVersion: expectedVersion, strategy: strategyRef, template: templateRef,
      });
      await client.query(
        "INSERT INTO audit_logs (id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,before_summary,after_summary) " +
        "VALUES ($1,$2,'USER',$3,'CHANNEL_AUTHORITIES_PUBLISHED','CHANNEL_PROFILE',$4,$5,$6)",
        [randomUUID(), scope.workspaceId, scope.actorId, scope.channelProfileId,
          JSON.stringify({ version: draft.version, strategyVersionId: versions.strategy_id, templateVersionId: versions.template_id }),
          JSON.stringify({ version: current.channelVersion, strategy: strategyRef, template: templateRef })],
      );
      return { version: current.channelVersion, strategyVersion: strategy.versionNumber, templateVersion: publishedTemplate.versionNumber };
    });
  }
}
