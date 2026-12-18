import { lstat as nodeLstat } from "node:fs/promises";

import type { Pool } from "pg";

import {
  discoverReconciliationAuthority,
  type ReconciliationAuthorityInput,
} from "./api-credential-reconciliation.js";

export const canonicalApiCredentialSecretRootDirectory = "/var/lib/mediapilot/secrets" as const;
export const canonicalApiCredentialSecretDirectory = "/var/lib/mediapilot/secrets/core-api" as const;
export const canonicalApiCredentialSecretPath = "/var/lib/mediapilot/secrets/core-api/bearer" as const;

type Metadata = Readonly<{ type: "file" | "directory" | "symlink" | "other"; uid: number; gid: number; mode: number }>;
type Lstat = (path: string) => Promise<Metadata>;

export type ApiCredentialSecretMetadata =
  | Readonly<{ state: "MISSING"; regularFile: false; symlink: false }>
  | Readonly<{ state: "PRESENT"; regularFile: true; symlink: false; ownerUid: number; ownerGid: number; mode: "0600" }>;

export type ApiCredentialPreflightResult = Readonly<{
  outcome: "CREDENTIAL_PREFLIGHT_READY";
  authority: Readonly<{ workspace: "ACTIVE"; owner: "ACTIVE_OWNER"; activeCredential: "SINGLE" }>;
  secretFile: ApiCredentialSecretMetadata;
}>;

export class ApiCredentialPreflightError extends Error {
  public constructor(public readonly code: "CREDENTIAL_PREFLIGHT_SECRET_PATH_UNSAFE" | "CREDENTIAL_PREFLIGHT_READ_ONLY_UNAVAILABLE") {
    super("Credential preflight failed closed.");
    this.name = "ApiCredentialPreflightError";
  }
}

function fromNodeMetadata(metadata: Awaited<ReturnType<typeof nodeLstat>>): Metadata {
  return { type: metadata.isSymbolicLink() ? "symlink" : metadata.isFile() ? "file" : metadata.isDirectory() ? "directory" : "other", uid: Number(metadata.uid), gid: Number(metadata.gid), mode: Number(metadata.mode) & 0o7777 };
}

function missing(error: unknown): boolean { return error instanceof Error && "code" in error && error.code === "ENOENT"; }
function unsafe(): never { throw new ApiCredentialPreflightError("CREDENTIAL_PREFLIGHT_SECRET_PATH_UNSAFE"); }
function rootDirectory(metadata: Metadata): boolean { return metadata.type === "directory" && metadata.uid === 0 && metadata.gid === 0 && (metadata.mode & 0o022) === 0; }
function serviceDirectory(metadata: Metadata): boolean { return metadata.type === "directory" && metadata.uid === 20_001 && metadata.gid === 20_001 && metadata.mode === 0o700; }

async function inspect(path: string, lstat: Lstat): Promise<ApiCredentialSecretMetadata> {
  if (!rootDirectory(await lstat(canonicalApiCredentialSecretRootDirectory))) unsafe();
  if (!serviceDirectory(await lstat(canonicalApiCredentialSecretDirectory))) unsafe();
  let final: Metadata;
  try { final = await lstat(path); } catch (error) { if (missing(error)) return Object.freeze({ state: "MISSING", regularFile: false, symlink: false }); throw error; }
  if (final.type !== "file" || final.uid !== 20_001 || final.gid !== 20_001 || final.mode !== 0o600) unsafe();
  return Object.freeze({ state: "PRESENT", regularFile: true, symlink: false, ownerUid: final.uid, ownerGid: final.gid, mode: "0600" });
}

async function productionLstat(path: string): Promise<Metadata> { return fromNodeMetadata(await nodeLstat(path)); }

export function createCanonicalApiCredentialSecretMetadataInspectorTestHarness(input: Readonly<{ lstat: Lstat }>) {
  return Object.freeze({ inspect: (path: string) => inspect(path, input.lstat) });
}

async function preflight(pool: Pool, input: ReconciliationAuthorityInput, inspectSecret: (path: string) => Promise<ApiCredentialSecretMetadata>): Promise<ApiCredentialPreflightResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const readOnly = await client.query<{ transaction_read_only: string }>("SHOW transaction_read_only");
    if (readOnly.rows[0]?.transaction_read_only !== "on") throw new ApiCredentialPreflightError("CREDENTIAL_PREFLIGHT_READ_ONLY_UNAVAILABLE");
    await discoverReconciliationAuthority(client, input);
    const secretFile = await inspectSecret(canonicalApiCredentialSecretPath);
    await client.query("COMMIT");
    return Object.freeze({ outcome: "CREDENTIAL_PREFLIGHT_READY", authority: Object.freeze({ workspace: "ACTIVE", owner: "ACTIVE_OWNER", activeCredential: "SINGLE" }), secretFile });
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally { client.release(); }
}

export async function preflightApiCredential(pool: Pool, input: ReconciliationAuthorityInput): Promise<ApiCredentialPreflightResult> { return preflight(pool, input, (path) => inspect(path, productionLstat)); }
export function createApiCredentialPreflightTestHarness(input: Readonly<{ inspectSecret: (path: string) => Promise<ApiCredentialSecretMetadata> }>) { return Object.freeze({ preflight: (pool: Pool, authority: ReconciliationAuthorityInput) => preflight(pool, authority, input.inspectSecret) }); }
export function formatApiCredentialPreflightResult(result: ApiCredentialPreflightResult): string { return JSON.stringify(result); }
