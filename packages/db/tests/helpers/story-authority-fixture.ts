import {
  createStrategyVersionDraftV1,
  createTemplateVersionAuthorityDraftV1,
  createTemplateVersionV1,
  publishStrategyVersionV1,
  publishTemplateVersionAuthorityV1,
  type StrategyVersionV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import type { Pool } from "pg";

import {
  PostgresCurrentAuthorityRepository,
  PostgresStrategyVersionRepository,
  PostgresTemplateVersionAuthorityRepository,
} from "../../src/index.js";

interface SeedCurrentAuthorityPairInput {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly actorId: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
  readonly versionNumber: number;
  readonly editorialLanguage?: string;
  readonly templateTypographyId?: string;
  readonly templateDuration?: TemplateVersionAuthorityV1["content"]["duration"];
}

export interface SeededAuthorityPair {
  readonly strategy: StrategyVersionV1;
  readonly template: TemplateVersionAuthorityV1;
  readonly channelVersion: number;
}

export async function clearAuthorityFixtures(
  pool: Pool,
): Promise<void> {
  await pool.query(`
    UPDATE channel_profiles
    SET
      current_strategy_version_id = NULL,
      current_template_version_id = NULL
    WHERE current_strategy_version_id IS NOT NULL
      OR current_template_version_id IS NOT NULL;

    ALTER TABLE strategy_versions
      DISABLE TRIGGER strategy_versions_lifecycle_guard;
    ALTER TABLE template_versions
      DISABLE TRIGGER template_versions_lifecycle_guard;
    DELETE FROM strategy_versions;
    DELETE FROM template_versions;
    ALTER TABLE strategy_versions
      ENABLE TRIGGER strategy_versions_lifecycle_guard;
    ALTER TABLE template_versions
      ENABLE TRIGGER template_versions_lifecycle_guard;
  `);
}

export async function seedCurrentAuthorityPair(
  pool: Pool,
  input: SeedCurrentAuthorityPairInput,
): Promise<SeededAuthorityPair> {
  const createdAt = "2026-08-21T08:00:00.000Z";
  const publishedAt = "2026-08-21T09:00:00.000Z";
  const strategyDraft = createStrategyVersionDraftV1({
    strategyVersionId: input.strategyVersionId,
    workspaceId: input.workspaceId,
    channelProfileId: input.channelProfileId,
    versionNumber: input.versionNumber,
    content: {
      editorialLanguage:
        input.editorialLanguage ?? "fr-FR",
      targetAudience: "Audience de validation D1.",
      editorialPromise: "Produire un récit sourcé et original.",
      contentPillars: ["Faits vérifiés", "Contexte"],
      editorialStyle: "Clair, factuel et précis.",
      editorialConstraints: ["Séparer faits et hypothèses."],
    },
    createdAt,
    createdBy: input.actorId,
  });
  const templateDraft = createTemplateVersionAuthorityDraftV1({
    content: createTemplateVersionV1({
      templateVersionId: input.templateVersionId,
      workspaceId: input.workspaceId,
      channelProfileId: input.channelProfileId,
      versionNumber: input.versionNumber,
      templateVersion: `1.0.${input.versionNumber}`,
      status: "DRAFT",
      canvas: {
        width: 1920,
        height: 1080,
        aspectRatio: "16:9",
      },
      duration: input.templateDuration ?? {
        formatClass: "STANDARD",
        minimumDesiredMs: 510_000,
        targetMs: 555_000,
        maximumDesiredMs: 600_000,
        audioMasterAuthoritative: true,
      },
      maximumConcurrentAssets: 4,
      zones: [
        {
          name: "INTRO",
          layoutId: "layout-intro",
          typographyId: input.templateTypographyId ?? "type-intro",
          minimumDurationMs: 5_000,
          maximumDurationMs: 30_000,
        },
        {
          name: "BODY",
          layoutId: "layout-body",
          typographyId: input.templateTypographyId ?? "type-body",
          minimumDurationMs: 450_000,
          maximumDurationMs: input.templateDuration?.formatClass === "DOCUMENTARY_LAUNCH"
            ? 660_000
            : 570_000,
        },
        {
          name: "OUTRO",
          layoutId: "layout-outro",
          typographyId: input.templateTypographyId ?? "type-outro",
          minimumDurationMs: 5_000,
          maximumDurationMs: 30_000,
        },
      ],
      createdAt,
      publishedAt: null,
      publishedBy: null,
    }),
    createdBy: input.actorId,
  });
  const strategies = new PostgresStrategyVersionRepository(pool);
  const templates =
    new PostgresTemplateVersionAuthorityRepository(pool);
  await strategies.insertDraft(strategyDraft);
  await templates.insertDraft(templateDraft);
  const strategy = await strategies.publish(
    publishStrategyVersionV1(strategyDraft, {
      publishedAt,
      publishedBy: input.actorId,
    }),
  );
  const template = await templates.publish(
    publishTemplateVersionAuthorityV1(templateDraft, {
      publishedAt,
      publishedBy: input.actorId,
    }),
  );
  const channel = await pool.query<{ version: number }>(
    `
      SELECT version
      FROM channel_profiles
      WHERE workspace_id = $1 AND id = $2
    `,
    [input.workspaceId, input.channelProfileId],
  );
  const selected = await new PostgresCurrentAuthorityRepository(
    pool,
  ).setCurrent({
    workspaceId: input.workspaceId,
    channelProfileId: input.channelProfileId,
    expectedChannelVersion: channel.rows[0]!.version,
    strategy: {
      strategyVersionId: strategy.strategyVersionId,
      versionNumber: strategy.versionNumber,
      contentHash: strategy.contentHash,
    },
    template: {
      templateVersionId: template.templateVersionId,
      versionNumber: template.versionNumber,
      contentHash: template.contentHash,
    },
  });
  return {
    strategy,
    template,
    channelVersion: selected.channelVersion,
  };
}
