import {
  scriptUnitTypes,
  type ScriptUnitType,
} from "@mediapilot/domain";

export interface ApprovedScriptUnitForAudio {
  readonly id: string;
  readonly position: number;
  readonly unitType: ScriptUnitType;
  readonly text: string;
}

export interface ApprovedScriptForAudio {
  readonly id: string;
  readonly workspaceId: string;
  readonly outputHash: string;
  readonly language: string;
  readonly scriptText: string;
  readonly estimatedDurationMs: number;
  readonly units: readonly ApprovedScriptUnitForAudio[];
}

export interface FindApprovedScriptForAudioInput {
  readonly workspaceId: string;
  readonly scriptVersionId: string;
}

export interface ApprovedScriptForAudioReader {
  findApprovedById(
    input: FindApprovedScriptForAudioInput,
  ): Promise<ApprovedScriptForAudio | null>;
}

export class ApprovedScriptForAudioError extends Error {
  public readonly code =
    "APPROVED_SCRIPT_FOR_AUDIO_INVALID" as const;

  public constructor(message: string) {
    super(message);
    this.name = "ApprovedScriptForAudioError";
  }
}

function invalid(message: string): never {
  throw new ApprovedScriptForAudioError(message);
}

function nonBlank(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim()
  ) {
    return invalid(`${field} must be canonical non-blank text.`);
  }

  return value;
}

export function createFindApprovedScriptForAudioInput(
  input: FindApprovedScriptForAudioInput,
): FindApprovedScriptForAudioInput {
  return Object.freeze({
    workspaceId: nonBlank(input.workspaceId, "workspaceId"),
    scriptVersionId: nonBlank(
      input.scriptVersionId,
      "scriptVersionId",
    ),
  });
}

export function createApprovedScriptForAudio(
  input: ApprovedScriptForAudio,
): ApprovedScriptForAudio {
  if (!/^[0-9a-f]{64}$/u.test(input.outputHash)) {
    return invalid(
      "Approved Script outputHash must be a lowercase SHA-256.",
    );
  }
  if (
    !Number.isSafeInteger(input.estimatedDurationMs) ||
    input.estimatedDurationMs < 1
  ) {
    return invalid(
      "Approved Script estimatedDurationMs must be a positive safe integer.",
    );
  }

  if (
    !Array.isArray(input.units) ||
    input.units.length < 1
  ) {
    return invalid(
      "Approved Script must contain audio units.",
    );
  }

  const units = input.units.map((unit) => {
    if (
      !Number.isSafeInteger(unit.position) ||
      unit.position < 1 ||
      !scriptUnitTypes.includes(unit.unitType)
    ) {
      return invalid("Approved Script unit is invalid.");
    }

    return Object.freeze({
      id: nonBlank(unit.id, "unit.id"),
      position: unit.position,
      unitType: unit.unitType,
      text: nonBlank(unit.text, "unit.text"),
    });
  });

  units.sort((left, right) => left.position - right.position);

  if (
    units.some(
      (unit, index) => unit.position !== index + 1,
    )
  ) {
    return invalid(
      "Approved Script unit positions must be contiguous.",
    );
  }

  const scriptText = nonBlank(
    input.scriptText,
    "scriptText",
  );

  if (
    units.map((unit) => unit.text).join("\n\n") !==
    scriptText
  ) {
    return invalid(
      "Approved Script text must match its ordered units.",
    );
  }

  return Object.freeze({
    id: nonBlank(input.id, "id"),
    workspaceId: nonBlank(
      input.workspaceId,
      "workspaceId",
    ),
    outputHash: input.outputHash,
    language: nonBlank(input.language, "language"),
    scriptText,
    estimatedDurationMs: input.estimatedDurationMs,
    units: Object.freeze(units),
  });
}
