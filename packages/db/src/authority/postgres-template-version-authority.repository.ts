import type {
  GetExactTemplateVersionAuthorityInput,
  TemplateVersionAuthorityRepository,
} from "@mediapilot/application";
import {
  rehydrateTemplateVersionAuthorityV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import type { PoolClient } from "pg";

import {
  authorityVersionColumns,
  conflict,
  inAuthorityTransaction,
  isUniqueViolation,
  lockChannelProfile,
  mapTemplateVersionRow,
  notFound,
  reconciliation,
  sameCanonicalSnapshot,
  sameTemplateImmutableContent,
  translateUnexpected,
  type AuthorityVersionRow,
  type PostgresAuthorityDatabase,
} from "./postgres-authority.shared.js";

async function lockExactTemplateVersion(
  client: PoolClient,
  input: GetExactTemplateVersionAuthorityInput,
): Promise<AuthorityVersionRow> {
  const result = await client.query<AuthorityVersionRow>(
    `
      SELECT ${authorityVersionColumns}
      FROM template_versions
      WHERE workspace_id = $1
        AND channel_profile_id = $2
        AND id = $3
      FOR UPDATE
    `,
    [input.workspaceId, input.channelProfileId, input.templateVersionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return notFound(
      "The TemplateVersion authority was not found in the requested scope.",
      { ...input },
    );
  }
  return row;
}

function identity(
  version: TemplateVersionAuthorityV1,
): GetExactTemplateVersionAuthorityInput {
  return {
    workspaceId: version.workspaceId,
    channelProfileId: version.channelProfileId,
    templateVersionId: version.templateVersionId,
  };
}

export class PostgresTemplateVersionAuthorityRepository
  implements TemplateVersionAuthorityRepository {
  public constructor(
    private readonly database: PostgresAuthorityDatabase,
  ) {}

  public async insertDraft(
    candidate: TemplateVersionAuthorityV1,
  ): Promise<TemplateVersionAuthorityV1> {
    const draft = rehydrateTemplateVersionAuthorityV1(candidate);
    if (draft.status !== "DRAFT") {
      return conflict(
        "Only a DRAFT TemplateVersion authority can be inserted.",
        { templateVersionId: draft.templateVersionId, status: draft.status },
      );
    }

    try {
      return await inAuthorityTransaction(this.database, async (client) => {
        await lockChannelProfile(client, draft);
        const result = await client.query<AuthorityVersionRow>(
          `
            INSERT INTO template_versions (
              id,
              workspace_id,
              channel_profile_id,
              version_number,
              status,
              schema_version,
              content_hash,
              snapshot,
              created_at,
              created_by,
              published_at,
              published_by
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8::jsonb, $9, $10, $11, $12
            )
            RETURNING ${authorityVersionColumns}
          `,
          [
            draft.templateVersionId,
            draft.workspaceId,
            draft.channelProfileId,
            draft.versionNumber,
            draft.status,
            draft.schemaVersion,
            draft.contentHash,
            JSON.stringify(draft),
            draft.createdAt,
            draft.createdBy,
            draft.publishedAt,
            draft.publishedBy,
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return reconciliation(
            "PostgreSQL did not return the inserted TemplateVersion authority.",
            { templateVersionId: draft.templateVersionId },
          );
        }
        const stored = mapTemplateVersionRow(row);
        if (!sameCanonicalSnapshot(stored, draft)) {
          return reconciliation(
            "The inserted TemplateVersion authority differs from the requested canonical snapshot.",
            { templateVersionId: draft.templateVersionId },
          );
        }
        return stored;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return conflict(
          "The TemplateVersion identity or scoped version number already exists.",
          {
            templateVersionId: draft.templateVersionId,
            workspaceId: draft.workspaceId,
            channelProfileId: draft.channelProfileId,
            versionNumber: draft.versionNumber,
          },
          error,
        );
      }
      return translateUnexpected(
        error,
        "PostgreSQL could not insert the TemplateVersion authority draft.",
        { templateVersionId: draft.templateVersionId },
      );
    }
  }

  public async getExact(
    input: GetExactTemplateVersionAuthorityInput,
  ): Promise<TemplateVersionAuthorityV1 | null> {
    try {
      const result = await this.database.query<AuthorityVersionRow>(
        `
          SELECT ${authorityVersionColumns}
          FROM template_versions
          WHERE workspace_id = $1
            AND channel_profile_id = $2
            AND id = $3
        `,
        [input.workspaceId, input.channelProfileId, input.templateVersionId],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapTemplateVersionRow(row);
    } catch (error) {
      return translateUnexpected(
        error,
        "PostgreSQL could not read the exact TemplateVersion authority.",
        { ...input },
      );
    }
  }

  public async publish(
    candidate: TemplateVersionAuthorityV1,
  ): Promise<TemplateVersionAuthorityV1> {
    const published = rehydrateTemplateVersionAuthorityV1(candidate);
    if (published.status !== "PUBLISHED") {
      return conflict(
        "TemplateVersion authority publication requires a PUBLISHED candidate.",
        {
          templateVersionId: published.templateVersionId,
          status: published.status,
        },
      );
    }

    try {
      return await inAuthorityTransaction(this.database, async (client) => {
        await lockChannelProfile(client, published);
        const stored = mapTemplateVersionRow(
          await lockExactTemplateVersion(client, identity(published)),
        );
        if (sameCanonicalSnapshot(stored, published)) {
          return stored;
        }
        if (
          stored.status !== "DRAFT" ||
          !sameTemplateImmutableContent(stored, published)
        ) {
          return conflict(
            "The persisted TemplateVersion authority cannot transition to the requested publication.",
            {
              templateVersionId: published.templateVersionId,
              persistedStatus: stored.status,
            },
          );
        }

        const result = await client.query<AuthorityVersionRow>(
          `
            UPDATE template_versions
            SET
              status = 'PUBLISHED',
              snapshot = $4::jsonb,
              published_at = $5,
              published_by = $6
            WHERE workspace_id = $1
              AND channel_profile_id = $2
              AND id = $3
              AND status = 'DRAFT'
            RETURNING ${authorityVersionColumns}
          `,
          [
            published.workspaceId,
            published.channelProfileId,
            published.templateVersionId,
            JSON.stringify(published),
            published.publishedAt,
            published.publishedBy,
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return conflict(
            "The TemplateVersion authority publication lost its expected DRAFT state.",
            { templateVersionId: published.templateVersionId },
          );
        }
        const updated = mapTemplateVersionRow(row);
        if (!sameCanonicalSnapshot(updated, published)) {
          return reconciliation(
            "The published TemplateVersion authority differs from the requested canonical snapshot.",
            { templateVersionId: published.templateVersionId },
          );
        }
        return updated;
      });
    } catch (error) {
      return translateUnexpected(
        error,
        "PostgreSQL could not publish the TemplateVersion authority.",
        { templateVersionId: published.templateVersionId },
      );
    }
  }

  public async retire(
    candidate: TemplateVersionAuthorityV1,
  ): Promise<TemplateVersionAuthorityV1> {
    const retired = rehydrateTemplateVersionAuthorityV1(candidate);
    if (retired.status !== "RETIRED") {
      return conflict(
        "TemplateVersion authority retirement requires a RETIRED candidate.",
        {
          templateVersionId: retired.templateVersionId,
          status: retired.status,
        },
      );
    }

    try {
      return await inAuthorityTransaction(this.database, async (client) => {
        const profile = await lockChannelProfile(client, retired);
        const stored = mapTemplateVersionRow(
          await lockExactTemplateVersion(client, identity(retired)),
        );
        if (sameCanonicalSnapshot(stored, retired)) {
          if (profile.current_template_version_id === retired.templateVersionId) {
            return reconciliation(
              "A persisted RETIRED TemplateVersion authority is still current.",
              { templateVersionId: retired.templateVersionId },
            );
          }
          return stored;
        }
        if (profile.current_template_version_id === retired.templateVersionId) {
          return conflict(
            "The current TemplateVersion authority must be replaced or cleared before retirement.",
            { templateVersionId: retired.templateVersionId },
          );
        }
        if (
          stored.status !== "PUBLISHED" ||
          !sameTemplateImmutableContent(stored, retired) ||
          stored.publishedAt !== retired.publishedAt ||
          stored.publishedBy !== retired.publishedBy
        ) {
          return conflict(
            "The persisted TemplateVersion authority cannot transition to the requested retirement.",
            {
              templateVersionId: retired.templateVersionId,
              persistedStatus: stored.status,
            },
          );
        }

        const result = await client.query<AuthorityVersionRow>(
          `
            UPDATE template_versions
            SET
              status = 'RETIRED',
              snapshot = $4::jsonb
            WHERE workspace_id = $1
              AND channel_profile_id = $2
              AND id = $3
              AND status = 'PUBLISHED'
            RETURNING ${authorityVersionColumns}
          `,
          [
            retired.workspaceId,
            retired.channelProfileId,
            retired.templateVersionId,
            JSON.stringify(retired),
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return conflict(
            "The TemplateVersion authority retirement lost its expected PUBLISHED state.",
            { templateVersionId: retired.templateVersionId },
          );
        }
        const updated = mapTemplateVersionRow(row);
        if (!sameCanonicalSnapshot(updated, retired)) {
          return reconciliation(
            "The retired TemplateVersion authority differs from the requested canonical snapshot.",
            { templateVersionId: retired.templateVersionId },
          );
        }
        return updated;
      });
    } catch (error) {
      return translateUnexpected(
        error,
        "PostgreSQL could not retire the TemplateVersion authority.",
        { templateVersionId: retired.templateVersionId },
      );
    }
  }
}
