import { createHash } from "node:crypto";
import { DomainError } from "../errors.js";

export function invalidThumbnailAuthority(message: string): never {
  throw new DomainError("THUMBNAIL_AUTHORITY_INVALID", message);
}

/** Descriptor-safe canonical JSON; authority hashes never invoke caller getters. */
export function canonicalThumbnailAuthorityV1(value: unknown): string {
  const ancestors = new WeakSet<object>();
  function visit(item: unknown, depth: number): string {
    if (depth > 32) return invalidThumbnailAuthority("Authority nesting exceeds its bound.");
    if (item === null || typeof item === "boolean" || typeof item === "string") return JSON.stringify(item);
    if (typeof item === "number" && Number.isFinite(item)) return JSON.stringify(item);
    if (typeof item !== "object" || ancestors.has(item)) return invalidThumbnailAuthority("Authority must contain finite acyclic JSON data.");
    ancestors.add(item);
    try {
      const keys = Reflect.ownKeys(item);
      if (keys.some((key) => typeof key !== "string")) return invalidThumbnailAuthority("Authority symbols are forbidden.");
      const data = (key: string): unknown => {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return invalidThumbnailAuthority("Authority properties must be enumerable data.");
        return descriptor.value;
      };
      if (Array.isArray(item)) {
        if (Object.getPrototypeOf(item) !== Array.prototype || keys.length !== item.length + 1 || item.length > 4096) return invalidThumbnailAuthority("Authority arrays must be bounded and dense.");
        return `[${Array.from({ length: item.length }, (_, index) => visit(data(String(index)), depth + 1)).join(",")}]`;
      }
      if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return invalidThumbnailAuthority("Authority must contain plain objects.");
      return `{${(keys as string[]).sort().map((key) => `${JSON.stringify(key)}:${visit(data(key), depth + 1)}`).join(",")}}`;
    } finally { ancestors.delete(item); }
  }
  return visit(value, 0);
}

export const hashThumbnailAuthorityV1 = (value: unknown): string => createHash("sha256").update(canonicalThumbnailAuthorityV1(value), "utf8").digest("hex");
export const thumbnailSame = (left: unknown, right: unknown): boolean => canonicalThumbnailAuthorityV1(left) === canonicalThumbnailAuthorityV1(right);
export function thumbnailRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const copy: unknown = JSON.parse(canonicalThumbnailAuthorityV1(value));
  if (copy === null || typeof copy !== "object" || Array.isArray(copy) || Object.keys(copy).sort().join("|") !== [...keys].sort().join("|")) return invalidThumbnailAuthority("Authority has unknown or missing properties.");
  return copy as Record<string, unknown>;
}
export function thumbnailText(value: unknown, maximum = 256): string {
  if (typeof value !== "string" || !value.length || value.length > maximum || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) return invalidThumbnailAuthority("Authority text is not canonical or bounded.");
  return value;
}
export function thumbnailInstant(value: unknown): string {
  const time = thumbnailText(value, 64);
  if (!Number.isFinite(Date.parse(time)) || new Date(time).toISOString() !== time) return invalidThumbnailAuthority("Authority time must be canonical UTC.");
  return time;
}
export function thumbnailSha(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/u.test(value)) return invalidThumbnailAuthority("Authority SHA-256 is invalid.");
  return value;
}
export function thumbnailKey(value: unknown): string {
  const key = thumbnailText(value, 1024);
  if (key.split("/").some((part) => part === "." || part === ".." || part.length > 255 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(part))) return invalidThumbnailAuthority("Authority storage key is invalid.");
  return key;
}
export function freezeThumbnailData<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeThumbnailData(child);
    Object.freeze(value);
  }
  return value;
}
