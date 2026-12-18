import { pipeline, Transform, type Readable } from "node:stream";
import type { ProductionObjectStorage } from "@mediapilot/application";

export type CockpitMediaStorage = Readonly<{
  downloadVerified(expected: Parameters<ProductionObjectStorage["verifyObject"]>[0],
    range?: { start: number; end: number }): Promise<Readable>;
}>;

export function cockpitByteRange(header: string, size: number): { start: number; end: number } | null {
  const parts = /^bytes=(\d{0,16})-(\d{0,16})$/u.exec(header);
  if (!parts) return null;
  const left = parts[1]!, right = parts[2]!;
  if (!left && !right) return null;
  if (!left) {
    const suffix = Number(right);
    if (!Number.isSafeInteger(suffix) || suffix < 1) return null;
    return {start:Math.max(0,size-suffix),end:size-1};
  }
  const start = Number(left);
  const end = right ? Number(right) : size-1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  return {start,end:Math.min(end,size-1)};
}

const assetFormats = {
  film: { mimeType:"video/mp4", maxBytes:96 * 1024 * 1024 },
  "voice-1-00": { mimeType:"audio/wav", maxBytes:8 * 1024 * 1024 },
  "voice-1-32": { mimeType:"audio/wav", maxBytes:8 * 1024 * 1024 },
  "voice-kokoro": { mimeType:"audio/mpeg", maxBytes:2 * 1024 * 1024 },
  "voice-pocket": { mimeType:"audio/mpeg", maxBytes:2 * 1024 * 1024 },
  "voice-supertonic": { mimeType:"audio/mpeg", maxBytes:2 * 1024 * 1024 },
  "thumbnail-a": { mimeType:"image/jpeg", maxBytes:2 * 1024 * 1024 },
  "thumbnail-b": { mimeType:"image/jpeg", maxBytes:2 * 1024 * 1024 },
  "thumbnail-c": { mimeType:"image/jpeg", maxBytes:2 * 1024 * 1024 },
} as const;
type AssetId = keyof typeof assetFormats;
const requiredAssets = ["film","voice-1-00","voice-1-32","thumbnail-b"] as const;
interface AssetIdentity { readonly sha256: string; readonly sizeBytes: number }
export interface CockpitReferenceMedia {
  readonly workspaceId: string;
  readonly assets: Readonly<Partial<Record<AssetId,AssetIdentity>>>;
  readonly launch?: Readonly<{ storyId: string; channelProfileId: string }>;
}
export const apolloReferencePath = "/api/v1/cockpit/reference-media/apollo-11";
const invalid = () => new Error("MEDIAPILOT_COCKPIT_APOLLO_REFERENCE_V1_JSON must be an exact Apollo reference manifest.");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function exact(value: unknown, keys: readonly string[]): Record<string,unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value,key))) throw invalid();
  return value as Record<string,unknown>;
}

export function parseCockpitReferenceMedia(raw: string | undefined): CockpitReferenceMedia | undefined {
  if (raw === undefined) return undefined;
  if (raw.length > 4096) throw invalid();
  let decoded: unknown;
  try { decoded = JSON.parse(raw); } catch { throw invalid(); }
  const keys = ["schemaVersion","workspaceId","assets"];
  if (typeof decoded === "object" && decoded !== null && Object.hasOwn(decoded,"launch")) keys.push("launch");
  const {schemaVersion,workspaceId,assets,launch} = exact(decoded,keys);
  if (schemaVersion !== "cockpit.apollo-reference.v1" || typeof workspaceId !== "string" || !uuid.test(workspaceId)) throw invalid();
  if (typeof assets !== "object" || assets === null || Array.isArray(assets) || requiredAssets.some(id=>!Object.hasOwn(assets,id))) throw invalid();
  const ids = Object.keys(assets);
  if (!ids.every(isCockpitReferenceAsset)) throw invalid();
  const byId = exact(assets,ids);
  const identities = ids.map((id) => {
    const {sha256,sizeBytes} = exact(byId[id],["sha256","sizeBytes"]);
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(sha256) || typeof sizeBytes !== "number" ||
        !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > assetFormats[id].maxBytes) throw invalid();
    return [id,Object.freeze({sha256,sizeBytes})] as const;
  });
  const reference = {workspaceId,assets:Object.freeze(Object.fromEntries(identities) as Partial<Record<AssetId,AssetIdentity>>)};
  if (launch === undefined) return Object.freeze(reference);
  const {storyId,channelProfileId} = exact(launch,["storyId","channelProfileId"]);
  if (typeof storyId !== "string" || !uuid.test(storyId) || typeof channelProfileId !== "string" || !uuid.test(channelProfileId)) throw invalid();
  return Object.freeze({...reference,launch:Object.freeze({storyId,channelProfileId})});
}

export function isCockpitReferenceAsset(id: string): id is AssetId {
  return Object.hasOwn(assetFormats,id);
}

export function cockpitReferenceAsset(media: CockpitReferenceMedia, id: AssetId) {
  const identity = media.assets[id];
  if (identity === undefined) return null;
  return { ...identity, mimeType:assetFormats[id].mimeType, artifactId:"owner-reference-media-v1",
    generationKey:"apollo-reference-v1:" + id + ":" + identity.sha256,
    objectKey:"workspaces/" + media.workspaceId + "/owner-reference/apollo-11/" + id + "-" + identity.sha256 };
}

export function boundedReferenceStream(source: Readable, expectedSize: number): Readable {
  let size = 0;
  const bounded = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > expectedSize) callback(new Error("Reference media exceeds its verified size."));
      else callback(null,chunk);
    },
    flush(callback) {
      callback(size === expectedSize ? null : new Error("Reference media ended before its verified size."));
    },
  });
  return pipeline(source,bounded,() => { /* The destination already receives the stream error. */ });
}
