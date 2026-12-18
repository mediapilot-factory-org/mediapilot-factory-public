import {
  createApprovedScriptForAudio,
  createFindApprovedScriptForAudioInput,
  type ApprovedScriptForAudio,
  type ApprovedScriptForAudioReader,
  type ApprovedScriptUnitForAudio,
  type FindApprovedScriptForAudioInput,
} from "@mediapilot/application";
import type {
  Pool,
  QueryResultRow,
} from "pg";

interface ApprovedScriptRow extends QueryResultRow {
  id: string;
  workspace_id: string;
  output_hash: string;
  language: string;
  script_text: string;
  estimated_duration_ms: string | number;
  units_json: unknown;
}

function parseUnits(
  value: unknown,
): readonly ApprovedScriptUnitForAudio[] {
  if (!Array.isArray(value)) {
    throw new Error(
      "Stored approved Script audio units are invalid.",
    );
  }

  return value.map((item) => {
    if (
      item === null ||
      typeof item !== "object" ||
      Array.isArray(item)
    ) {
      throw new Error(
        "Stored approved Script audio unit is invalid.",
      );
    }

    const unit = item as Readonly<
      Record<string, unknown>
    >;

    if (
      typeof unit.id !== "string" ||
      typeof unit.position !== "number" ||
      typeof unit.unitType !== "string" ||
      typeof unit.text !== "string"
    ) {
      throw new Error(
        "Stored approved Script audio unit fields are invalid.",
      );
    }

    return {
      id: unit.id,
      position: unit.position,
      unitType:
        unit.unitType as ApprovedScriptUnitForAudio["unitType"],
      text: unit.text,
    };
  });
}

export class PostgresApprovedScriptForAudioReader
  implements ApprovedScriptForAudioReader {
  public constructor(
    private readonly pool: Pick<Pool, "query">,
  ) {}

  public async findApprovedById(
    input: FindApprovedScriptForAudioInput,
  ): Promise<ApprovedScriptForAudio | null> {
    const request =
      createFindApprovedScriptForAudioInput(input);

    const result = await this.pool.query<ApprovedScriptRow>(
      `
        SELECT
          script.id,
          story.workspace_id,
          script.output_hash,
          script.language,
          script.script_text,
          script.estimated_duration_ms,
          COALESCE(
            jsonb_agg(
              jsonb_build_object(
                'id', unit.id::text,
                'position', unit.position,
                'unitType', unit.unit_type,
                'text', unit.text
              )
              ORDER BY unit.position
            ) FILTER (WHERE unit.id IS NOT NULL),
            '[]'::jsonb
          ) AS units_json
        FROM script_versions AS script
        INNER JOIN stories AS story
          ON story.id = script.story_id
        LEFT JOIN script_units AS unit
          ON unit.script_version_id = script.id
        WHERE script.id = $1
          AND story.workspace_id = $2
          AND script.status = 'APPROVED'
        GROUP BY
          script.id,
          story.workspace_id
        LIMIT 1
      `,
      [request.scriptVersionId, request.workspaceId],
    );

    const row = result.rows[0];

    if (row === undefined) {
      return null;
    }

    return createApprovedScriptForAudio({
      id: row.id,
      workspaceId: row.workspace_id,
      outputHash: row.output_hash,
      language: row.language,
      scriptText: row.script_text,
      estimatedDurationMs: Number(
        row.estimated_duration_ms,
      ),
      units: parseUnits(row.units_json),
    });
  }
}
