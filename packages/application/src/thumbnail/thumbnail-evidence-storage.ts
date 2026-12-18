import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { canonicalThumbnailAuthorityV1, createAssetGcObjectV1, DomainError, type AssetGcObjectV1 } from "@mediapilot/domain";
import { AssetGcError } from "../asset-retention/asset-garbage-collector.js";
import type { DirectImageProvisioningObjectRegistry } from "../asset-ingestion/direct-image-rights-catalog-provisioning.js";
import type { ObjectStorageObject, ProductionObjectStorage } from "../object-storage/object-storage.js";

export type ThumbnailAuthorityErrorCode = "THUMBNAIL_INVALID" | "THUMBNAIL_AUTHORITY_ABSENT" | "THUMBNAIL_INTEGRITY_CONFLICT" | "THUMBNAIL_RECONCILIATION_REQUIRED" | "THUMBNAIL_TRANSIENT";
export class ThumbnailAuthorityError extends Error {
  public constructor(public readonly code: ThumbnailAuthorityErrorCode, message: string) { super(message); this.name = "ThumbnailAuthorityError"; }
}
export function thumbnailFailure(code: ThumbnailAuthorityErrorCode, message: string): never { throw new ThumbnailAuthorityError(code, message); }
export function thumbnailInfrastructureFailure(error: unknown, label: string): never {
  if (error instanceof ThumbnailAuthorityError) throw error;
  if (error instanceof DomainError) return thumbnailFailure("THUMBNAIL_INVALID", `${label} is not valid immutable authority.`);
  if (error instanceof AssetGcError && error.code === "ASSET_GC_INTEGRITY_CONFLICT") return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", `${label} has conflicting immutable evidence.`);
  return thumbnailFailure("THUMBNAIL_RECONCILIATION_REQUIRED", `${label} could not be established with certainty.`);
}
export const thumbnailBytesShaV1 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export interface ThumbnailPhysicalExpectation {
  readonly objectKey: string;
  readonly mimeType: string;
  readonly artifactId: string;
  readonly generationKey: string;
  readonly sha256?: string;
  readonly sizeBytes?: number;
}

/** Prove divergence locally; opaque storage errors are never evidence of corruption. */
export async function readThumbnailPhysicalV1(storage: ProductionObjectStorage, expected: ThumbnailPhysicalExpectation, maximum: number): Promise<Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }> | null> {
  let head;
  try { head = await storage.head(expected.objectKey); }
  catch (error) { return thumbnailInfrastructureFailure(error, "Thumbnail object lookup"); }
  if (!head.exists) return null;
  const object = head.object;
  if (object.objectKey !== expected.objectKey || object.mimeType !== expected.mimeType || !Number.isSafeInteger(object.sizeBytes) || object.sizeBytes < 1 || object.sizeBytes > maximum || !/^[0-9a-f]{64}$/u.test(object.sha256) || object.metadata.sha256 !== object.sha256 || object.metadata["artifact-id"] !== expected.artifactId || object.metadata["generation-key"] !== expected.generationKey || (expected.sha256 !== undefined && object.sha256 !== expected.sha256) || (expected.sizeBytes !== undefined && object.sizeBytes !== expected.sizeBytes)) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail object metadata contradicts its immutable authority.");
  let stream: Readable;
  try { stream = await storage.download(expected.objectKey); }
  catch (error) { return thumbnailInfrastructureFailure(error, "Thumbnail object download"); }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += bytes.byteLength;
      if (size > maximum || size > object.sizeBytes) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail object exceeds its exact byte bound.");
      chunks.push(bytes);
    }
  } catch (error) { return thumbnailInfrastructureFailure(error, "Thumbnail object stream"); }
  const bytes = Buffer.concat(chunks);
  if (size !== object.sizeBytes || thumbnailBytesShaV1(bytes) !== object.sha256) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail physical bytes contradict the expected SHA/size.");
  return { object, bytes };
}

export async function readThumbnailDocumentV1<T>(storage: ProductionObjectStorage, key: string, id: string, parse: (value: unknown) => T): Promise<Readonly<{ value: T; object: ObjectStorageObject }> | null> {
  const loaded = await readThumbnailPhysicalV1(storage, { objectKey: key, mimeType: "application/json", artifactId: id, generationKey: id }, 262144);
  if (!loaded) return null;
  try {
    const value = parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(loaded.bytes)));
    if (canonicalThumbnailAuthorityV1(value) !== Buffer.from(loaded.bytes).toString("utf8")) return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail evidence bytes are not canonical.");
    return { value, object: loaded.object };
  } catch (error) {
    if (error instanceof ThumbnailAuthorityError) throw error;
    return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail evidence is not a valid canonical document.");
  }
}

export async function putThumbnailDocumentV1<T>(storage: ProductionObjectStorage, key: string, id: string, candidate: T, parse: (value: unknown) => T): Promise<Readonly<{ value: T; object: ObjectStorageObject; created: boolean }>> {
  const existing = await readThumbnailDocumentV1(storage, key, id, parse);
  if (existing) return { ...existing, created: false };
  const bytes = Buffer.from(canonicalThumbnailAuthorityV1(candidate), "utf8");
  if (bytes.byteLength > 262144) return thumbnailFailure("THUMBNAIL_INVALID", "Thumbnail evidence exceeds its byte bound.");
  const sha256 = thumbnailBytesShaV1(bytes);
  let created = false;
  try { created = (await storage.putIfAbsent({ objectKey: key, mimeType: "application/json", body: Readable.from([bytes]), sizeBytes: bytes.byteLength, sha256, metadata: { "artifact-id": id, "generation-key": id, sha256 } })).outcome === "CREATED"; }
  catch { /* A collision or lost response is resolved exclusively by the physical winner below. */ }
  const winner = await readThumbnailDocumentV1(storage, key, id, parse);
  if (!winner) return thumbnailFailure("THUMBNAIL_RECONCILIATION_REQUIRED", "Thumbnail evidence write has no confirmed physical winner.");
  return { ...winner, created };
}

export function thumbnailEvidenceGcV1(input: Readonly<{ workspaceId: string; assetId: string | null; assetVersionId: string | null; id: string; object: ObjectStorageObject; registeredAt: string }>): AssetGcObjectV1 {
  // Both legal authorization and the run-specific use/provenance freeze are
  // non-reproducible RIGHTS_EVIDENCE, retained indefinitely by the v1 GC policy.
  // Neither document claims that a source image or a derivative was produced.
  return createAssetGcObjectV1({ schemaVersion: "asset-gc-object.v1", objectId: input.id, workspaceId: input.workspaceId, kind: "RIGHTS_EVIDENCE", status: "ACTIVE", assetId: input.assetId, assetVersionId: input.assetVersionId, derivativeId: null, parentObjectId: null, canonicalObjectId: null, objectKey: input.object.objectKey, sha256: input.object.sha256, sizeBytes: input.object.sizeBytes, reproducible: false, registeredAt: input.registeredAt, terminalAt: null, deletedAt: null });
}
export async function reconcileThumbnailGcV1(registry: DirectImageProvisioningObjectRegistry, expected: AssetGcObjectV1, allowInsert: boolean): Promise<void> {
  const load = async () => {
    try { return await registry.findRegisteredObject({ workspaceId: expected.workspaceId, objectId: expected.objectId }); }
    catch (error) { return thumbnailInfrastructureFailure(error, "Thumbnail GC read"); }
  };
  const exact = (actual: AssetGcObjectV1) => {
    if (canonicalThumbnailAuthorityV1(actual) !== canonicalThumbnailAuthorityV1(expected)) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail GC authority differs from the exact ACTIVE immutable evidence.");
  };
  const previous = await load();
  if (previous) { exact(previous); return; }
  if (!allowInsert) return thumbnailFailure("THUMBNAIL_AUTHORITY_ABSENT", "Required thumbnail GC authority is absent.");
  try { await registry.registerObject(expected); }
  catch (error) {
    if (error instanceof AssetGcError && error.code === "ASSET_GC_INTEGRITY_CONFLICT") return thumbnailInfrastructureFailure(error, "Thumbnail GC registration");
    const winner = await load();
    if (winner) { exact(winner); return; }
    return thumbnailInfrastructureFailure(error, "Thumbnail GC registration");
  }
  const winner = await load();
  if (!winner) return thumbnailFailure("THUMBNAIL_RECONCILIATION_REQUIRED", "Thumbnail GC insert has no confirmed winner.");
  exact(winner);
}
