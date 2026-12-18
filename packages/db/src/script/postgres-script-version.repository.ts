import {
  assertPreparedScriptPromptContextV1,
  canonicalizeJsonValue,
  createScriptOutputSchemaV1,
  createScriptOutputValidationContextV1,
  deriveScriptVersionContent,
  LLMProviderError,
  parseLLMStructuredOutput,
  scriptOutputSchemaV1Id,
  type FindGeneratedScriptVersionInput,
  type FindScriptVersionForReviewInput,
  type PersistScriptVersionInput,
  type ScriptVersionGenerationReader,
  type ScriptVersionReviewReader,
  type ScriptVersionRepository,
} from "@mediapilot/application";
import {
  DomainError,
  createScriptVersion,
  type PromptJsonObject,
  type ScriptFactMapV1,
  type ScriptOutputV1,
  type ScriptUnit,
  type ScriptUnitType,
  type ScriptVersion,
  type ScriptVersionStatus,
} from "@mediapilot/domain";
import type {
  Pool,
  PoolClient,
  QueryResultRow,
} from "pg";

interface StoryGuardRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  status: string;
  version: number;
  facts_version: number;
  channel_profile_id: string;
  channel_profile_language: string;
  channel_profile_version: number;
}

interface PromptGuardRow extends QueryResultRow {
  workspace_id: string;
  definition_key: string;
  definition_status: string;
  version_number: number;
  version_status: string;
  content: string;
  output_schema: PromptJsonObject;
  model_policy: PromptJsonObject;
}

interface ProviderRunGuardRow
  extends QueryResultRow {
  workspace_id: string;
  provider_type: string;
  operation: string;
  status: string;
  input_hash: string | null;
  prompt_version: string | null;
}

interface ExistingIdentityRow extends QueryResultRow {
  id: string;
  output_hash: string;
  provider_run_id: string | null;
}

interface ScriptVersionRow extends QueryResultRow {
  id: string;
  story_id: string;
  version_number: number;
  format_key: string;
  prompt_version_id: string;
  provider_run_id: string | null;
  language: string;
  story_version: number;
  facts_version: number;
  output_schema_id: string;
  input_hash: string;
  output_hash: string;
  structured_output_text: string;
  title_candidate: string;
  script_text: string;
  word_count: number;
  estimated_duration_ms: number;
  status: ScriptVersionStatus;
  approved_by: string | null;
  approved_at: Date | null;
  created_at: Date;
}

interface ScriptUnitRow extends QueryResultRow {
  id: string;
  script_version_id: string;
  position: number;
  unit_type: ScriptUnitType;
  text: string;
  visual_intent: string;
  fact_ids_text: string;
  estimated_duration_ms: number;
}

function fail(
  code:
    | "SCRIPT_VERSION_CONFLICT"
    | "SCRIPT_VERSION_WORKSPACE_MISMATCH"
    | "SCRIPT_VERSION_PROMPT_NOT_PUBLISHED"
    | "SCRIPT_VERSION_INVALID",
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(code, message, details);
}

function parseFactIds(raw: string): readonly string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return fail("SCRIPT_VERSION_INVALID", "Stored ScriptUnit fact IDs are invalid.");
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return fail("SCRIPT_VERSION_INVALID", "Stored ScriptUnit fact IDs are invalid.");
  }
  return Object.freeze([...value].sort());
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length &&
    left.every((value, index) => value === right[index]);
}

function sameFactMap(
  left: ScriptFactMapV1,
  right: ScriptFactMapV1,
): boolean {
  return left.version === right.version &&
    left.units.length === right.units.length &&
    left.units.every((unit, index) => {
      const expected = right.units[index];
      return expected !== undefined &&
        unit.position === expected.position &&
        sameStrings(unit.factIds, expected.factIds);
    });
}

function sameUnits(
  left: PersistScriptVersionInput["units"],
  right: PersistScriptVersionInput["units"],
): boolean {
  return left.length === right.length &&
    left.every((unit, index) => {
      const expected = right[index];
      return expected !== undefined &&
        unit.id === expected.id &&
        unit.position === expected.position &&
        unit.unitType === expected.unitType &&
        unit.text === expected.text &&
        unit.visualIntent === expected.visualIntent &&
        sameStrings(unit.factIds, expected.factIds) &&
        unit.estimatedDurationMs === expected.estimatedDurationMs;
    });
}

async function loadVersion(
  client: PoolClient,
  id: string,
  prompt: PromptGuardRow,
  allowedFactIds: readonly string[],
  forbiddenPatterns: readonly string[],
): Promise<ScriptVersion> {
  const versionResult = await client.query<ScriptVersionRow>(
    `
      SELECT
        id, story_id, version_number, format_key, prompt_version_id,
        provider_run_id, language, story_version, facts_version,
        output_schema_id, input_hash, output_hash,
        structured_output::text AS structured_output_text,
        title_candidate, script_text, word_count,
        estimated_duration_ms, status, approved_by, approved_at, created_at
      FROM script_versions
      WHERE id = $1
    `,
    [id],
  );
  const row = versionResult.rows[0];
  if (!row) {
    throw new Error("Persisted ScriptVersion could not be read");
  }

  const output = parseLLMStructuredOutput(
    createScriptOutputSchemaV1({
      outputSchema: prompt.output_schema,
      modelPolicy: prompt.model_policy,
      allowedFactIds,
      forbiddenPatterns,
    }),
    row.structured_output_text,
  );
  const unitResult = await client.query<ScriptUnitRow>(
    `
      SELECT
        id, script_version_id, position, unit_type, text,
        visual_intent, fact_ids::text AS fact_ids_text,
        estimated_duration_ms
      FROM script_units
      WHERE script_version_id = $1
      ORDER BY position
    `,
    [id],
  );
  const units: readonly ScriptUnit[] = unitResult.rows.map((unit) => ({
    id: unit.id,
    scriptVersionId: unit.script_version_id,
    position: unit.position,
    unitType: unit.unit_type,
    text: unit.text,
    visualIntent: unit.visual_intent,
    factIds: parseFactIds(unit.fact_ids_text),
    estimatedDurationMs: unit.estimated_duration_ms,
  }));

  return createScriptVersion({
    id: row.id,
    storyId: row.story_id,
    versionNumber: row.version_number,
    formatKey: row.format_key,
    promptVersionId: row.prompt_version_id,
    providerRunId: row.provider_run_id,
    language: row.language,
    storyVersion: row.story_version,
    factsVersion: row.facts_version,
    outputSchemaId: row.output_schema_id,
    inputHash: row.input_hash,
    outputHash: row.output_hash,
    structuredOutput: output,
    titleCandidate: row.title_candidate,
    scriptText: row.script_text,
    wordCount: row.word_count,
    estimatedDurationMs: row.estimated_duration_ms,
    factMap: {
      version: 1,
      units: units.map((unit) => ({ position: unit.position, factIds: unit.factIds })),
    },
    status: row.status,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    units,
  });
}

export class PostgresScriptVersionRepository
  implements
    ScriptVersionRepository,
    ScriptVersionReviewReader,
    ScriptVersionGenerationReader {
  public constructor(private readonly pool: Pool) {}

  public async findForReview(
    input: FindScriptVersionForReviewInput,
  ): Promise<ScriptVersion | null> {
    return this.findExact(input);
  }

  public async findGenerated(
    input: FindGeneratedScriptVersionInput,
  ): Promise<ScriptVersion | null> {
    return this.findExact(input);
  }

  private async findExact(
    input: FindScriptVersionForReviewInput,
  ): Promise<ScriptVersion | null> {
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const promptResult = await client.query<PromptGuardRow>(
        `
          SELECT
            definition.workspace_id,
            definition.key AS definition_key,
            definition.status AS definition_status,
            version.version_number,
            version.status AS version_status,
            version.content,
            version.output_schema,
            version.model_policy
          FROM prompt_versions AS version
          INNER JOIN prompt_definitions AS definition
            ON definition.id = version.prompt_definition_id
          WHERE version.id = $1
            AND definition.workspace_id = $2
            AND definition.key = 'script.youtube-long.fr'
            AND definition.status IN ('ACTIVE', 'RETIRED')
            AND version.status IN ('PUBLISHED', 'RETIRED')
        `,
        [input.promptVersionId, input.workspaceId],
      );
      const prompt = promptResult.rows[0];

      if (!prompt) {
        await client.query("COMMIT");
        return null;
      }

      const candidateResult = await client.query<{ id: string }>(
        `
          SELECT script.id
          FROM script_versions AS script
          INNER JOIN stories AS story
            ON story.id = script.story_id
          WHERE script.story_id = $1
            AND story.workspace_id = $2
            AND script.format_key = $3
            AND script.prompt_version_id = $4
            AND script.story_version = $5
            AND script.facts_version = $6
            AND script.provider_run_id = $7
          ORDER BY script.version_number, script.id
          FOR SHARE OF script, story
        `,
        [
          input.storyId,
          input.workspaceId,
          input.formatKey,
          input.promptVersionId,
          input.storyVersion,
          input.factsVersion,
          input.providerRunId,
        ],
      );

      if (candidateResult.rows.length === 0) {
        await client.query("COMMIT");
        return null;
      }

      if (candidateResult.rows.length !== 1) {
        return fail(
          "SCRIPT_VERSION_CONFLICT",
          "The exact Script review authority is ambiguous.",
          { storyId: input.storyId },
        );
      }

      const factResult = await client.query<{ id: string }>(
        `
          SELECT id
          FROM story_facts
          WHERE story_id = $1
            AND status = 'VERIFIED'
          ORDER BY id
        `,
        [input.storyId],
      );
      const candidate = candidateResult.rows[0];

      if (!candidate) {
        throw new Error("Script review candidate disappeared");
      }

      const version = await loadVersion(
        client,
        candidate.id,
        prompt,
        factResult.rows.map((row) => row.id),
        [],
      );
      await client.query("COMMIT");
      return version;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async persist(
    input: PersistScriptVersionInput,
  ): Promise<ScriptVersion> {
    if (input.status !== "REVIEW") {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "A new ScriptVersion must enter persistence in REVIEW.",
        { storyId: input.storyId },
      );
    }

    if (
      input.providerRunId !== null &&
      (
        input.providerRunId.trim() === "" ||
        input.providerRunId !==
          input.providerRunId.trim()
      )
    ) {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "providerRunId must be null or a canonical non-blank identifier.",
        { storyId: input.storyId },
      );
    }
    if (
      typeof input.formatKey !== "string" ||
      input.formatKey.trim() === "" ||
      input.formatKey !== input.formatKey.trim()
    ) {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "formatKey must be non-blank and canonical.",
        { storyId: input.storyId },
      );
    }

    let promptContext: ReturnType<
      typeof assertPreparedScriptPromptContextV1
    >;
    try {
      promptContext = assertPreparedScriptPromptContextV1(
        input.promptContext,
      );
    } catch {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "The prepared Script prompt context is invalid.",
        { storyId: input.storyId },
      );
    }

    if (
      promptContext.snapshot.workspaceId !== input.workspaceId ||
      promptContext.snapshot.story.id !== input.storyId ||
      promptContext.promptVersionId !== input.promptVersionId ||
      promptContext.language !== input.language ||
      promptContext.storyVersion !== input.storyVersion ||
      promptContext.factsVersion !== input.factsVersion ||
      promptContext.inputHash !== input.inputHash ||
      promptContext.outputSchema["$id"] !== input.outputSchemaId
    ) {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "The persistence input diverges from its canonical Script prompt context.",
        { storyId: input.storyId },
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await this.persistInTransaction(
        client,
        input,
        promptContext,
      );
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async persistInTransaction(
    client: PoolClient,
    input: PersistScriptVersionInput,
    promptContext: ReturnType<
      typeof assertPreparedScriptPromptContextV1
    >,
  ): Promise<ScriptVersion> {
    const storyResult = await client.query<StoryGuardRow>(
      `
        SELECT
          story.id,
          story.workspace_id,
          story.status,
          story.version,
          story.facts_version,
          profile.id AS channel_profile_id,
          profile.language AS channel_profile_language,
          profile.version AS channel_profile_version
        FROM stories AS story
        INNER JOIN channel_profiles AS profile
          ON profile.id = story.channel_profile_id
        WHERE story.id = $1
        FOR UPDATE OF story, profile
      `,
      [input.storyId],
    );
    const story = storyResult.rows[0];

    if (!story || story.workspace_id !== input.workspaceId) {
      return fail(
        "SCRIPT_VERSION_WORKSPACE_MISMATCH",
        "The Story does not belong to the requested Workspace.",
        { storyId: input.storyId, workspaceId: input.workspaceId },
      );
    }
    if (
      story.status !== "APPROVED" ||
      story.version !== input.storyVersion ||
      story.facts_version !== input.factsVersion ||
      story.channel_profile_id !==
        promptContext.snapshot.channelProfile.id ||
      story.channel_profile_language !== input.language ||
      story.channel_profile_language !==
        promptContext.snapshot.channelProfile.language ||
      story.channel_profile_version !==
        promptContext.snapshot.channelProfile.version
    ) {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "The approved Story snapshot no longer matches the Script input.",
        { storyId: input.storyId },
      );
    }

    if (input.providerRunId !== null) {
      const providerRunResult =
        await client.query<ProviderRunGuardRow>(
          `
            SELECT
              workspace_id,
              provider_type,
              operation,
              status,
              metadata ->> 'inputHash'
                AS input_hash,
              metadata ->> 'promptVersion'
                AS prompt_version
            FROM provider_runs
            WHERE id = $1
          `,
          [input.providerRunId],
        );

      const providerRun =
        providerRunResult.rows[0];

      if (
        !providerRun ||
        providerRun.workspace_id !==
          input.workspaceId ||
        (providerRun.provider_type !== "LLM" && providerRun.provider_type !== "EDITORIAL_IMPORT") ||
        providerRun.operation !==
          "script.generate-version" ||
        providerRun.status !== "SUCCEEDED" ||
        providerRun.input_hash !== input.inputHash ||
        providerRun.prompt_version !==
          input.promptVersionId
      ) {
        return fail(
          "SCRIPT_VERSION_INVALID",
          "A successful generation or editorial import receipt from the same Workspace is required.",
          {
            storyId: input.storyId,
            providerRunId:
              input.providerRunId,
          },
        );
      }
    }

    const revisionRows = await client.query<{revision_key:string}>(`
      SELECT dossier.target_key AS revision_key FROM provider_runs provider
      JOIN editorial_generation_claims claim ON claim.id::text=provider.metadata->>'claimId'
        AND claim.workspace_id=provider.workspace_id AND claim.route='IMPORT'
        AND claim.content_hash=provider.metadata->>'contentHash'
      JOIN editorial_dossiers dossier ON dossier.target_key=claim.target_key
        AND dossier.workspace_id=claim.workspace_id AND dossier.story_id=claim.story_id
        AND dossier.content_hash=claim.content_hash AND dossier.parent_target_key IS NOT NULL
      WHERE provider.id=$1 AND provider.provider_type='EDITORIAL_IMPORT' AND claim.story_id=$2`,
      [input.providerRunId,input.storyId]);
    if ((revisionRows.rowCount??0)>1 || (revisionRows.rows[0]?.revision_key??null)!==(input.editorialRevisionKey??null)) {
      return fail("SCRIPT_VERSION_CONFLICT","Script revision identity must match its durable editorial import claim.");
    }

    const promptResult = await client.query<PromptGuardRow>(
      `
        SELECT
          definition.workspace_id,
          definition.key AS definition_key,
          definition.status AS definition_status,
          version.version_number,
          version.status AS version_status,
          version.content,
          version.output_schema,
          version.model_policy
        FROM prompt_versions AS version
        INNER JOIN prompt_definitions AS definition
          ON definition.id = version.prompt_definition_id
        WHERE version.id = $1
      `,
      [input.promptVersionId],
    );
    const prompt = promptResult.rows[0];
    if (
      !prompt ||
      prompt.workspace_id !== input.workspaceId ||
      prompt.definition_key !== "script.youtube-long.fr" ||
      prompt.definition_status !== "ACTIVE" ||
      prompt.version_status !== "PUBLISHED" ||
      prompt.content !==
        promptContext.systemInstruction ||
      input.outputSchemaId !== scriptOutputSchemaV1Id ||
      prompt.output_schema["$id"] !== scriptOutputSchemaV1Id ||
      canonicalizeJsonValue(prompt.output_schema) !==
        canonicalizeJsonValue(promptContext.outputSchema) ||
      canonicalizeJsonValue(prompt.model_policy) !==
        canonicalizeJsonValue(promptContext.modelPolicy)
    ) {
      return fail(
        "SCRIPT_VERSION_PROMPT_NOT_PUBLISHED",
        "A compatible published Script PromptVersion is required.",
        { promptVersionId: input.promptVersionId },
      );
    }

    const factsResult = await client.query<{ id: string }>(
      `SELECT id FROM story_facts WHERE story_id = $1 AND status = 'VERIFIED' ORDER BY id`,
      [input.storyId],
    );
    const allowedFactIds = factsResult.rows.map((row) => row.id);
    const expectedFactIds = [...input.verifiedFactIds].sort();
    const contextFactIds = promptContext.facts
      .map((fact) => fact.id)
      .sort();
    if (
      expectedFactIds.length !== allowedFactIds.length ||
      expectedFactIds.some(
        (factId, index) => factId !== allowedFactIds[index],
      ) ||
      !sameStrings(expectedFactIds, contextFactIds)
    ) {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "The Script input does not match the current verified Story facts.",
        { storyId: input.storyId },
      );
    }

    const forbiddenPatterns =
      promptContext.payload.editorialRules
        ?.forbiddenPatterns ?? [];

    const validationContext =
      createScriptOutputValidationContextV1(
        forbiddenPatterns,
        [
          prompt.content,
          promptContext.developerInstruction,
        ],
      );

    let validatedOutput: ScriptOutputV1;
    try {
      validatedOutput = parseLLMStructuredOutput(
        createScriptOutputSchemaV1({
          outputSchema: prompt.output_schema,
          modelPolicy: prompt.model_policy,
          allowedFactIds,
          forbiddenPatterns:
            validationContext.forbiddenPatterns,
        }),
        input.structuredOutput,
      );
    } catch (error) {
      if (error instanceof LLMProviderError) {
        return fail(
          "SCRIPT_VERSION_INVALID",
          "The Script output is invalid for the published PromptVersion.",
          { storyId: input.storyId },
        );
      }
      throw error;
    }

    const derived = deriveScriptVersionContent({
      workspaceId: input.workspaceId,
      storyId: input.storyId,
      promptVersionId: input.promptVersionId,
      formatKey: input.formatKey,
      inputHash: input.inputHash,
      output: validatedOutput,
      ...(input.editorialRevisionKey === undefined ? {} : {editorialRevisionKey: input.editorialRevisionKey}),
    });
    const referencedFactIds = new Set(
      derived.units.flatMap((unit) => unit.factIds),
    );

    if (
      referencedFactIds.size === 0 ||
      [...referencedFactIds].some(
        (factId) => !allowedFactIds.includes(factId),
      ) ||
      input.id !== derived.id ||
      input.outputHash !== derived.outputHash ||
      input.titleCandidate !== derived.titleCandidate ||
      input.scriptText !== derived.scriptText ||
      input.wordCount !== derived.wordCount ||
      input.estimatedDurationMs !== derived.estimatedDurationMs ||
      !sameFactMap(input.factMap, derived.factMap) ||
      !sameUnits(input.units, derived.units)
    ) {
      return fail(
        "SCRIPT_VERSION_INVALID",
        "The Script aggregate does not match its canonical structured output.",
        { storyId: input.storyId },
      );
    }

    const existingResult = await client.query<ExistingIdentityRow>(
      `
        SELECT
          id,
          output_hash,
          provider_run_id
        FROM script_versions
        WHERE story_id = $1
          AND prompt_version_id = $2
          AND input_hash = $3
          AND format_key = $4
          AND editorial_revision_key IS NOT DISTINCT FROM $5::text
      `,
      [input.storyId, input.promptVersionId, input.inputHash, input.formatKey, input.editorialRevisionKey??null],
    );
    const existing = existingResult.rows[0];
    if (existing) {
      if (existing.output_hash !== derived.outputHash) {
        return fail(
          "SCRIPT_VERSION_CONFLICT",
          "The Script idempotency key already exists with another output.",
          { storyId: input.storyId, existingScriptVersionId: existing.id },
        );
      }

      if (
        existing.provider_run_id !==
        input.providerRunId
      ) {
        return fail(
          "SCRIPT_VERSION_CONFLICT",
          "The Script idempotency key already exists with another ProviderRun.",
          {
            storyId: input.storyId,
            existingScriptVersionId:
              existing.id,
            existingProviderRunId:
              existing.provider_run_id,
            requestedProviderRunId:
              input.providerRunId,
          },
        );
      }

      return loadVersion(
        client,
        existing.id,
        prompt,
        allowedFactIds,
        forbiddenPatterns,
      );
    }

    const numberResult = await client.query<{ next_version: number }>(
      `SELECT COALESCE(max(version_number), 0) + 1 AS next_version FROM script_versions WHERE story_id = $1`,
      [input.storyId],
    );
    const versionNumber = numberResult.rows[0]?.next_version;
    if (versionNumber === undefined) {
      throw new Error("Unable to allocate ScriptVersion number");
    }

    const inserted = await client.query<{ created_at: Date }>(
      `
        INSERT INTO script_versions (
          id, story_id, version_number, format_key, prompt_version_id,
          provider_run_id, language, story_version, facts_version,
          output_schema_id, input_hash, output_hash, structured_output,
          title_candidate, script_text, word_count, estimated_duration_ms,
          fact_map, status, approved_by, approved_at, editorial_revision_key
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
          $12, $13::jsonb, $14, $15, $16, $17, $18::jsonb, $19, NULL, NULL, $20
        )
        RETURNING created_at
      `,
      [
        derived.id, input.storyId, versionNumber, input.formatKey,
        input.promptVersionId, input.providerRunId, input.language,
        input.storyVersion, input.factsVersion, input.outputSchemaId,
        input.inputHash, derived.outputHash,
        JSON.stringify(derived.structuredOutput),
        derived.titleCandidate, derived.scriptText, derived.wordCount,
        derived.estimatedDurationMs, JSON.stringify(derived.factMap),
        input.status, input.editorialRevisionKey??null,
      ],
    );
    const createdAt = inserted.rows[0]?.created_at;
    if (!createdAt) {
      throw new Error("ScriptVersion insertion did not return created_at");
    }

    for (const unit of derived.units) {
      await client.query(
        `
          INSERT INTO script_units (
            id, script_version_id, position, unit_type, text,
            visual_intent, fact_ids, estimated_duration_ms
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
        `,
        [
          unit.id, derived.id, unit.position, unit.unitType, unit.text,
          unit.visualIntent, JSON.stringify(unit.factIds), unit.estimatedDurationMs,
        ],
      );
    }

    return createScriptVersion({
      id: derived.id,
      storyId: input.storyId,
      versionNumber,
      formatKey: input.formatKey,
      promptVersionId: input.promptVersionId,
      providerRunId: input.providerRunId,
      language: input.language,
      storyVersion: input.storyVersion,
      factsVersion: input.factsVersion,
      outputSchemaId: input.outputSchemaId,
      inputHash: input.inputHash,
      outputHash: derived.outputHash,
      structuredOutput: derived.structuredOutput,
      titleCandidate: derived.titleCandidate,
      scriptText: derived.scriptText,
      wordCount: derived.wordCount,
      estimatedDurationMs: derived.estimatedDurationMs,
      factMap: derived.factMap,
      status: input.status,
      approvedBy: null,
      approvedAt: null,
      createdAt,
      units: derived.units.map((unit) => ({
        ...unit,
        scriptVersionId: derived.id,
      })),
    });
  }
}
