import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "pg";

export type MigrationDirection = "up" | "down";

export interface RunMigrationsOptions {
  connectionString: string;
  direction: MigrationDirection;
  migrationsDirectory?: string;
}

export interface MigrationResult {
  applied: string[];
  rolledBack: string | null;
}

const packageRoot = dirname(
  dirname(dirname(fileURLToPath(import.meta.url))),
);

export const defaultMigrationsDirectory = join(
  packageRoot,
  "migrations",
);

export async function ensureMigrationTable(
  client: Client,
): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      checksum text,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await client.query(`
    ALTER TABLE schema_migrations
      ADD COLUMN IF NOT EXISTS checksum text
  `);

  await client.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'schema_migrations'::regclass
          AND conname = 'schema_migrations_checksum_valid'
      ) THEN
        ALTER TABLE schema_migrations
          ADD CONSTRAINT schema_migrations_checksum_valid
          CHECK (
            checksum IS NULL
            OR checksum ~ '^[0-9a-f]{64}$'
          );
      END IF;
    END;
    $$
  `);
}

export async function readAppliedMigrations(
  client: Client,
): Promise<string[]> {
  const result = await client.query<{ name: string }>(`
    SELECT name
    FROM schema_migrations
    ORDER BY name
  `);

  return result.rows.map((row) => row.name);
}

export async function migrateUp(
  client: Client,
  migrationsDirectory = defaultMigrationsDirectory,
): Promise<string[]> {
  const files = (await readdir(migrationsDirectory))
    .filter((file) => file.endsWith(".up.sql"))
    .sort();

  const appliedNames = await validateMigrationLedger(
    client,
    migrationsDirectory,
    files,
  );

  const newlyApplied: string[] = [];

  for (const file of files) {
    const name = file.slice(0, -".up.sql".length);

    if (appliedNames.has(name)) {
      console.log(`Already applied: ${name}`);
      continue;
    }

    const sql = await readFile(
      join(migrationsDirectory, file),
      "utf8",
    );

    await client.query("BEGIN");

    try {
      await client.query(sql);

      await client.query(
        "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)",
        [name, migrationChecksum(sql)],
      );

      await client.query("COMMIT");

      newlyApplied.push(name);
      appliedNames.add(name);

      console.log(`Applied: ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }


  await client.query(`
    ALTER TABLE schema_migrations
      ALTER COLUMN checksum SET NOT NULL
  `);

  return newlyApplied;
}

export async function migrateDown(
  client: Client,
  migrationsDirectory = defaultMigrationsDirectory,
): Promise<string | null> {
  const files = (await readdir(migrationsDirectory))
    .filter((file) => file.endsWith(".up.sql"))
    .sort();

  await validateMigrationLedger(
    client,
    migrationsDirectory,
    files,
  );

  const result = await client.query<{ name: string }>(`
    SELECT name
    FROM schema_migrations
    ORDER BY applied_at DESC, name DESC
    LIMIT 1
  `);

  const migration = result.rows[0];

  if (!migration) {
    console.log("No migration to roll back");
    return null;
  }

  const sql = await readFile(
    join(
      migrationsDirectory,
      `${migration.name}.down.sql`,
    ),
    "utf8",
  );

  await client.query("BEGIN");

  try {
    await client.query(sql);

    await client.query(
      "DELETE FROM schema_migrations WHERE name = $1",
      [migration.name],
    );

    await client.query("COMMIT");

    console.log(`Rolled back: ${migration.name}`);

    return migration.name;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function migrationChecksum(sql: string): string {
  return createHash("sha256")
    .update(sql, "utf8")
    .digest("hex");
}

async function validateMigrationLedger(
  client: Client,
  migrationsDirectory: string,
  files: readonly string[],
): Promise<Set<string>> {
  const availableNames = files.map(
    (file) => file.slice(0, -".up.sql".length),
  );
  const applied = await client.query<{
    name: string;
    checksum: string | null;
  }>(`
    SELECT name, checksum
    FROM schema_migrations
    ORDER BY name
  `);
  const appliedNames = applied.rows.map((row) => row.name);

  if (
    appliedNames.some(
      (name, index) => name !== availableNames[index],
    )
  ) {
    throw new Error(
      "Applied migrations must be an exact ordered prefix of the available migration set.",
    );
  }

  for (const row of applied.rows) {
    const sql = await readFile(
      join(migrationsDirectory, `${row.name}.up.sql`),
      "utf8",
    );
    const checksum = migrationChecksum(sql);

    if (row.checksum === null) {
      const backfilled = await client.query(
        `
          UPDATE schema_migrations
          SET checksum = $2
          WHERE name = $1
            AND checksum IS NULL
        `,
        [row.name, checksum],
      );

      if (backfilled.rowCount !== 1) {
        throw new Error(
          `Legacy migration checksum for ${row.name} could not be established exactly once.`,
        );
      }
      continue;
    }

    if (row.checksum !== checksum) {
      throw new Error(
        `Migration checksum mismatch for immutable migration ${row.name}.`,
      );
    }
  }

  return new Set(appliedNames);
}

export async function runMigrations(
  options: RunMigrationsOptions,
): Promise<MigrationResult> {
  const client = new Client({
    connectionString: options.connectionString,
  });

  const migrationsDirectory =
    options.migrationsDirectory ??
    defaultMigrationsDirectory;

  let lockAcquired = false;

  try {
    await client.connect();

    await client.query(`
      SELECT pg_advisory_lock(
        hashtextextended('mediapilot_factory_migrations', 0)
      )
    `);

    lockAcquired = true;

    await ensureMigrationTable(client);

    if (options.direction === "up") {
      return {
        applied: await migrateUp(
          client,
          migrationsDirectory,
        ),
        rolledBack: null,
      };
    }

    return {
      applied: [],
      rolledBack: await migrateDown(
        client,
        migrationsDirectory,
      ),
    };
  } finally {
    if (lockAcquired) {
      await client.query(`
        SELECT pg_advisory_unlock(
          hashtextextended('mediapilot_factory_migrations', 0)
        )
      `);
    }

    await client.end();
  }
}
