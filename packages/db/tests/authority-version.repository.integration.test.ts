import assert from "node:assert/strict";
import test from "node:test";

import {
  AuthorityRepositoryError,
  type AuthorityRepositoryErrorCode,
} from "@mediapilot/application";
import {
  DomainError,
  createStrategyVersionDraftV1,
  createTemplateVersionAuthorityDraftV1,
  createTemplateVersionV1,
  publishStrategyVersionV1,
  publishTemplateVersionAuthorityV1,
  retireStrategyVersionV1,
  retireTemplateVersionAuthorityV1,
  type DomainErrorCode,
  type StrategyVersionV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import {
  Client,
  type Pool,
} from "pg";

import {
  PostgresCurrentAuthorityRepository,
  PostgresStrategyVersionRepository,
  PostgresTemplateVersionAuthorityRepository,
  createDatabasePool,
} from "../src/index.js";
import {
  runMigrations,
} from "../src/migrations/migration-runner.js";
import {
  PILOT_FIXTURES,
} from "../src/seed/pilot-fixtures.js";
import {
  seedPilotProfile,
} from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
const destructiveTestsEnabled =
  process.env.MEDIAPILOT_DB_TESTS === "1";

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const connectionString = databaseUrl;
const databaseName =
  new URL(connectionString).pathname.slice(1);

if (
  !destructiveTestsEnabled ||
  !databaseName.endsWith("_test")
) {
  throw new Error(
    "Authority repository integration tests require " +
      "MEDIAPILOT_DB_TESTS=1 and a database name ending with _test",
  );
}

const dedicatedDatabase =
  "mediapilot_authority_repository_test";
const workspaceId = PILOT_FIXTURES.workspace.id;
const channelProfileId =
  PILOT_FIXTURES.channelProfile.id;
const foreignWorkspaceId =
  "74000000-0000-4000-8000-000000000901";
const foreignWorkspaceChannelId =
  "74000000-0000-4000-8000-000000000902";
const foreignChannelId =
  "74000000-0000-4000-8000-000000000903";
const createdAt = "2026-08-20T08:00:00.000Z";
const publishedAt = "2026-08-20T09:00:00.000Z";

interface AuthorityScope {
  readonly workspaceId: string;
  readonly channelProfileId: string;
}

interface RawAuthorityOverrides {
  readonly snapshot?: unknown;
  readonly contentHash?: string;
  readonly versionNumber?: number;
}

function authorityId(sequence: number): string {
  return `74000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function strategyDraft(
  sequence: number,
  versionNumber: number,
  scope: AuthorityScope = {
    workspaceId,
    channelProfileId,
  },
): StrategyVersionV1 {
  return createStrategyVersionDraftV1({
    strategyVersionId: authorityId(sequence),
    workspaceId: scope.workspaceId,
    channelProfileId: scope.channelProfileId,
    versionNumber,
    content: {
      editorialLanguage: "fr-FR",
      targetAudience:
        `Audience éditoriale vérifiée ${sequence}.`,
      editorialPromise:
        "Expliquer les faits sans spéculation ni promesse absolue.",
      contentPillars: [
        "Faits vérifiés",
        "Contexte utile",
      ],
      editorialStyle: "Clair, calme et précis.",
      editorialConstraints: [
        "Séparer les faits des hypothèses.",
      ],
    },
    createdAt,
    createdBy: PILOT_FIXTURES.owner.id,
  });
}

function templateDraft(
  sequence: number,
  versionNumber: number,
  scope: AuthorityScope = {
    workspaceId,
    channelProfileId,
  },
): TemplateVersionAuthorityV1 {
  return createTemplateVersionAuthorityDraftV1({
    content: createTemplateVersionV1({
      templateVersionId: authorityId(sequence),
      workspaceId: scope.workspaceId,
      channelProfileId: scope.channelProfileId,
      versionNumber,
      templateVersion: `1.0.${sequence}`,
      status: "DRAFT",
      canvas: {
        width: 1920,
        height: 1080,
        aspectRatio: "16:9",
      },
      duration: {
        formatClass: "STANDARD",
        minimumDesiredMs: 510_000,
        targetMs: 555_000,
        maximumDesiredMs: 600_000,
        audioMasterAuthoritative: true,
      },
      maximumConcurrentAssets: 8,
      zones: [
        {
          name: "INTRO",
          layoutId: "layout-intro",
          typographyId: "type-intro",
          minimumDurationMs: 5_000,
          maximumDurationMs: 30_000,
        },
        {
          name: "BODY",
          layoutId: "layout-body",
          typographyId: "type-body",
          minimumDurationMs: 450_000,
          maximumDurationMs: 570_000,
        },
        {
          name: "OUTRO",
          layoutId: "layout-outro",
          typographyId: "type-outro",
          minimumDurationMs: 5_000,
          maximumDurationMs: 30_000,
        },
      ],
      createdAt,
      publishedBy: null,
      publishedAt: null,
    }),
    createdBy: PILOT_FIXTURES.owner.id,
  });
}

function publishStrategy(
  draft: StrategyVersionV1,
): StrategyVersionV1 {
  return publishStrategyVersionV1(draft, {
    publishedAt,
    publishedBy: PILOT_FIXTURES.owner.id,
  });
}

function publishTemplate(
  draft: TemplateVersionAuthorityV1,
): TemplateVersionAuthorityV1 {
  return publishTemplateVersionAuthorityV1(draft, {
    publishedAt,
    publishedBy: PILOT_FIXTURES.owner.id,
  });
}

function strategyReference(
  version: StrategyVersionV1,
) {
  return {
    strategyVersionId: version.strategyVersionId,
    versionNumber: version.versionNumber,
    contentHash: version.contentHash,
  } as const;
}

function templateReference(
  version: TemplateVersionAuthorityV1,
) {
  return {
    templateVersionId: version.templateVersionId,
    versionNumber: version.versionNumber,
    contentHash: version.contentHash,
  } as const;
}

function malformedReferences(
  idField: "strategyVersionId" | "templateVersionId",
): readonly unknown[] {
  const accessor = Object.defineProperties({}, {
    [idField]: {
      enumerable: true,
      get(): never {
        throw new Error("Authority reference getters must not run.");
      },
    },
    versionNumber: {
      enumerable: true,
      value: 1,
    },
    contentHash: {
      enumerable: true,
      value: "0".repeat(64),
    },
  });
  return [
    undefined,
    7,
    { [idField]: authorityId(99) },
    {
      [idField]: authorityId(99),
      versionNumber: 1,
      contentHash: "0".repeat(64),
      unexpected: true,
    },
    accessor,
  ];
}

function isAuthorityError(
  error: unknown,
  code: AuthorityRepositoryErrorCode,
): boolean {
  return error instanceof AuthorityRepositoryError &&
    error.code === code;
}

async function expectAuthorityError(
  operation: Promise<unknown>,
  code: AuthorityRepositoryErrorCode,
): Promise<void> {
  await assert.rejects(
    operation,
    (error: unknown) => isAuthorityError(error, code),
  );
}

async function expectDomainError(
  operation: Promise<unknown>,
  code: DomainErrorCode,
): Promise<void> {
  await assert.rejects(
    operation,
    (error: unknown) =>
      error instanceof DomainError && error.code === code,
  );
}

function createDatabaseUrl(name: string): string {
  if (!/^[a-z0-9_]+$/u.test(name)) {
    throw new Error(`Unsafe database name: ${name}`);
  }
  const url = new URL(connectionString);
  url.pathname = `/${name}`;
  return url.toString();
}

async function withAdminClient<T>(
  operation: (client: Client) => Promise<T>,
): Promise<T> {
  const adminUrl = new URL(connectionString);
  adminUrl.pathname = "/postgres";
  const client = new Client({
    connectionString: adminUrl.toString(),
  });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function dropDatabase(name: string): Promise<void> {
  if (!/^[a-z0-9_]+$/u.test(name)) {
    throw new Error(`Unsafe database name: ${name}`);
  }
  await withAdminClient(async (client) => {
    await client.query(
      `
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()
      `,
      [name],
    );
    await client.query(`DROP DATABASE IF EXISTS "${name}"`);
  });
}

async function createDatabase(name: string): Promise<void> {
  await dropDatabase(name);
  await withAdminClient(async (client) => {
    await client.query(`CREATE DATABASE "${name}"`);
  });
}

async function seedForeignScopes(pool: Pool): Promise<void> {
  await pool.query(
    `
      INSERT INTO workspaces (
        id, name, slug, status, default_timezone,
        created_at, updated_at
      ) VALUES (
        $1, 'Authority foreign workspace',
        'authority-foreign-workspace', 'ACTIVE',
        'Europe/Paris', $2, $2
      )
    `,
    [foreignWorkspaceId, createdAt],
  );
  await pool.query(
    `
      INSERT INTO channel_profiles (
        id, workspace_id, name, slug, niche, language,
        country, timezone, status, created_at, updated_at,
        version
      ) VALUES
      (
        $2, $1, 'Authority foreign workspace channel',
        'authority-foreign-workspace-channel', 'Tests', 'fr',
        'FR', 'Europe/Paris', 'ACTIVE', $4, $4, 1
      ),
      (
        $3, $5, 'Authority foreign channel',
        'authority-foreign-channel', 'Tests', 'fr',
        'FR', 'Europe/Paris', 'ACTIVE', $4, $4, 1
      )
    `,
    [
      foreignWorkspaceId,
      foreignWorkspaceChannelId,
      foreignChannelId,
      createdAt,
      workspaceId,
    ],
  );
}

async function insertRawStrategy(
  pool: Pool,
  version: StrategyVersionV1,
  overrides: RawAuthorityOverrides = {},
): Promise<void> {
  await pool.query(
    `
      INSERT INTO strategy_versions (
        id, workspace_id, channel_profile_id, version_number,
        status, schema_version, content_hash, snapshot,
        created_at, created_by, published_at, published_by
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8::jsonb,
        $9, $10, $11, $12
      )
    `,
    [
      version.strategyVersionId,
      version.workspaceId,
      version.channelProfileId,
      overrides.versionNumber ?? version.versionNumber,
      version.status,
      version.schemaVersion,
      overrides.contentHash ?? version.contentHash,
      JSON.stringify(overrides.snapshot ?? version),
      version.createdAt,
      version.createdBy,
      version.publishedAt,
      version.publishedBy,
    ],
  );
}

async function insertRawTemplate(
  pool: Pool,
  version: TemplateVersionAuthorityV1,
  overrides: RawAuthorityOverrides = {},
): Promise<void> {
  await pool.query(
    `
      INSERT INTO template_versions (
        id, workspace_id, channel_profile_id, version_number,
        status, schema_version, content_hash, snapshot,
        created_at, created_by, published_at, published_by
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8::jsonb,
        $9, $10, $11, $12
      )
    `,
    [
      version.templateVersionId,
      version.workspaceId,
      version.channelProfileId,
      overrides.versionNumber ?? version.versionNumber,
      version.status,
      version.schemaVersion,
      overrides.contentHash ?? version.contentHash,
      JSON.stringify(overrides.snapshot ?? version),
      version.createdAt,
      version.createdBy,
      version.publishedAt,
      version.publishedBy,
    ],
  );
}

test(
  "authority repositories persist exact lifecycle snapshots and fail closed",
  async (context) => {
    const targetConnectionString =
      createDatabaseUrl(dedicatedDatabase);
    let poolToClose: Pool | undefined;

    await createDatabase(dedicatedDatabase);
    try {
      await runMigrations({
        connectionString: targetConnectionString,
        direction: "up",
      });
      await seedPilotProfile({
        connectionString: targetConnectionString,
      });

      const pool = createDatabasePool({
        connectionString: targetConnectionString,
        maxConnections: 8,
      });
      poolToClose = pool;
      const strategies =
        new PostgresStrategyVersionRepository(pool);
      const templates =
        new PostgresTemplateVersionAuthorityRepository(pool);
      const currents =
        new PostgresCurrentAuthorityRepository(pool);
      const primaryStrategyDraft = strategyDraft(1, 1);
      const primaryTemplateDraft = templateDraft(2, 1);
      const primaryStrategyPublished =
        publishStrategy(primaryStrategyDraft);
      const primaryTemplatePublished =
        publishTemplate(primaryTemplateDraft);
      let retiredStrategy!: StrategyVersionV1;
      let retiredTemplate!: TemplateVersionAuthorityV1;

      await seedForeignScopes(pool);

      await context.test(
        "AC 1-2 persist and read exact Strategy and Template drafts",
        async () => {
          assert.deepEqual(
            await strategies.insertDraft(primaryStrategyDraft),
            primaryStrategyDraft,
          );
          assert.deepEqual(
            await strategies.getExact({
              workspaceId,
              channelProfileId,
              strategyVersionId:
                primaryStrategyDraft.strategyVersionId,
            }),
            primaryStrategyDraft,
          );
          assert.deepEqual(
            await templates.insertDraft(primaryTemplateDraft),
            primaryTemplateDraft,
          );
          assert.deepEqual(
            await templates.getExact({
              workspaceId,
              channelProfileId,
              templateVersionId:
                primaryTemplateDraft.templateVersionId,
            }),
            primaryTemplateDraft,
          );
        },
      );

      await context.test(
        "AC 3 publishes both authorities idempotently",
        async () => {
          assert.deepEqual(
            await strategies.publish(primaryStrategyPublished),
            primaryStrategyPublished,
          );
          assert.deepEqual(
            await strategies.publish(primaryStrategyPublished),
            primaryStrategyPublished,
          );
          assert.deepEqual(
            await templates.publish(primaryTemplatePublished),
            primaryTemplatePublished,
          );
          assert.deepEqual(
            await templates.publish(primaryTemplatePublished),
            primaryTemplatePublished,
          );
        },
      );

      await context.test(
        "AC 4 and 6 retire idempotently and retain exact history",
        async () => {
          const strategy = strategyDraft(3, 2);
          const template = templateDraft(4, 2);
          await strategies.insertDraft(strategy);
          await templates.insertDraft(template);
          const publishedStrategy = await strategies.publish(
            publishStrategy(strategy),
          );
          const publishedTemplate = await templates.publish(
            publishTemplate(template),
          );
          retiredStrategy = retireStrategyVersionV1(
            publishedStrategy,
          );
          retiredTemplate = retireTemplateVersionAuthorityV1(
            publishedTemplate,
          );
          assert.deepEqual(
            await strategies.retire(retiredStrategy),
            retiredStrategy,
          );
          assert.deepEqual(
            await strategies.retire(retiredStrategy),
            retiredStrategy,
          );
          assert.deepEqual(
            await templates.retire(retiredTemplate),
            retiredTemplate,
          );
          assert.deepEqual(
            await templates.retire(retiredTemplate),
            retiredTemplate,
          );
          assert.deepEqual(
            await strategies.getExact({
              workspaceId,
              channelProfileId,
              strategyVersionId:
                retiredStrategy.strategyVersionId,
            }),
            retiredStrategy,
          );
          assert.deepEqual(
            await templates.getExact({
              workspaceId,
              channelProfileId,
              templateVersionId:
                retiredTemplate.templateVersionId,
            }),
            retiredTemplate,
          );
        },
      );

      await context.test(
        "AC 5 rejects mutation and deletion of published authorities",
        async () => {
          const divergentStrategy = publishStrategy(
            createStrategyVersionDraftV1({
              strategyVersionId:
                primaryStrategyDraft.strategyVersionId,
              workspaceId: primaryStrategyDraft.workspaceId,
              channelProfileId:
                primaryStrategyDraft.channelProfileId,
              versionNumber: primaryStrategyDraft.versionNumber,
              content: {
                ...primaryStrategyDraft.content,
                editorialPromise: "Promesse divergente.",
              },
              createdAt: primaryStrategyDraft.createdAt,
              createdBy: primaryStrategyDraft.createdBy,
            }),
          );
          const divergentTemplate = publishTemplate(
            createTemplateVersionAuthorityDraftV1({
              content: createTemplateVersionV1({
                templateVersionId:
                  primaryTemplateDraft.templateVersionId,
                workspaceId: primaryTemplateDraft.workspaceId,
                channelProfileId:
                  primaryTemplateDraft.channelProfileId,
                versionNumber:
                  primaryTemplateDraft.versionNumber,
                templateVersion:
                  primaryTemplateDraft.content.templateVersion,
                status: "DRAFT",
                canvas: primaryTemplateDraft.content.canvas,
                duration: primaryTemplateDraft.content.duration,
                maximumConcurrentAssets: 7,
                zones: primaryTemplateDraft.content.zones,
                createdAt: primaryTemplateDraft.createdAt,
                publishedAt: null,
                publishedBy: null,
              }),
              createdBy: primaryTemplateDraft.createdBy,
            }),
          );
          await expectAuthorityError(
            strategies.publish(divergentStrategy),
            "AUTHORITY_VERSION_CONFLICT",
          );
          await expectAuthorityError(
            templates.publish(divergentTemplate),
            "AUTHORITY_VERSION_CONFLICT",
          );
          const strategyRetirement = retireStrategyVersionV1(
            primaryStrategyPublished,
          );
          const forgedStrategyRetirement = {
            ...strategyRetirement,
            content: {
              ...strategyRetirement.content,
              editorialPromise: "Promesse SQL divergente.",
            },
          };
          await assert.rejects(
            pool.query(
              `
                UPDATE strategy_versions
                SET status = 'RETIRED', snapshot = $2::jsonb
                WHERE id = $1
              `,
              [
                primaryStrategyPublished.strategyVersionId,
                JSON.stringify(forgedStrategyRetirement),
              ],
            ),
            /identity and normative content are immutable/iu,
          );
          const templateRetirement =
            retireTemplateVersionAuthorityV1(
              primaryTemplatePublished,
            );
          const forgedTemplateRetirement = {
            ...templateRetirement,
            content: {
              ...templateRetirement.content,
              maximumConcurrentAssets: 7,
            },
          };
          await assert.rejects(
            pool.query(
              `
                UPDATE template_versions
                SET status = 'RETIRED', snapshot = $2::jsonb
                WHERE id = $1
              `,
              [
                primaryTemplatePublished.templateVersionId,
                JSON.stringify(forgedTemplateRetirement),
              ],
            ),
            /identity and normative content are immutable/iu,
          );
          await assert.rejects(
            pool.query(
              "DELETE FROM strategy_versions WHERE id = $1",
              [primaryStrategyPublished.strategyVersionId],
            ),
            /cannot be deleted/iu,
          );
          await assert.rejects(
            pool.query(
              "DELETE FROM template_versions WHERE id = $1",
              [primaryTemplatePublished.templateVersionId],
            ),
            /cannot be deleted/iu,
          );
        },
      );

      await context.test(
        "AC 7-8 isolate exact reads and reject foreign draft scopes",
        async () => {
          assert.equal(
            await strategies.getExact({
              workspaceId: foreignWorkspaceId,
              channelProfileId,
              strategyVersionId:
                primaryStrategyPublished.strategyVersionId,
            }),
            null,
          );
          assert.equal(
            await templates.getExact({
              workspaceId,
              channelProfileId: foreignChannelId,
              templateVersionId:
                primaryTemplatePublished.templateVersionId,
            }),
            null,
          );
          await expectAuthorityError(
            strategies.insertDraft(
              strategyDraft(5, 30, {
                workspaceId: foreignWorkspaceId,
                channelProfileId,
              }),
            ),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
          await expectAuthorityError(
            templates.insertDraft(
              templateDraft(6, 30, {
                workspaceId,
                channelProfileId:
                  foreignWorkspaceChannelId,
              }),
            ),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
        },
      );

      await context.test(
        "AC 9-10 reject duplicate scoped numbers and duplicate UUIDs",
        async () => {
          await expectAuthorityError(
            strategies.insertDraft(strategyDraft(7, 1)),
            "AUTHORITY_VERSION_CONFLICT",
          );
          await expectAuthorityError(
            templates.insertDraft(templateDraft(8, 1)),
            "AUTHORITY_VERSION_CONFLICT",
          );
          await expectAuthorityError(
            strategies.insertDraft(
              strategyDraft(1, 31),
            ),
            "AUTHORITY_VERSION_CONFLICT",
          );
          await expectAuthorityError(
            templates.insertDraft(
              templateDraft(2, 31),
            ),
            "AUTHORITY_VERSION_CONFLICT",
          );
        },
      );

      await context.test(
        "a supplied PoolClient stays in the caller-owned transaction",
        async () => {
          const client = await pool.connect();
          let transactionOpen = false;
          const draft = strategyDraft(99, 99);
          try {
            await client.query("BEGIN");
            transactionOpen = true;
            const clientStrategies =
              new PostgresStrategyVersionRepository(client);
            assert.deepEqual(
              await clientStrategies.insertDraft(draft),
              draft,
            );
            assert.deepEqual(
              await clientStrategies.getExact({
                workspaceId,
                channelProfileId,
                strategyVersionId: draft.strategyVersionId,
              }),
              draft,
            );
            await client.query("ROLLBACK");
            transactionOpen = false;
          } finally {
            if (transactionOpen) {
              await client.query("ROLLBACK");
            }
            client.release();
          }
          assert.equal(
            await strategies.getExact({
              workspaceId,
              channelProfileId,
              strategyVersionId: draft.strategyVersionId,
            }),
            null,
          );
        },
      );

      await context.test(
        "AC 11-13 detect forged JSON, hashes, and column metadata",
        async () => {
          const forgedContent = strategyDraft(9, 40);
          const forgedSnapshot = structuredClone(
            forgedContent,
          ) as unknown as Record<string, unknown>;
          (
            forgedSnapshot.content as Record<string, unknown>
          ).editorialPromise = "Contenu falsifié.";
          await insertRawStrategy(pool, forgedContent, {
            snapshot: forgedSnapshot,
          });
          await expectAuthorityError(
            strategies.getExact({
              workspaceId,
              channelProfileId,
              strategyVersionId:
                forgedContent.strategyVersionId,
            }),
            "AUTHORITY_VERSION_RECONCILIATION_REQUIRED",
          );

          const forgedHash = strategyDraft(10, 41);
          const hashSnapshot = {
            ...structuredClone(forgedHash),
            contentHash: "0".repeat(64),
          };
          await insertRawStrategy(pool, forgedHash, {
            snapshot: hashSnapshot,
            contentHash: "0".repeat(64),
          });
          await expectAuthorityError(
            strategies.getExact({
              workspaceId,
              channelProfileId,
              strategyVersionId: forgedHash.strategyVersionId,
            }),
            "AUTHORITY_VERSION_RECONCILIATION_REQUIRED",
          );

          const divergentMetadata = templateDraft(11, 42);
          await assert.rejects(
            insertRawTemplate(pool, divergentMetadata, {
              versionNumber: divergentMetadata.versionNumber + 1,
            }),
            /template_versions_snapshot_valid/iu,
          );
        },
      );

      await context.test(
        "AC 14-19 enforce scoped published current authorities and CAS",
        async () => {
          const foreignWorkspaceScope = {
            workspaceId: foreignWorkspaceId,
            channelProfileId: foreignWorkspaceChannelId,
          } as const;
          const foreignChannelScope = {
            workspaceId,
            channelProfileId: foreignChannelId,
          } as const;
          const foreignWorkspaceStrategy = strategyDraft(
            12,
            1,
            foreignWorkspaceScope,
          );
          const foreignWorkspaceTemplate = templateDraft(
            13,
            1,
            foreignWorkspaceScope,
          );
          const foreignChannelStrategy = strategyDraft(
            14,
            1,
            foreignChannelScope,
          );
          const foreignChannelTemplate = templateDraft(
            15,
            1,
            foreignChannelScope,
          );
          const currentDraftStrategy = strategyDraft(16, 50);
          const currentDraftTemplate = templateDraft(17, 50);

          for (const draft of [
            foreignWorkspaceStrategy,
            foreignChannelStrategy,
            currentDraftStrategy,
          ]) {
            await strategies.insertDraft(draft);
          }
          for (const draft of [
            foreignWorkspaceTemplate,
            foreignChannelTemplate,
            currentDraftTemplate,
          ]) {
            await templates.insertDraft(draft);
          }
          const foreignWorkspacePublishedStrategy =
            await strategies.publish(
              publishStrategy(foreignWorkspaceStrategy),
            );
          const foreignWorkspacePublishedTemplate =
            await templates.publish(
              publishTemplate(foreignWorkspaceTemplate),
            );
          const foreignChannelPublishedStrategy =
            await strategies.publish(
              publishStrategy(foreignChannelStrategy),
            );
          const foreignChannelPublishedTemplate =
            await templates.publish(
              publishTemplate(foreignChannelTemplate),
            );

          await expectAuthorityError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: strategyReference(
                foreignWorkspacePublishedStrategy,
              ),
              template: templateReference(
                foreignWorkspacePublishedTemplate,
              ),
            }),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
          await expectAuthorityError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: null,
              template: templateReference(
                foreignWorkspacePublishedTemplate,
              ),
            }),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
          await expectAuthorityError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: null,
              template: templateReference(
                foreignChannelPublishedTemplate,
              ),
            }),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
          await expectAuthorityError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: strategyReference(
                foreignChannelPublishedStrategy,
              ),
              template: templateReference(
                foreignChannelPublishedTemplate,
              ),
            }),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
          await expectDomainError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: strategyReference(currentDraftStrategy),
              template: null,
            }),
            "STRATEGY_VERSION_NOT_PUBLISHED",
          );
          await expectDomainError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: null,
              template: templateReference(currentDraftTemplate),
            }),
            "TEMPLATE_VERSION_AUTHORITY_NOT_PUBLISHED",
          );
          await expectDomainError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: strategyReference(retiredStrategy),
              template: null,
            }),
            "STRATEGY_VERSION_NOT_PUBLISHED",
          );
          await expectDomainError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: null,
              template: templateReference(retiredTemplate),
            }),
            "TEMPLATE_VERSION_AUTHORITY_NOT_PUBLISHED",
          );

          for (const reference of malformedReferences(
            "strategyVersionId",
          )) {
            await expectAuthorityError(
              currents.setCurrent({
                workspaceId,
                channelProfileId,
                expectedChannelVersion: 1,
                strategy: reference as never,
                template: null,
              }),
              "AUTHORITY_VERSION_NOT_FOUND",
            );
          }
          for (const reference of malformedReferences(
            "templateVersionId",
          )) {
            await expectAuthorityError(
              currents.setCurrent({
                workspaceId,
                channelProfileId,
                expectedChannelVersion: 1,
                strategy: null,
                template: reference as never,
              }),
              "AUTHORITY_VERSION_NOT_FOUND",
            );
          }

          await expectAuthorityError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: {
                ...strategyReference(primaryStrategyPublished),
                versionNumber:
                  primaryStrategyPublished.versionNumber + 1,
              },
              template: null,
            }),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
          await expectAuthorityError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 1,
              strategy: null,
              template: {
                ...templateReference(primaryTemplatePublished),
                contentHash: "0".repeat(64),
              },
            }),
            "AUTHORITY_VERSION_NOT_FOUND",
          );
          const untouchedCurrent = await pool.query<{
            current_strategy_version_id: string | null;
            current_template_version_id: string | null;
            version: number;
          }>(
            `
              SELECT
                current_strategy_version_id,
                current_template_version_id,
                version
              FROM channel_profiles
              WHERE workspace_id = $1 AND id = $2
            `,
            [workspaceId, channelProfileId],
          );
          assert.deepEqual(untouchedCurrent.rows[0], {
            current_strategy_version_id: null,
            current_template_version_id: null,
            version: 1,
          });

          const strategyOnly = await currents.setCurrent({
            workspaceId,
            channelProfileId,
            expectedChannelVersion: 1,
            strategy: strategyReference(
              primaryStrategyPublished,
            ),
            template: null,
          });
          assert.equal(strategyOnly.channelVersion, 2);
          assert.deepEqual(
            strategyOnly.strategy,
            primaryStrategyPublished,
          );
          assert.equal(strategyOnly.template, null);
          const persistedStrategyOnly = await pool.query<{
            current_strategy_version_id: string | null;
            current_template_version_id: string | null;
            version: number;
          }>(
            `
              SELECT
                current_strategy_version_id,
                current_template_version_id,
                version
              FROM channel_profiles
              WHERE workspace_id = $1 AND id = $2
            `,
            [workspaceId, channelProfileId],
          );
          assert.deepEqual(persistedStrategyOnly.rows[0], {
            current_strategy_version_id:
              primaryStrategyPublished.strategyVersionId,
            current_template_version_id: null,
            version: 2,
          });

          const selected = await currents.setCurrent({
            workspaceId,
            channelProfileId,
            expectedChannelVersion: 2,
            strategy: strategyReference(
              primaryStrategyPublished,
            ),
            template: templateReference(
              primaryTemplatePublished,
            ),
          });
          assert.equal(selected.channelVersion, 3);
          assert.deepEqual(
            selected.strategy,
            primaryStrategyPublished,
          );
          assert.deepEqual(
            selected.template,
            primaryTemplatePublished,
          );

          const beforeSamePair = await pool.query<{
            readonly row_version: string;
            readonly updated_at: string;
          }>(
            `
              SELECT xmin::text AS row_version, updated_at::text
              FROM channel_profiles
              WHERE workspace_id = $1 AND id = $2
            `,
            [workspaceId, channelProfileId],
          );
          const samePair = await currents.setCurrent({
            workspaceId,
            channelProfileId,
            expectedChannelVersion: 3,
            strategy: strategyReference(
              primaryStrategyPublished,
            ),
            template: templateReference(
              primaryTemplatePublished,
            ),
          });
          assert.equal(samePair.channelVersion, 3);
          const afterSamePair = await pool.query<{
            readonly row_version: string;
            readonly updated_at: string;
          }>(
            `
              SELECT xmin::text AS row_version, updated_at::text
              FROM channel_profiles
              WHERE workspace_id = $1 AND id = $2
            `,
            [workspaceId, channelProfileId],
          );
          assert.deepEqual(
            afterSamePair.rows[0],
            beforeSamePair.rows[0],
          );
          await expectAuthorityError(
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 2,
              strategy: strategyReference(
                primaryStrategyPublished,
              ),
              template: templateReference(
                primaryTemplatePublished,
              ),
            }),
            "CURRENT_AUTHORITY_VERSION_CONFLICT",
          );

          await expectAuthorityError(
            strategies.retire(
              retireStrategyVersionV1(
                primaryStrategyPublished,
              ),
            ),
            "AUTHORITY_VERSION_CONFLICT",
          );
          await expectAuthorityError(
            templates.retire(
              retireTemplateVersionAuthorityV1(
                primaryTemplatePublished,
              ),
            ),
            "AUTHORITY_VERSION_CONFLICT",
          );

          const cleared = await currents.setCurrent({
            workspaceId,
            channelProfileId,
            expectedChannelVersion: 3,
            strategy: null,
            template: null,
          });
          assert.deepEqual(cleared, {
            channelVersion: 4,
            strategy: null,
            template: null,
          });

          const concurrentStrategyA = strategyDraft(18, 51);
          const concurrentTemplateA = templateDraft(19, 51);
          const concurrentStrategyB = strategyDraft(20, 52);
          const concurrentTemplateB = templateDraft(21, 52);
          await strategies.insertDraft(concurrentStrategyA);
          await templates.insertDraft(concurrentTemplateA);
          await strategies.insertDraft(concurrentStrategyB);
          await templates.insertDraft(concurrentTemplateB);
          const pairA = {
            strategy: await strategies.publish(
              publishStrategy(concurrentStrategyA),
            ),
            template: await templates.publish(
              publishTemplate(concurrentTemplateA),
            ),
          };
          const pairB = {
            strategy: await strategies.publish(
              publishStrategy(concurrentStrategyB),
            ),
            template: await templates.publish(
              publishTemplate(concurrentTemplateB),
            ),
          };
          const races = await Promise.allSettled([
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 4,
              strategy: strategyReference(pairA.strategy),
              template: templateReference(pairA.template),
            }),
            currents.setCurrent({
              workspaceId,
              channelProfileId,
              expectedChannelVersion: 4,
              strategy: strategyReference(pairB.strategy),
              template: templateReference(pairB.template),
            }),
          ]);
          assert.equal(
            races.filter((result) => result.status === "fulfilled")
              .length,
            1,
          );
          const rejected = races.find(
            (result) => result.status === "rejected",
          );
          assert.ok(rejected?.status === "rejected");
          assert.ok(
            isAuthorityError(
              rejected.reason,
              "CURRENT_AUTHORITY_VERSION_CONFLICT",
            ),
          );

          const persistedCurrent = await pool.query<{
            current_strategy_version_id: string | null;
            current_template_version_id: string | null;
            version: number;
          }>(
            `
              SELECT
                current_strategy_version_id,
                current_template_version_id,
                version
              FROM channel_profiles
              WHERE workspace_id = $1 AND id = $2
            `,
            [workspaceId, channelProfileId],
          );
          const row = persistedCurrent.rows[0];
          assert.equal(row?.version, 5);
          assert.ok(
            (
              row?.current_strategy_version_id ===
                pairA.strategy.strategyVersionId &&
              row.current_template_version_id ===
                pairA.template.templateVersionId
            ) || (
              row?.current_strategy_version_id ===
                pairB.strategy.strategyVersionId &&
              row.current_template_version_id ===
                pairB.template.templateVersionId
            ),
          );
        },
      );
      await context.test(
        "persists and selects a published documentary template without changing STANDARD history",
        async () => {
          const { schemaVersion: _schemaVersion, contentHash: _contentHash, ...standard } = primaryTemplateDraft.content;
          const documentaryDraft = createTemplateVersionAuthorityDraftV1({
            createdBy: primaryTemplateDraft.createdBy,
            content: createTemplateVersionV1({
              ...standard,
              templateVersionId: authorityId(22),
              versionNumber: 53,
              templateVersion: "1.0.22",
              duration: {
                formatClass: "DOCUMENTARY_LAUNCH",
                minimumDesiredMs: 480_000,
                targetMs: 600_000,
                maximumDesiredMs: 720_000,
                audioMasterAuthoritative: true,
              },
              zones: standard.zones.map((zone) =>
                zone.name === "BODY" ? { ...zone, maximumDurationMs: 660_000 } : zone,
              ),
            }),
          });
          assert.deepEqual(await templates.insertDraft(documentaryDraft), documentaryDraft);
          const documentaryPublished = publishTemplate(documentaryDraft);
          assert.deepEqual(await templates.publish(documentaryPublished), documentaryPublished);
          assert.equal(documentaryPublished.contentHash, documentaryDraft.contentHash);
          assert.deepEqual(await templates.getExact({
            workspaceId, channelProfileId, templateVersionId: documentaryPublished.templateVersionId,
          }), documentaryPublished);
          const current = await currents.setCurrent({
            workspaceId,
            channelProfileId,
            expectedChannelVersion: 5,
            strategy: strategyReference(primaryStrategyPublished),
            template: templateReference(documentaryPublished),
          });
          assert.equal(current.channelVersion, 6);
          assert.deepEqual(current.template, documentaryPublished);
          assert.deepEqual(await templates.getExact({
            workspaceId, channelProfileId, templateVersionId: primaryTemplatePublished.templateVersionId,
          }), primaryTemplatePublished);
        },
      );
    } finally {
      try {
        await poolToClose?.end();
      } finally {
        await dropDatabase(dedicatedDatabase);
      }
    }
  },
);
