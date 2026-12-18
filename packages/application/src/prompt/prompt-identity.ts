import { createHash } from "node:crypto";

import { DomainError } from "@mediapilot/domain";

const PROMPT_ID_NAMESPACE =
  "mediapilot-factory/prompt-identity/v1";

function nonBlank(value: string, field: string): string {
  const normalized = value.trim();

  if (normalized === "") {
    throw new DomainError(
      "PROMPT_INVALID_DEFINITION",
      `${field} must not be blank.`,
    );
  }

  return normalized;
}

function deterministicUuid(parts: readonly string[]): string {
  const hash = createHash("sha256")
    .update(PROMPT_ID_NAMESPACE, "utf8")
    .update("\u0000", "utf8")
    .update(parts.join("\u0000"), "utf8")
    .digest();
  const bytes = Uint8Array.from(hash.subarray(0, 16));

  bytes[6] = (bytes[6] ?? 0) & 0x0f | 0x80;
  bytes[8] = (bytes[8] ?? 0) & 0x3f | 0x80;

  const hex = Buffer.from(bytes).toString("hex");

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export function createPromptDefinitionId(
  workspaceId: string,
  key: string,
): string {
  return deterministicUuid([
    "definition",
    nonBlank(workspaceId, "workspaceId"),
    nonBlank(key, "key"),
  ]);
}

export function createPromptVersionId(
  workspaceId: string,
  key: string,
  versionNumber: number,
): string {
  if (
    !Number.isInteger(versionNumber) ||
    versionNumber < 1
  ) {
    throw new DomainError(
      "PROMPT_INVALID_VERSION",
      "versionNumber must be a positive integer.",
      { versionNumber },
    );
  }

  return deterministicUuid([
    "version",
    nonBlank(workspaceId, "workspaceId"),
    nonBlank(key, "key"),
    String(versionNumber),
  ]);
}
