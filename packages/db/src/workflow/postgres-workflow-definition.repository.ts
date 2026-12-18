import type {
  PublishWorkflowDefinitionRecord,
  StoredWorkflowDefinition,
  WorkflowDefinitionRepository,
} from "@mediapilot/application";
import {
  DomainError,
  type WorkflowDefinitionGraph,
  type WorkflowDefinitionStatus,
} from "@mediapilot/domain";
import type {
  Pool,
  QueryResultRow,
} from "pg";

interface WorkflowDefinitionRow extends QueryResultRow {
  id: string;
  key: string;
  version_number: number;
  status: WorkflowDefinitionStatus;
  graph: WorkflowDefinitionGraph;
  content_hash: string;
  created_at: Date;
}

function mapPublishedDefinition(
  row: WorkflowDefinitionRow,
): StoredWorkflowDefinition {
  if (row.status !== "PUBLISHED") {
    throw new Error(
      "Expected a published workflow definition",
    );
  }

  return {
    id: row.id,
    key: row.key,
    versionNumber: row.version_number,
    status: row.status,
    graph: row.graph,
    contentHash: row.content_hash,
    createdAt: row.created_at,
  };
}

export class PostgresWorkflowDefinitionRepository
  implements WorkflowDefinitionRepository {
  public constructor(
    private readonly pool: Pool,
  ) {}

  public async publish(
    input: PublishWorkflowDefinitionRecord,
  ): Promise<StoredWorkflowDefinition> {
    const inserted = await this.pool.query<WorkflowDefinitionRow>(
      `
        INSERT INTO workflow_definitions (
          id,
          key,
          version_number,
          status,
          graph,
          content_hash
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT DO NOTHING
        RETURNING *
      `,
      [
        input.id,
        input.key,
        input.versionNumber,
        input.status,
        input.graph,
        input.contentHash,
      ],
    );

    const insertedRow = inserted.rows[0];

    if (insertedRow) {
      return mapPublishedDefinition(insertedRow);
    }

    const existingVersion =
      await this.findByKeyAndVersion(
        input.key,
        input.versionNumber,
      );

    if (existingVersion) {
      if (
        existingVersion.status === "PUBLISHED" &&
        existingVersion.content_hash === input.contentHash
      ) {
        return mapPublishedDefinition(existingVersion);
      }

      throw new DomainError(
        "WORKFLOW_DEFINITION_CONFLICT",
        "A workflow definition with the same key and version already exists with different content.",
        {
          key: input.key,
          versionNumber: input.versionNumber,
          existingStatus: existingVersion.status,
          existingContentHash:
            existingVersion.content_hash,
          requestedContentHash: input.contentHash,
        },
      );
    }

    const existingContent =
      await this.findByKeyAndContentHash(
        input.key,
        input.contentHash,
      );

    if (existingContent) {
      throw new DomainError(
        "WORKFLOW_DEFINITION_CONFLICT",
        "The same workflow content is already published under another version.",
        {
          key: input.key,
          requestedVersion: input.versionNumber,
          existingVersion:
            existingContent.version_number,
          contentHash: input.contentHash,
        },
      );
    }

    const existingId = await this.findById(input.id);

    throw new DomainError(
      "WORKFLOW_DEFINITION_CONFLICT",
      "The workflow definition could not be published because a conflicting record already exists.",
      {
        id: input.id,
        key: input.key,
        versionNumber: input.versionNumber,
        conflictingId: existingId?.id ?? null,
      },
    );
  }

  private async findByKeyAndVersion(
    key: string,
    versionNumber: number,
  ): Promise<WorkflowDefinitionRow | null> {
    const result =
      await this.pool.query<WorkflowDefinitionRow>(
        `
          SELECT *
          FROM workflow_definitions
          WHERE key = $1
            AND version_number = $2
        `,
        [key, versionNumber],
      );

    return result.rows[0] ?? null;
  }

  private async findByKeyAndContentHash(
    key: string,
    contentHash: string,
  ): Promise<WorkflowDefinitionRow | null> {
    const result =
      await this.pool.query<WorkflowDefinitionRow>(
        `
          SELECT *
          FROM workflow_definitions
          WHERE key = $1
            AND content_hash = $2
        `,
        [key, contentHash],
      );

    return result.rows[0] ?? null;
  }

  private async findById(
    id: string,
  ): Promise<WorkflowDefinitionRow | null> {
    const result =
      await this.pool.query<WorkflowDefinitionRow>(
        `
          SELECT *
          FROM workflow_definitions
          WHERE id = $1
        `,
        [id],
      );

    return result.rows[0] ?? null;
  }
}
