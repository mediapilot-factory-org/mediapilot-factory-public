import { createDatabasePool } from "../database.js";
import { parseApiCredentialReconciliationConfig } from "../security/api-credential-reconciliation-config.js";
import { formatApiCredentialPreflightResult, preflightApiCredential } from "../security/api-credential-preflight.js";

async function main(): Promise<void> {
  if (process.argv.length !== 2) throw new Error("This command accepts no positional arguments.");
  const config = parseApiCredentialReconciliationConfig(process.env);
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined || connectionString === "") throw new Error("DATABASE_URL is required.");
  const pool = createDatabasePool({ connectionString });
  try { process.stdout.write(`${formatApiCredentialPreflightResult(await preflightApiCredential(pool, config))}\n`); } finally { await pool.end(); }
}

main().catch(() => { process.stderr.write('{"code":"CREDENTIAL_PREFLIGHT_FAILED"}\n'); process.exitCode = 1; });
