import {
  runMigrations,
  type MigrationDirection,
} from "../migrations/migration-runner.js";

const direction = process.argv[2];

if (direction !== "up" && direction !== "down") {
  throw new Error("Usage: migrate.ts <up|down>");
}

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const connectionString = databaseUrl;

async function main(
  migrationDirection: MigrationDirection,
): Promise<void> {
  await runMigrations({
    connectionString,
    direction: migrationDirection,
  });
}

main(direction).catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : String(error),
  );

  process.exitCode = 1;
});
