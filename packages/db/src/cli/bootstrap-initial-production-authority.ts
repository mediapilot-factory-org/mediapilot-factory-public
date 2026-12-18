import {
  bootstrapInitialProductionAuthority,
  InitialProductionAuthorityBootstrapError,
} from "../initial-bootstrap/initial-production-authority-bootstrap.js";
import {
  parseInitialProductionBootstrapEnvironment,
  readInitialProductionBootstrapBearerToken,
} from "../initial-bootstrap/initial-production-authority-bootstrap-config.js";
import { createDatabasePool } from "../database.js";

async function main(): Promise<void> {
  if (process.argv.length !== 2) {
    throw new Error(
      "This command accepts no positional arguments; configure it only through the documented environment.",
    );
  }
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined || connectionString === "") {
    throw new Error("DATABASE_URL is required.");
  }
  const rawBearerToken = await readInitialProductionBootstrapBearerToken(
    process.env,
    process.stdin,
  );
  const input = parseInitialProductionBootstrapEnvironment(
    process.env,
    rawBearerToken,
  );
  const pool = createDatabasePool({ connectionString });
  try {
    const result = await bootstrapInitialProductionAuthority(pool, input);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((cause: unknown) => {
  const code = cause instanceof InitialProductionAuthorityBootstrapError
    ? cause.code
    : "BOOTSTRAP_FAILED";
  const message = cause instanceof Error ? cause.message : "Unknown failure.";
  process.stderr.write(`${JSON.stringify({ code, message })}\n`);
  process.exitCode = 1;
});
