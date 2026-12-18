import {
  ApiCredentialRecoveryError,
  recoverApiCredential,
} from "../security/api-credential-recovery.js";
import {
  credentialRecoveryGenerateTokenFileVariable,
  credentialRecoveryTokenFileVariable,
  credentialRecoveryTokenStdinVariable,
  generateApiCredentialRecoveryBearerTokenFile,
  parseApiCredentialRecoveryEnvironment,
  readApiCredentialRecoveryBearerToken,
} from "../security/api-credential-recovery-config.js";
import { createDatabasePool } from "../database.js";

async function main(): Promise<void> {
  if (process.argv.length !== 2) {
    throw new Error(
      "This command accepts no positional arguments; configure it only through the documented environment and secret input.",
    );
  }
  const connectionString = process.env.DATABASE_URL;
  if (connectionString === undefined || connectionString === "") {
    throw new Error("DATABASE_URL is required.");
  }
  const generationPath = process.env[credentialRecoveryGenerateTokenFileVariable];
  let secretEnvironment = process.env;
  if (generationPath !== undefined) {
    const configuredTokenFile = process.env[credentialRecoveryTokenFileVariable];
    const configuredTokenStdin = process.env[credentialRecoveryTokenStdinVariable];
    if (
      (configuredTokenFile !== undefined && configuredTokenFile !== "") ||
      configuredTokenStdin !== undefined
    ) {
      throw new Error(
        `${credentialRecoveryGenerateTokenFileVariable} is mutually exclusive with existing Bearer secret input.`,
      );
    }
    const generatedTokenFile = await generateApiCredentialRecoveryBearerTokenFile(
      generationPath,
    );
    secretEnvironment = Object.freeze({
      ...process.env,
      [credentialRecoveryTokenFileVariable]: generatedTokenFile,
    });
  }
  const rawBearerToken = await readApiCredentialRecoveryBearerToken(
    secretEnvironment,
    process.stdin,
  );
  const input = parseApiCredentialRecoveryEnvironment(
    secretEnvironment,
    rawBearerToken,
  );
  const pool = createDatabasePool({ connectionString });
  try {
    const result = await recoverApiCredential(pool, input);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((cause: unknown) => {
  const code = cause instanceof ApiCredentialRecoveryError
    ? cause.code
    : "CREDENTIAL_RECOVERY_FAILED";
  const message = cause instanceof Error ? cause.message : "Unknown failure.";
  process.stderr.write(`${JSON.stringify({ code, message })}\n`);
  process.exitCode = 1;
});
