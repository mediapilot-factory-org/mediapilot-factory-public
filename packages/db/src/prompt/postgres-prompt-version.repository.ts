import {
  type FindPublishedPromptVersionByIdInput,
  type FindPublishedPromptVersionByKeyInput,
  type PromptVersionRepository,
  type PublishPromptVersionRecord,
  type StoredPromptVersion,
} from "@mediapilot/application";
import {
  DomainError,
  createPromptDefinition,
  createPromptVersion,
  type PromptDefinitionStatus,
  type PromptJsonObject,
  type PromptVersionStatus,
} from "@mediapilot/domain";
import {
  Pool,
  type PoolClient,
  type QueryResultRow,
} from "pg";

interface PromptRecordRow extends QueryResultRow {
  definition_id: string;
  workspace_id: string;
  key: string;
  purpose: string;
  definition_status: PromptDefinitionStatus;
  definition_created_at: Date;
  version_id: string;
  prompt_definition_id: string;
  version_number: number;
  version_status: PromptVersionStatus;
  content: string;
  input_schema: PromptJsonObject;
  output_schema: PromptJsonObject;
  model_policy: PromptJsonObject;
  content_hash: string;
  published_by: string | null;
  published_at: Date | null;
  version_created_at: Date;
}

interface PromptDefinitionRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  key: string;
  purpose: string;
  status: PromptDefinitionStatus;
  created_at: Date;
}

interface PromptVersionRow extends QueryResultRow {
  id: string;
  prompt_definition_id: string;
  version_number: number;
  status: PromptVersionStatus;
  content: string;
  input_schema: PromptJsonObject;
  output_schema: PromptJsonObject;
  model_policy: PromptJsonObject;
  content_hash: string;
  published_by: string | null;
  published_at: Date | null;
  created_at: Date;
}

const selectPublishedRecord = `
  SELECT
    definition.id AS definition_id,
    definition.workspace_id,
    definition.key,
    definition.purpose,
    definition.status AS definition_status,
    definition.created_at AS definition_created_at,
    version.id AS version_id,
    version.prompt_definition_id,
    version.version_number,
    version.status AS version_status,
    version.content,
    version.input_schema,
    version.output_schema,
    version.model_policy,
    version.content_hash,
    version.published_by,
    version.published_at,
    version.created_at AS version_created_at
  FROM prompt_versions AS version
  INNER JOIN prompt_definitions AS definition
    ON definition.id = version.prompt_definition_id
`;

function conflict(
  message: string,
  details: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "PROMPT_VERSION_CONFLICT",
    message,
    details,
  );
}

function mapStoredPromptVersion(
  row: PromptRecordRow,
): StoredPromptVersion {
  const definition = createPromptDefinition({
    id: row.definition_id,
    workspaceId: row.workspace_id,
    key: row.key,
    purpose: row.purpose,
    status: row.definition_status,
    createdAt: row.definition_created_at,
  });
  const version = createPromptVersion({
    id: row.version_id,
    promptDefinitionId: row.prompt_definition_id,
    versionNumber: row.version_number,
    status: row.version_status,
    content: row.content,
    inputSchema: row.input_schema,
    outputSchema: row.output_schema,
    modelPolicy: row.model_policy,
    contentHash: row.content_hash,
    publishedBy: row.published_by,
    publishedAt: row.published_at,
    createdAt: row.version_created_at,
  });

  if (version.status !== "PUBLISHED") {
    throw new Error(
      "Expected a published prompt version row",
    );
  }

  return { definition, version };
}

export class PostgresPromptVersionRepository
  implements PromptVersionRepository {
  public constructor(
    private readonly database: Pool | PoolClient,
  ) {}

  public async publish(
    input: PublishPromptVersionRecord,
  ): Promise<StoredPromptVersion> {
    if (this.database instanceof Pool) {
      const client = await this.database.connect();

      try {
        await client.query("BEGIN");
        const stored = await this.publishInTransaction(
          client,
          input,
        );
        await client.query("COMMIT");
        return stored;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }

    return this.publishInTransaction(this.database, input);
  }

  public async findPublishedById(
    input: FindPublishedPromptVersionByIdInput,
  ): Promise<StoredPromptVersion | null> {
    const result = await this.database.query<PromptRecordRow>(
      `${selectPublishedRecord}
       WHERE definition.workspace_id = $1
         AND version.id = $2
         AND version.status = 'PUBLISHED'`,
      [input.workspaceId, input.promptVersionId],
    );

    return result.rows[0]
      ? mapStoredPromptVersion(result.rows[0])
      : null;
  }

  public async findPublishedByKeyAndVersion(
    input: FindPublishedPromptVersionByKeyInput,
  ): Promise<StoredPromptVersion | null> {
    const result = await this.database.query<PromptRecordRow>(
      `${selectPublishedRecord}
       WHERE definition.workspace_id = $1
         AND definition.key = $2
         AND version.version_number = $3
         AND version.status = 'PUBLISHED'`,
      [input.workspaceId, input.key, input.versionNumber],
    );

    return result.rows[0]
      ? mapStoredPromptVersion(result.rows[0])
      : null;
  }

  private async publishInTransaction(
    client: PoolClient,
    input: PublishPromptVersionRecord,
  ): Promise<StoredPromptVersion> {
    if (
      input.version.promptDefinitionId !==
      input.definition.id
    ) {
      return conflict(
        "PromptVersion references another definition.",
        {
          definitionId: input.definition.id,
          promptDefinitionId:
            input.version.promptDefinitionId,
        },
      );
    }

    await this.assertPublisherAuthorized(client, input);
    await this.ensureDefinition(client, input);
    await client.query(
      `SELECT id FROM prompt_definitions WHERE id = $1 FOR UPDATE`,
      [input.definition.id],
    );
    await this.ensureVersion(client, input);

    const result = await client.query<PromptRecordRow>(
      `${selectPublishedRecord}
       WHERE definition.workspace_id = $1
         AND version.id = $2
         AND version.status = 'PUBLISHED'`,
      [input.definition.workspaceId, input.version.id],
    );
    const row = result.rows[0];

    if (!row) {
      throw new Error(
        "Published prompt version was not readable after insertion",
      );
    }

    return mapStoredPromptVersion(row);
  }

  private async assertPublisherAuthorized(
    client: PoolClient,
    input: PublishPromptVersionRecord,
  ): Promise<void> {
    const authorization = await client.query(
      `
        SELECT 1
        FROM workspace_memberships AS membership
        INNER JOIN users AS publisher
          ON publisher.id = membership.user_id
        WHERE membership.workspace_id = $1
          AND membership.user_id = $2
          AND membership.role IN (
            'OWNER', 'EDITOR', 'REVIEWER'
          )
          AND publisher.status = 'ACTIVE'
      `,
      [
        input.definition.workspaceId,
        input.version.publishedBy,
      ],
    );

    if (authorization.rowCount !== 1) {
      throw new DomainError(
        "PROMPT_PUBLICATION_NOT_ALLOWED",
        "The publisher is not authorized to publish prompts in this Workspace.",
        {
          workspaceId: input.definition.workspaceId,
          publishedBy: input.version.publishedBy,
        },
      );
    }
  }

  private async ensureDefinition(
    client: PoolClient,
    input: PublishPromptVersionRecord,
  ): Promise<void> {
    const inserted = await client.query<PromptDefinitionRow>(
      `
        INSERT INTO prompt_definitions (
          id, workspace_id, key, purpose, status, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT DO NOTHING
        RETURNING *
      `,
      [
        input.definition.id,
        input.definition.workspaceId,
        input.definition.key,
        input.definition.purpose,
        input.definition.status,
        input.definition.createdAt,
      ],
    );

    if (inserted.rows[0]) {
      return;
    }

    const byScope = await client.query<PromptDefinitionRow>(
      `
        SELECT *
        FROM prompt_definitions
        WHERE workspace_id = $1 AND key = $2
      `,
      [input.definition.workspaceId, input.definition.key],
    );
    const existing = byScope.rows[0];

    if (existing) {
      if (
        existing.id === input.definition.id &&
        existing.purpose === input.definition.purpose &&
        existing.status === input.definition.status
      ) {
        return;
      }

      return conflict(
        "A prompt definition with the same Workspace and key is incompatible.",
        {
          workspaceId: input.definition.workspaceId,
          key: input.definition.key,
          requestedId: input.definition.id,
          existingId: existing.id,
          requestedPurpose: input.definition.purpose,
          existingPurpose: existing.purpose,
        },
      );
    }

    const byId = await client.query<PromptDefinitionRow>(
      `SELECT * FROM prompt_definitions WHERE id = $1`,
      [input.definition.id],
    );

    return conflict(
      "The prompt definition identifier collides with another record.",
      {
        definitionId: input.definition.id,
        conflictingWorkspaceId:
          byId.rows[0]?.workspace_id ?? null,
        conflictingKey: byId.rows[0]?.key ?? null,
      },
    );
  }

  private async ensureVersion(
    client: PoolClient,
    input: PublishPromptVersionRecord,
  ): Promise<void> {
    const version = input.version;
    const inserted = await client.query<PromptVersionRow>(
      `
        INSERT INTO prompt_versions (
          id,
          prompt_definition_id,
          version_number,
          status,
          content,
          input_schema,
          output_schema,
          model_policy,
          content_hash,
          published_by,
          published_at,
          created_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11, $12
        )
        ON CONFLICT DO NOTHING
        RETURNING *
      `,
      [
        version.id,
        version.promptDefinitionId,
        version.versionNumber,
        version.status,
        version.content,
        version.inputSchema,
        version.outputSchema,
        version.modelPolicy,
        version.contentHash,
        version.publishedBy,
        version.publishedAt,
        version.createdAt,
      ],
    );

    if (inserted.rows[0]) {
      const laterVersion = await client.query<{
        highest_version: number | null;
      }>(
        `
          SELECT max(version_number) AS highest_version
          FROM prompt_versions
          WHERE prompt_definition_id = $1
            AND id <> $2
        `,
        [version.promptDefinitionId, version.id],
      );
      const highestVersion =
        laterVersion.rows[0]?.highest_version ?? null;

      if (
        highestVersion !== null &&
        version.versionNumber < highestVersion
      ) {
        return conflict(
          "A prompt version number must be greater than every existing version.",
          {
            promptDefinitionId: version.promptDefinitionId,
            requestedVersionNumber: version.versionNumber,
            highestExistingVersionNumber: highestVersion,
          },
        );
      }

      return;
    }

    const byVersion = await client.query<PromptVersionRow>(
      `
        SELECT *
        FROM prompt_versions
        WHERE prompt_definition_id = $1
          AND version_number = $2
      `,
      [version.promptDefinitionId, version.versionNumber],
    );
    const existingVersion = byVersion.rows[0];

    if (existingVersion) {
      if (
        existingVersion.id === version.id &&
        existingVersion.status === "PUBLISHED" &&
        existingVersion.content_hash ===
          version.contentHash
      ) {
        return;
      }

      return conflict(
        "The prompt version number already exists with another immutable payload or identifier.",
        {
          promptDefinitionId: version.promptDefinitionId,
          versionNumber: version.versionNumber,
          requestedId: version.id,
          existingId: existingVersion.id,
          requestedContentHash: version.contentHash,
          existingContentHash:
            existingVersion.content_hash,
        },
      );
    }

    const byHash = await client.query<PromptVersionRow>(
      `
        SELECT *
        FROM prompt_versions
        WHERE prompt_definition_id = $1
          AND content_hash = $2
      `,
      [version.promptDefinitionId, version.contentHash],
    );
    const existingContent = byHash.rows[0];

    if (existingContent) {
      return conflict(
        "The same prompt payload already exists under another version number.",
        {
          promptDefinitionId: version.promptDefinitionId,
          requestedVersionNumber: version.versionNumber,
          existingVersionNumber:
            existingContent.version_number,
          contentHash: version.contentHash,
        },
      );
    }

    const byId = await client.query<PromptVersionRow>(
      `SELECT * FROM prompt_versions WHERE id = $1`,
      [version.id],
    );

    return conflict(
      "The prompt version identifier collides with another record.",
      {
        promptVersionId: version.id,
        conflictingDefinitionId:
          byId.rows[0]?.prompt_definition_id ?? null,
      },
    );
  }
}
