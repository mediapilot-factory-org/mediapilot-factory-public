import type {
  GetExactStrategyVersionInput,
  StrategyVersionRepository,
} from "@mediapilot/application";
import {
  rehydrateStrategyVersionV1,
  type StrategyVersionV1,
} from "@mediapilot/domain";
import type { PoolClient } from "pg";

import {
  authorityVersionColumns,
  conflict,
  inAuthorityTransaction,
  isUniqueViolation,
  lockChannelProfile,
  mapStrategyVersionRow,
  notFound,
  reconciliation,
  sameCanonicalSnapshot,
  sameStrategyImmutableContent,
  translateUnexpected,
  type AuthorityVersionRow,
  type PostgresAuthorityDatabase,
} from "./postgres-authority.shared.js";

async function lockExactStrategyVersion(
  client: PoolClient,
  input: GetExactStrategyVersionInput,
): Promise<AuthorityVersionRow> {
  const result = await client.query<AuthorityVersionRow>(
    `
      SELECT ${authorityVersionColumns}
      FROM strategy_versions
      WHERE workspace_id = $1
        AND channel_profile_id = $2
        AND id = $3
      FOR UPDATE
    `,
    [input.workspaceId, input.channelProfileId, input.strategyVersionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return notFound(
      "The StrategyVersion was not found in the requested scope.",
      { ...input },
    );
  }
  return row;
}

function identity(version: StrategyVersionV1): GetExactStrategyVersionInput {
  return {
    workspaceId: version.workspaceId,
    channelProfileId: version.channelProfileId,
    strategyVersionId: version.strategyVersionId,
  };
}

export class PostgresStrategyVersionRepository
  implements StrategyVersionRepository {
  public constructor(
    private readonly database: PostgresAuthorityDatabase,
  ) {}

  public async insertDraft(
    candidate: StrategyVersionV1,
  ): Promise<StrategyVersionV1> {
    const draft = rehydrateStrategyVersionV1(candidate);
    if (draft.status !== "DRAFT") {
      return conflict(
        "Only a DRAFT StrategyVersion can be inserted.",
        { strategyVersionId: draft.strategyVersionId, status: draft.status },
      );
    }

    try {
      return await inAuthorityTransaction(this.database, async (client) => {
        await lockChannelProfile(client, draft);
        const result = await client.query<AuthorityVersionRow>(
          `
            INSERT INTO strategy_versions (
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
            draft.strategyVersionId,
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
            "PostgreSQL did not return the inserted StrategyVersion.",
            { strategyVersionId: draft.strategyVersionId },
          );
        }
        const stored = mapStrategyVersionRow(row);
        if (!sameCanonicalSnapshot(stored, draft)) {
          return reconciliation(
            "The inserted StrategyVersion differs from the requested canonical snapshot.",
            { strategyVersionId: draft.strategyVersionId },
          );
        }
        return stored;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return conflict(
          "The StrategyVersion identity or scoped version number already exists.",
          {
            strategyVersionId: draft.strategyVersionId,
            workspaceId: draft.workspaceId,
            channelProfileId: draft.channelProfileId,
            versionNumber: draft.versionNumber,
          },
          error,
        );
      }
      return translateUnexpected(
        error,
        "PostgreSQL could not insert the StrategyVersion draft.",
        { strategyVersionId: draft.strategyVersionId },
      );
    }
  }

  public async getExact(
    input: GetExactStrategyVersionInput,
  ): Promise<StrategyVersionV1 | null> {
    try {
      const result = await this.database.query<AuthorityVersionRow>(
        `
          SELECT ${authorityVersionColumns}
          FROM strategy_versions
          WHERE workspace_id = $1
            AND channel_profile_id = $2
            AND id = $3
        `,
        [input.workspaceId, input.channelProfileId, input.strategyVersionId],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapStrategyVersionRow(row);
    } catch (error) {
      return translateUnexpected(
        error,
        "PostgreSQL could not read the exact StrategyVersion.",
        { ...input },
      );
    }
  }

  public async publish(
    candidate: StrategyVersionV1,
  ): Promise<StrategyVersionV1> {
    const published = rehydrateStrategyVersionV1(candidate);
    if (published.status !== "PUBLISHED") {
      return conflict(
        "StrategyVersion publication requires a PUBLISHED candidate.",
        {
          strategyVersionId: published.strategyVersionId,
          status: published.status,
        },
      );
    }

    try {
      return await inAuthorityTransaction(this.database, async (client) => {
        await lockChannelProfile(client, published);
        const stored = mapStrategyVersionRow(
          await lockExactStrategyVersion(client, identity(published)),
        );
        if (sameCanonicalSnapshot(stored, published)) {
          return stored;
        }
        if (
          stored.status !== "DRAFT" ||
          !sameStrategyImmutableContent(stored, published)
        ) {
          return conflict(
            "The persisted StrategyVersion cannot transition to the requested publication.",
            {
              strategyVersionId: published.strategyVersionId,
              persistedStatus: stored.status,
            },
          );
        }

        const result = await client.query<AuthorityVersionRow>(
          `
            UPDATE strategy_versions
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
            published.strategyVersionId,
            JSON.stringify(published),
            published.publishedAt,
            published.publishedBy,
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return conflict(
            "The StrategyVersion publication lost its expected DRAFT state.",
            { strategyVersionId: published.strategyVersionId },
          );
        }
        const updated = mapStrategyVersionRow(row);
        if (!sameCanonicalSnapshot(updated, published)) {
          return reconciliation(
            "The published StrategyVersion differs from the requested canonical snapshot.",
            { strategyVersionId: published.strategyVersionId },
          );
        }
        return updated;
      });
    } catch (error) {
      return translateUnexpected(
        error,
        "PostgreSQL could not publish the StrategyVersion.",
        { strategyVersionId: published.strategyVersionId },
      );
    }
  }

  public async retire(
    candidate: StrategyVersionV1,
  ): Promise<StrategyVersionV1> {
    const retired = rehydrateStrategyVersionV1(candidate);
    if (retired.status !== "RETIRED") {
      return conflict(
        "StrategyVersion retirement requires a RETIRED candidate.",
        {
          strategyVersionId: retired.strategyVersionId,
          status: retired.status,
        },
      );
    }

    try {
      return await inAuthorityTransaction(this.database, async (client) => {
        const profile = await lockChannelProfile(client, retired);
        const stored = mapStrategyVersionRow(
          await lockExactStrategyVersion(client, identity(retired)),
        );
        if (sameCanonicalSnapshot(stored, retired)) {
          if (profile.current_strategy_version_id === retired.strategyVersionId) {
            return reconciliation(
              "A persisted RETIRED StrategyVersion is still current.",
              { strategyVersionId: retired.strategyVersionId },
            );
          }
          return stored;
        }
        if (profile.current_strategy_version_id === retired.strategyVersionId) {
          return conflict(
            "The current StrategyVersion must be replaced or cleared before retirement.",
            { strategyVersionId: retired.strategyVersionId },
          );
        }
        if (
          stored.status !== "PUBLISHED" ||
          !sameStrategyImmutableContent(stored, retired) ||
          stored.publishedAt !== retired.publishedAt ||
          stored.publishedBy !== retired.publishedBy
        ) {
          return conflict(
            "The persisted StrategyVersion cannot transition to the requested retirement.",
            {
              strategyVersionId: retired.strategyVersionId,
              persistedStatus: stored.status,
            },
          );
        }

        const result = await client.query<AuthorityVersionRow>(
          `
            UPDATE strategy_versions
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
            retired.strategyVersionId,
            JSON.stringify(retired),
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return conflict(
            "The StrategyVersion retirement lost its expected PUBLISHED state.",
            { strategyVersionId: retired.strategyVersionId },
          );
        }
        const updated = mapStrategyVersionRow(row);
        if (!sameCanonicalSnapshot(updated, retired)) {
          return reconciliation(
            "The retired StrategyVersion differs from the requested canonical snapshot.",
            { strategyVersionId: retired.strategyVersionId },
          );
        }
        return updated;
      });
    } catch (error) {
      return translateUnexpected(
        error,
        "PostgreSQL could not retire the StrategyVersion.",
        { strategyVersionId: retired.strategyVersionId },
      );
    }
  }
}
