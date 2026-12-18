import { createHash } from "node:crypto";

function normalize(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Canonical JSON forbids non-finite numbers.");
    }

    return value;
  }

  if (Array.isArray(value)) {
    return value.map(normalize);
  }

  if (
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error("Canonical JSON requires plain JSON values.");
  }

  const record = value as Readonly<Record<string, unknown>>;
  const normalized: Record<string, unknown> = {};

  for (const key of Object.keys(record).sort()) {
    normalized[key] = normalize(record[key]);
  }

  return normalized;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

export function canonicalJsonSha256(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}