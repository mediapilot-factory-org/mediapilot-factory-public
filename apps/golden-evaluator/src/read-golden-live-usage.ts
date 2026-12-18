import type {
  createDatabasePool,
} from "@mediapilot/db";

type GoldenDatabasePool =
  ReturnType<typeof createDatabasePool>;

export interface GoldenGeneratedScriptReferenceV1 {
  readonly caseId: string;
  readonly workspaceId: string;
  readonly correlationId: string;
  readonly scriptVersionId: string;
  readonly providerRunId: string;
}

export interface GoldenGeneratedUsageEvidenceV1 {
  readonly caseId: string;
  readonly providerCallCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costAmountMinor: number;
  readonly currency: string;
  readonly scriptVersionId: string;
  readonly scriptVersionStatus: "REVIEW";
}

interface GoldenLiveUsageRow {
  readonly script_version_id: string;
  readonly script_version_status: string;
  readonly successful_provider_run_id: string | null;
  readonly provider_run_id: string;
  readonly provider_run_status: string;
  readonly input_units: string | null;
  readonly output_units: string | null;
  readonly amount_minor: string | null;
  readonly currency: string | null;
  readonly cost_status: string | null;
}

function nonBlank(
  value: string,
  field: string,
): string {
  const normalized = value.trim();

  if (normalized === "") {
    throw new Error(`${field} must not be blank.`);
  }

  return normalized;
}

function pgInteger(
  value: string | null,
  field: string,
): number {
  if (value === null) {
    throw new Error(
      `${field} must contain exact usage data.`,
    );
  }

  const parsed = Number(value);

  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 0
  ) {
    throw new Error(
      `${field} must be a non-negative safe integer.`,
    );
  }

  return parsed;
}

export async function readGoldenLiveUsageEvidence(
  pool: GoldenDatabasePool,
  references:
    readonly GoldenGeneratedScriptReferenceV1[],
): Promise<readonly GoldenGeneratedUsageEvidenceV1[]> {
  const caseIds = new Set<string>();
  const scriptVersionIds = new Set<string>();
  const evidence: GoldenGeneratedUsageEvidenceV1[] = [];

  for (const reference of references) {
    const caseId = nonBlank(
      reference.caseId,
      "caseId",
    );
    const workspaceId = nonBlank(
      reference.workspaceId,
      "workspaceId",
    );
    const correlationId = nonBlank(
      reference.correlationId,
      "correlationId",
    );
    const scriptVersionId = nonBlank(
      reference.scriptVersionId,
      "scriptVersionId",
    );
    const providerRunId = nonBlank(
      reference.providerRunId,
      "providerRunId",
    );

    if (
      caseIds.has(caseId) ||
      scriptVersionIds.has(scriptVersionId)
    ) {
      throw new Error(
        "Golden generation references must be unique.",
      );
    }

    caseIds.add(caseId);
    scriptVersionIds.add(scriptVersionId);

    const result =
      await pool.query<GoldenLiveUsageRow>(
        `
          SELECT
            script_version.id
              AS script_version_id,
            script_version.status
              AS script_version_status,
            script_version.provider_run_id
              AS successful_provider_run_id,
            provider_run.id
              AS provider_run_id,
            provider_run.status
              AS provider_run_status,
            provider_run.input_units::text
              AS input_units,
            provider_run.output_units::text
              AS output_units,
            cost.amount_minor::text
              AS amount_minor,
            cost.currency,
            cost.status
              AS cost_status
          FROM script_versions AS script_version
          INNER JOIN stories AS story
            ON story.id = script_version.story_id
          INNER JOIN provider_runs AS provider_run
            ON provider_run.workspace_id =
              story.workspace_id
            AND provider_run.metadata
              ->> 'correlationId' = $3
          LEFT JOIN cost_ledger_entries AS cost
            ON cost.provider_run_id =
              provider_run.id
            AND cost.workspace_id =
              provider_run.workspace_id
          WHERE script_version.id = $1
            AND story.workspace_id = $2
          ORDER BY
            provider_run.started_at,
            provider_run.id
        `,
        [
          scriptVersionId,
          workspaceId,
          correlationId,
        ],
      );

    const rows = result.rows;

    if (
      rows.length < 1 ||
      rows.length > 3
    ) {
      throw new Error(
        `${caseId} must contain between 1 and 3 provider runs.`,
      );
    }

    const providerRunIds = new Set<string>();
    const currencies = new Set<string>();
    let successfulRunFound = false;
    let inputTokens = 0;
    let outputTokens = 0;
    let costAmountMinor = 0;

    for (const row of rows) {
      if (
        row.script_version_id !==
          scriptVersionId ||
        row.script_version_status !== "REVIEW" ||
        row.successful_provider_run_id !==
          providerRunId
      ) {
        throw new Error(
          `${caseId} contains inconsistent ScriptVersion evidence.`,
        );
      }

      if (providerRunIds.has(row.provider_run_id)) {
        throw new Error(
          `${caseId} contains duplicate ProviderRun evidence.`,
        );
      }

      providerRunIds.add(row.provider_run_id);

      if (
        row.provider_run_status === "STARTED" ||
        ![
          "SUCCEEDED",
          "FAILED",
          "UNKNOWN",
        ].includes(row.provider_run_status)
      ) {
        throw new Error(
          `${caseId} contains a non-terminal ProviderRun.`,
        );
      }

      if (
        row.provider_run_id === providerRunId &&
        row.provider_run_status === "SUCCEEDED"
      ) {
        successfulRunFound = true;
      }

      if (
        row.cost_status !== "CONFIRMED" ||
        row.currency === null ||
        !/^[A-Z]{3}$/u.test(row.currency)
      ) {
        throw new Error(
          `${caseId} does not contain an exact confirmed cost.`,
        );
      }

      currencies.add(row.currency);

      inputTokens += pgInteger(
        row.input_units,
        "input_units",
      );
      outputTokens += pgInteger(
        row.output_units,
        "output_units",
      );
      costAmountMinor += pgInteger(
        row.amount_minor,
        "amount_minor",
      );
    }

    if (!successfulRunFound) {
      throw new Error(
        `${caseId} has no successful linked ProviderRun.`,
      );
    }

    const currency = [...currencies][0];

    if (
      currencies.size !== 1 ||
      currency === undefined
    ) {
      throw new Error(
        `${caseId} must use one currency.`,
      );
    }

    evidence.push(
      Object.freeze({
        caseId,
        providerCallCount: rows.length,
        inputTokens,
        outputTokens,
        costAmountMinor,
        currency,
        scriptVersionId,
        scriptVersionStatus: "REVIEW" as const,
      }),
    );
  }

  return Object.freeze(evidence);
}
