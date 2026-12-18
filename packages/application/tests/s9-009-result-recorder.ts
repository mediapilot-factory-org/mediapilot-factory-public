import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { s9FaultInjectionMatrixV1 } from "@mediapilot/domain";

export type S9Json = null | boolean | number | string | readonly S9Json[] | { readonly [key: string]: S9Json };

export interface S9AuthorityObservationV1 {
  readonly family: string;
  readonly identity: string;
  readonly contentHash: string | null;
  readonly objectStorageKey: string | null;
  readonly checksum: string | null;
  readonly idempotencyKey: string;
}

export interface S9ScenarioFragmentInputV1 {
  readonly scenarioId: `S9-009-${string}`;
  readonly sourceId: string;
  readonly sourceHarness: string;
  readonly requestAuthority: S9AuthorityObservationV1;
  readonly authorityBefore: S9AuthorityObservationV1;
  readonly authorityAfter: S9AuthorityObservationV1;
  readonly fault: Readonly<{ readonly type: string; readonly observed: string }>;
  readonly result: Readonly<{ readonly kind: "PROCESS" | "STORAGE" | "GC" | "AGGREGATE"; readonly observed: string; readonly classification: string }>;
  readonly reconciliationOperations: readonly string[];
  readonly counters: Readonly<{
    readonly putAttempts: number;
    readonly committedWrites: number;
    readonly reuseOrReconciliationCount: number;
    readonly overwriteCount: number;
    readonly durableCardinality: number;
  }>;
  readonly states: Readonly<{
    readonly afterFault: string;
    readonly afterReconciliation: string;
    readonly afterRetry: string;
  }>;
  readonly observations: Readonly<Record<string, S9Json>>;
}

const compare = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
export const canonicalS9Json = (value: S9Json): string => value === null || typeof value !== "object"
  ? JSON.stringify(value)
  : Array.isArray(value)
    ? `[${value.map(canonicalS9Json).join(",")}]`
    : `{${Object.entries(value).sort(([left], [right]) => compare(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonicalS9Json(child)}`).join(",")}}`;

export const s9Sha256 = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");

export async function recordS9009ScenarioFragment(input: S9ScenarioFragmentInputV1): Promise<void> {
  const directory = process.env.S9_009_RAW_RESULTS_DIR;
  if (directory === undefined || directory.trim() === "") return;
  if (!/^S9-009-\d{3}$/u.test(input.scenarioId) || !/^[a-z0-9-]+$/u.test(input.sourceId)) throw new Error("Invalid S9-009 result identity.");
  const body = Object.freeze({ schemaVersion: "s9-scenario-fragment.v1", matrixContentHash: s9FaultInjectionMatrixV1.contentHash, ...input });
  const fragmentContentHash = s9Sha256(canonicalS9Json(body as unknown as S9Json));
  const value = { ...body, fragmentContentHash };
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, `${input.scenarioId}.${input.sourceId}.json`), `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "w" });
}
