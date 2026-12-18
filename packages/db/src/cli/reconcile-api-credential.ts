import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createDatabasePool } from "../database.js";
import {
  ApiCredentialReconciliationConfigError,
  formatApiCredentialReconciliationResult,
  parseApiCredentialReconciliationConfig,
} from "../security/api-credential-reconciliation-config.js";
import {
  ApiCredentialReconciliationError,
  reconcileApiCredential,
} from "../security/api-credential-reconciliation.js";
import { canonicalApiBearerPath } from "../security/api-credential-secret-file.js";

const genericFailureCode = "CREDENTIAL_RECONCILIATION_FAILED";
const genericFailureMessage = "Credential reconciliation failed.";
const errorClassPattern = /^(?:Error|[A-Za-z][A-Za-z0-9]{0,63}Error)$/u;
const technicalCodePattern = /^(?:E[A-Z0-9_]{1,63}|ERR_[A-Z0-9_]{1,59}|[0-9A-Z]{5})$/u;
const syscallPattern = /^[a-z][a-z0-9_]{0,31}$/u;
const postgresIdentifierPattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;

type GenericFailureOutput = {
  code: typeof genericFailureCode;
  message: typeof genericFailureMessage;
  errorClass?: string;
  underlyingCode?: string;
  errno?: number;
  syscall?: string;
  path?: typeof canonicalApiBearerPath;
  table?: string;
  column?: string;
  schema?: string;
  constraint?: string;
};

function errorProperty(cause: unknown, name: string): unknown {
  if (typeof cause !== "object" || cause === null) {
    return undefined;
  }
  try {
    return (cause as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

function safeString(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

function safeErrno(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

function typedFailureCode(cause: unknown): string | undefined {
  if (
    cause instanceof ApiCredentialReconciliationError ||
    cause instanceof ApiCredentialReconciliationConfigError
  ) {
    return cause.code;
  }
  return undefined;
}

export function formatCredentialReconciliationFailure(cause: unknown): string {
  const typedCode = typedFailureCode(cause);
  if (typedCode !== undefined) {
    return JSON.stringify({ code: typedCode, message: genericFailureMessage });
  }

  const output: GenericFailureOutput = {
    code: genericFailureCode,
    message: genericFailureMessage,
  };

  const errorClass = safeString(errorProperty(cause, "name"), errorClassPattern);
  const underlyingCode = safeString(errorProperty(cause, "code"), technicalCodePattern);
  const errno = safeErrno(errorProperty(cause, "errno"));
  const syscall = safeString(errorProperty(cause, "syscall"), syscallPattern);
  const path = errorProperty(cause, "path");

  if (errorClass !== undefined) output.errorClass = errorClass;
  if (underlyingCode !== undefined) output.underlyingCode = underlyingCode;
  if (errno !== undefined) output.errno = errno;
  if (syscall !== undefined) output.syscall = syscall;
  if (path === canonicalApiBearerPath) output.path = canonicalApiBearerPath;

  for (const name of ["table", "column", "schema", "constraint"] as const) {
    const value = safeString(errorProperty(cause, name), postgresIdentifierPattern);
    if (value !== undefined) output[name] = value;
  }

  return JSON.stringify(output);
}

async function main(): Promise<void> {
  if (process.argv.length !== 2) {
    throw new Error("This command accepts no positional arguments.");
  }

  const config = parseApiCredentialReconciliationConfig(process.env);
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined || connectionString === "") {
    throw new Error("DATABASE_URL is required.");
  }

  const pool = createDatabasePool({ connectionString });
  try {
    const result = await reconcileApiCredential(pool, {
      ...config,
      canonicalSecretPath: canonicalApiBearerPath,
      occurredAt: new Date(),
    });
    process.stdout.write(`${formatApiCredentialReconciliationResult(result)}\n`);
  } finally {
    await pool.end();
  }
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && resolve(entrypoint) === fileURLToPath(import.meta.url)) {
  main().catch((cause: unknown) => {
    process.stderr.write(`${formatCredentialReconciliationFailure(cause)}\n`);
    process.exitCode = 1;
  });
}
