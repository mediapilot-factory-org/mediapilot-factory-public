import { createHash } from "node:crypto";

import {
  DomainError,
  type WorkflowDefinitionGraph,
} from "@mediapilot/domain";

function compareKeys(
  left: readonly [string, unknown],
  right: readonly [string, unknown],
): number {
  if (left[0] < right[0]) {
    return -1;
  }

  if (left[0] > right[0]) {
    return 1;
  }

  return 0;
}

function canonicalizeJson(value: unknown): string {
  if (value === null) {
    return "null";
  }

  if (
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new DomainError(
        "WORKFLOW_INVALID_DEFINITION",
        "Workflow graph numbers must be finite.",
      );
    }

    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalizeJson).join(",")}]`;
  }

  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      throw new DomainError(
        "WORKFLOW_INVALID_DEFINITION",
        "Workflow graph must contain only JSON-compatible values.",
      );
    }

    const entries = Object.entries(
      value as Readonly<Record<string, unknown>>,
    ).sort(compareKeys);

    return `{${entries
      .map(
        ([key, child]) =>
          `${JSON.stringify(key)}:${canonicalizeJson(child)}`,
      )
      .join(",")}}`;
  }

  throw new DomainError(
    "WORKFLOW_INVALID_DEFINITION",
    "Workflow graph must contain only JSON-compatible values.",
  );
}

export function canonicalizeWorkflowGraph(
  graph: WorkflowDefinitionGraph,
): string {
  return canonicalizeJson(graph);
}

export function computeWorkflowContentHash(
  graph: WorkflowDefinitionGraph,
): string {
  return createHash("sha256")
    .update(canonicalizeWorkflowGraph(graph), "utf8")
    .digest("hex");
}
