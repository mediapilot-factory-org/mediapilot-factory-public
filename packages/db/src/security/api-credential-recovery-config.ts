import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, unlink } from "node:fs/promises";
import type { Readable } from "node:stream";

import type { ApiCredentialRecoveryInput } from "./api-credential-recovery.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const databaseNamePattern = /^[A-Za-z0-9_.-]{1,128}$/u;
const maximumSecretBytes = 1_024;

export const credentialRecoveryTokenFileVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECOVERY_TOKEN_FILE";
export const credentialRecoveryTokenStdinVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECOVERY_TOKEN_STDIN";
export const credentialRecoveryGenerateTokenFileVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECOVERY_GENERATE_TOKEN_FILE";

export type ApiCredentialRecoveryEnvironment = Readonly<Record<string, string | undefined>>;

function required(environment: ApiCredentialRecoveryEnvironment, name: string, maximum: number): string {
  const value = environment[name];
  if (
    value === undefined ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(`${name} must be canonical bounded text.`);
  }
  return value;
}

function optional(environment: ApiCredentialRecoveryEnvironment, name: string, maximum: number): string | null {
  const value = environment[name];
  if (value === undefined || value === "") return null;
  return required(environment, name, maximum);
}

function uuid(environment: ApiCredentialRecoveryEnvironment, name: string): string {
  const value = required(environment, name, 36).toLowerCase();
  if (!uuidPattern.test(value)) throw new Error(`${name} must be a canonical UUID.`);
  return value;
}

function instant(environment: ApiCredentialRecoveryEnvironment, name: string): string {
  const value = required(environment, name, 64);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error(`${name} must be canonical UTC ISO 8601.`);
  }
  return value;
}

function stripOneTerminalNewline(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

function assertStrongBearer(raw: string): string {
  const token = stripOneTerminalNewline(raw);
  if (
    !/^[A-Za-z0-9_-]{43,128}$/u.test(token) ||
    Buffer.byteLength(token, "utf8") < 43 ||
    new Set(token).size < 10
  ) {
    throw new Error(
      "Credential recovery Bearer material must be a high-entropy canonical base64url secret of at least 256 bits.",
    );
  }
  return token;
}

async function readBoundedStream(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += bytes.byteLength;
    if (size > maximumSecretBytes) {
      throw new Error("Credential recovery Bearer secret input exceeds its byte limit.");
    }
    chunks.push(bytes);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

export async function generateApiCredentialRecoveryBearerTokenFile(
  path: string,
): Promise<string> {
  if (
    path.trim() === "" ||
    path !== path.trim() ||
    Buffer.byteLength(path, "utf8") > 4_096 ||
    /[\u0000-\u001f\u007f]/u.test(path)
  ) {
    throw new Error("Credential recovery Bearer generation path must be canonical bounded text.");
  }

  const handle = await open(
    path,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const token = randomBytes(32).toString("base64url");
    await handle.writeFile(token, { encoding: "utf8" });
    await handle.sync();
  } catch (cause) {
    await handle.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw cause;
  }
  try {
    await handle.close();
  } catch (cause) {
    await unlink(path).catch(() => undefined);
    throw cause;
  }
  return path;
}
export async function readApiCredentialRecoveryBearerToken(
  environment: ApiCredentialRecoveryEnvironment,
  stdin: Readable,
): Promise<string> {
  const file = environment[credentialRecoveryTokenFileVariable];
  const stdinSetting = environment[credentialRecoveryTokenStdinVariable];
  if (stdinSetting !== undefined && stdinSetting !== "1") {
    throw new Error(`${credentialRecoveryTokenStdinVariable} must be exactly 1 when set.`);
  }
  const stdinEnabled = stdinSetting === "1";
  if ((file === undefined || file === "") === !stdinEnabled) {
    throw new Error(
      `Exactly one of ${credentialRecoveryTokenFileVariable} or ${credentialRecoveryTokenStdinVariable}=1 is required.`,
    );
  }

  let raw: string;
  if (file !== undefined && file !== "") {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile()) {
        throw new Error("Credential recovery Bearer secret path must be one regular non-symlink file.");
      }
      if (metadata.size < 43 || metadata.size > maximumSecretBytes) {
        throw new Error("Credential recovery Bearer secret file has an invalid size.");
      }
      raw = new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile());
    } finally {
      await handle.close();
    }
  } else {
    if ((stdin as Readable & { isTTY?: boolean }).isTTY === true) {
      throw new Error("Interactive terminal input is forbidden for the credential recovery Bearer secret.");
    }
    raw = await readBoundedStream(stdin);
  }
  return assertStrongBearer(raw);
}

export function parseApiCredentialRecoveryEnvironment(
  environment: ApiCredentialRecoveryEnvironment,
  rawBearerToken: string,
): ApiCredentialRecoveryInput {
  const expectedDatabaseName = required(
    environment,
    "MEDIAPILOT_API_CREDENTIAL_RECOVERY_EXPECTED_DATABASE",
    128,
  );
  if (!databaseNamePattern.test(expectedDatabaseName)) {
    throw new Error("MEDIAPILOT_API_CREDENTIAL_RECOVERY_EXPECTED_DATABASE is invalid.");
  }
  const occurredAt = instant(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_OCCURRED_AT");
  const expiresAt = optional(
    environment,
    "MEDIAPILOT_API_CREDENTIAL_RECOVERY_REPLACEMENT_EXPIRES_AT",
    64,
  );
  if (expiresAt !== null) {
    const parsed = new Date(expiresAt);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== expiresAt || parsed.getTime() <= Date.parse(occurredAt)) {
      throw new Error("MEDIAPILOT_API_CREDENTIAL_RECOVERY_REPLACEMENT_EXPIRES_AT must follow recovery time.");
    }
  }

  return Object.freeze({
    expectedDatabaseName,
    occurredAt,
    workspaceId: uuid(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_WORKSPACE_ID"),
    ownerUserId: uuid(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_OWNER_USER_ID"),
    currentCredentialId: uuid(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_CURRENT_CREDENTIAL_ID"),
    replacementCredential: Object.freeze({
      id: uuid(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_REPLACEMENT_CREDENTIAL_ID"),
      label: required(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_REPLACEMENT_LABEL", 128),
      expiresAt,
      rawBearerToken: assertStrongBearer(rawBearerToken),
    }),
    reason: required(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_REASON", 1024),
    correlationId: uuid(environment, "MEDIAPILOT_API_CREDENTIAL_RECOVERY_CORRELATION_ID"),
  });
}
