import { Pool, type PoolConfig } from "pg";

export interface CreateDatabasePoolOptions {
  connectionString?: string;
  maxConnections?: number;
}

export function createDatabasePool(
  options: CreateDatabasePoolOptions = {},
): Pool {
  const connectionString =
    options.connectionString ?? process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("DATABASE_URL is required");
  }

  const config: PoolConfig = {
    connectionString,
    max: options.maxConnections ?? 10,
  };

  return new Pool(config);
}
