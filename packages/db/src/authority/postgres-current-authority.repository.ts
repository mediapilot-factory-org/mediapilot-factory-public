import type {
  CurrentAuthorityRepository,
  CurrentStrategyVersionReference,
  CurrentTemplateVersionReference,
  SetCurrentAuthorityInput,
  SetCurrentAuthorityResult,
} from "@mediapilot/application";
import {
  requirePublishedStrategyVersionV1,
  requirePublishedTemplateVersionAuthorityV1,
  type StrategyVersionV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import type { PoolClient, QueryResultRow } from "pg";

import {
  assertAuthorityReference,
  assertCanonicalUuid,
  authorityVersionColumns,
  currentVersionConflict,
  inAuthorityTransaction,
  lockChannelProfile,
  mapStrategyVersionRow,
  mapTemplateVersionRow,
  notFound,
  reconciliation,
  translateUnexpected,
  type AuthorityVersionRow,
  type PostgresAuthorityDatabase,
} from "./postgres-authority.shared.js";

interface UpdatedChannelProfileRow extends QueryResultRow {
  readonly version: number;
}

function assertInputDataObject(input: unknown): void {
  if (
    input === null ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.getPrototypeOf(input) !== Object.prototype
  ) {
    return currentVersionConflict(
      "The current-authority request is invalid.",
    );
  }
  const expectedKeys = [
    "workspaceId",
    "channelProfileId",
    "expectedChannelVersion",
    "strategy",
    "template",
  ].sort();
  const ownKeys = Reflect.ownKeys(input);
  if (
    ownKeys.some((key) => typeof key !== "string") ||
    ownKeys.length !== expectedKeys.length
  ) {
    return currentVersionConflict(
      "The current-authority request is invalid.",
    );
  }
  const actualKeys = (ownKeys as string[]).sort();
  if (actualKeys.some((key, index) => key !== expectedKeys[index])) {
    return currentVersionConflict(
      "The current-authority request is invalid.",
    );
  }
  for (const key of actualKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (
      descriptor === undefined ||
      descriptor.enumerable !== true ||
      !("value" in descriptor)
    ) {
      return currentVersionConflict(
        "The current-authority request is invalid.",
      );
    }
  }
}

function validateInput(input: SetCurrentAuthorityInput): void {
  assertInputDataObject(input);
  assertCanonicalUuid(input.workspaceId, "Workspace");
  assertCanonicalUuid(input.channelProfileId, "Channel Profile");
  if (
    !Number.isSafeInteger(input.expectedChannelVersion) ||
    input.expectedChannelVersion < 1
  ) {
    return currentVersionConflict(
      "The expected Channel Profile version is invalid.",
    );
  }

  if (input.strategy !== null) {
    assertAuthorityReference(
      input.strategy,
      "StrategyVersion reference",
      "strategyVersionId",
    );
  }
  if (input.template !== null) {
    assertAuthorityReference(
      input.template,
      "TemplateVersion reference",
      "templateVersionId",
    );
  }
}

async function lockStrategyReference(
  client: PoolClient,
  input: SetCurrentAuthorityInput,
  reference: CurrentStrategyVersionReference,
): Promise<StrategyVersionV1> {
  const result = await client.query<AuthorityVersionRow>(
    `
      SELECT ${authorityVersionColumns}
      FROM strategy_versions
      WHERE workspace_id = $1
        AND channel_profile_id = $2
        AND id = $3
      FOR UPDATE
    `,
    [input.workspaceId, input.channelProfileId, reference.strategyVersionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return notFound(
      "The requested StrategyVersion was not found in the Channel Profile scope.",
      {
        workspaceId: input.workspaceId,
        channelProfileId: input.channelProfileId,
        strategyVersionId: reference.strategyVersionId,
      },
    );
  }
  const version = mapStrategyVersionRow(row);
  if (
    version.versionNumber !== reference.versionNumber ||
    version.contentHash !== reference.contentHash
  ) {
    return notFound(
      "The requested StrategyVersion reference does not identify an exact authority version.",
      {
        workspaceId: input.workspaceId,
        channelProfileId: input.channelProfileId,
        strategyVersionId: reference.strategyVersionId,
      },
    );
  }
  return requirePublishedStrategyVersionV1(version);
}

async function lockTemplateReference(
  client: PoolClient,
  input: SetCurrentAuthorityInput,
  reference: CurrentTemplateVersionReference,
): Promise<TemplateVersionAuthorityV1> {
  const result = await client.query<AuthorityVersionRow>(
    `
      SELECT ${authorityVersionColumns}
      FROM template_versions
      WHERE workspace_id = $1
        AND channel_profile_id = $2
        AND id = $3
      FOR UPDATE
    `,
    [input.workspaceId, input.channelProfileId, reference.templateVersionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return notFound(
      "The requested TemplateVersion authority was not found in the Channel Profile scope.",
      {
        workspaceId: input.workspaceId,
        channelProfileId: input.channelProfileId,
        templateVersionId: reference.templateVersionId,
      },
    );
  }
  const version = mapTemplateVersionRow(row);
  if (
    version.versionNumber !== reference.versionNumber ||
    version.contentHash !== reference.contentHash
  ) {
    return notFound(
      "The requested TemplateVersion reference does not identify an exact authority version.",
      {
        workspaceId: input.workspaceId,
        channelProfileId: input.channelProfileId,
        templateVersionId: reference.templateVersionId,
      },
    );
  }
  return requirePublishedTemplateVersionAuthorityV1(version);
}

export class PostgresCurrentAuthorityRepository
  implements CurrentAuthorityRepository {
  public constructor(
    private readonly database: PostgresAuthorityDatabase,
  ) {}

  public async setCurrent(
    input: SetCurrentAuthorityInput,
  ): Promise<SetCurrentAuthorityResult> {
    validateInput(input);

    try {
      return await inAuthorityTransaction(this.database, async (client) => {
        const profile = await lockChannelProfile(client, input);
        if (profile.version !== input.expectedChannelVersion) {
          return currentVersionConflict(
            "The Channel Profile changed before its current authorities could be updated.",
            {
              workspaceId: input.workspaceId,
              channelProfileId: input.channelProfileId,
              expectedChannelVersion: input.expectedChannelVersion,
              actualChannelVersion: profile.version,
            },
          );
        }

        const strategy = input.strategy === null
          ? null
          : await lockStrategyReference(client, input, input.strategy);
        const template = input.template === null
          ? null
          : await lockTemplateReference(client, input, input.template);

        const strategyVersionId = strategy?.strategyVersionId ?? null;
        const templateVersionId = template?.templateVersionId ?? null;
        if (
          profile.current_strategy_version_id === strategyVersionId &&
          profile.current_template_version_id === templateVersionId
        ) {
          return Object.freeze({
            channelVersion: profile.version,
            strategy,
            template,
          });
        }

        const result = await client.query<UpdatedChannelProfileRow>(
          `
            UPDATE channel_profiles
            SET
              current_strategy_version_id = $3,
              current_template_version_id = $4,
              updated_at = now(),
              version = version + 1
            WHERE workspace_id = $1
              AND id = $2
              AND version = $5
            RETURNING version
          `,
          [
            input.workspaceId,
            input.channelProfileId,
            strategyVersionId,
            templateVersionId,
            input.expectedChannelVersion,
          ],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return currentVersionConflict(
            "The Channel Profile changed before its current authorities could be committed.",
            {
              workspaceId: input.workspaceId,
              channelProfileId: input.channelProfileId,
              expectedChannelVersion: input.expectedChannelVersion,
            },
          );
        }
        if (row.version !== input.expectedChannelVersion + 1) {
          return reconciliation(
            "The Channel Profile returned an unexpected version after current-authority update.",
            {
              workspaceId: input.workspaceId,
              channelProfileId: input.channelProfileId,
              expectedChannelVersion: input.expectedChannelVersion,
              actualChannelVersion: row.version,
            },
          );
        }

        return Object.freeze({
          channelVersion: row.version,
          strategy,
          template,
        });
      });
    } catch (error) {
      return translateUnexpected(
        error,
        "PostgreSQL could not atomically update the current authorities.",
        {
          workspaceId: input.workspaceId,
          channelProfileId: input.channelProfileId,
        },
      );
    }
  }
}
