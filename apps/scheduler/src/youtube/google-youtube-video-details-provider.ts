import { observeAuthorizedYoutubeRequest, type YoutubeAuthorizedDataAccess, type YoutubeQuotaMeter, type YoutubeQuotaScope, type YoutubeQuotaOperation } from "@mediapilot/application";
import { Resvg } from "@resvg/resvg-js";
import { StepExecutionError, type YoutubeRemoteVideoDetails, type YoutubeVideoDetailsProvider } from "@mediapilot/application";

const videoIdPattern = /^[A-Za-z0-9_-]{11}$/u;
const channelIdPattern = /^UC[A-Za-z0-9_-]{22}$/u;
const thumbnailKinds = new Set(["default", "medium", "high", "standard", "maxres"]);
const maximumResponseBytes = 65_536;
export const youtubeThumbnailPngMaximumBytes = 2 * 1024 * 1024;

function fail(code = "YOUTUBE_DETAILS_RESULT_UNKNOWN"): never {
  throw new StepExecutionError({ code, classification: "PERMANENT", message: "YouTube video details require verification." });
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  return value as Record<string, unknown>;
}
function text(value: unknown, maximum: number, allowEmpty = false): string {
  if (typeof value !== "string" || Array.from(value).length > maximum || (!allowEmpty && value.trim() === "") || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) return fail();
  return value;
}
function assertCommand(accessToken: string, videoId: string): void {
  if (typeof videoId !== "string" || !videoIdPattern.test(videoId) || typeof accessToken !== "string" || accessToken.length < 1 || accessToken.length > 8192 || /[\u0000-\u0020\u007f]/u.test(accessToken)) fail("YOUTUBE_DETAILS_INVALID");
}
function etag(value: unknown): string {
  const result = text(value, 256);
  if (/[\r\n]/u.test(result) || !/^(?:"[\x21\x23-\x7e]+"|[A-Za-z0-9_-]+)$/u.test(result)) return fail();
  return result;
}
function category(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,5}$/u.test(value)) return fail();
  return value;
}
function language(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u.test(value) || value.length > 64) return fail();
  return value;
}
function tags(value: unknown): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > 100) return fail();
  const result = value.map((item: unknown) => text(item, 500));
  if (result.reduce((total, item, index) => total + Array.from(item).length + (item.includes(" ") ? 2 : 0) + (index ? 1 : 0), 0) > 500) return fail();
  return Object.freeze(result);
}
function thumbnailUrls(value: unknown, requireOne: boolean): readonly string[] {
  const thumbnails = record(value);
  const urls: string[] = [];
  for (const [kind, item] of Object.entries(thumbnails)) {
    if (!thumbnailKinds.has(kind)) return fail();
    const image = record(item);
    if (Object.keys(image).some((key) => !["url", "width", "height"].includes(key))) return fail();
    const raw = text(image.url, 4096);
    let url: URL;
    try { url = new URL(raw); } catch { return fail(); }
    const allowed = url.hostname === "i.ytimg.com" || url.hostname === "img.youtube.com" || /^i[1-4]\.ytimg\.com$/u.test(url.hostname) || url.hostname === "yt3.ggpht.com";
    if (!allowed || url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "" || url.hash !== "" || raw !== url.href) return fail();
    for (const dimension of [image.width, image.height]) if (dimension !== undefined && (!Number.isSafeInteger(dimension) || (dimension as number) < 1 || (dimension as number) > 16_384)) return fail();
    urls.push(raw);
  }
  if (requireOne && urls.length < 1) return fail();
  return Object.freeze([...new Set(urls)]);
}

/** Conservative application transport limit; only the exact S10 1280x720 PNG is accepted. */
export function assertYoutubeThumbnailPng(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 45 || bytes.byteLength > youtubeThumbnailPngMaximumBytes) fail("YOUTUBE_DETAILS_INVALID");
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || buffer.readUInt32BE(8) !== 13 || buffer.toString("ascii", 12, 16) !== "IHDR" || buffer.readUInt32BE(16) !== 1280 || buffer.readUInt32BE(20) !== 720 || buffer[24] !== 8 || ![2, 6].includes(buffer[25]!) || buffer[26] !== 0 || buffer[27] !== 0 || buffer[28] !== 0 || buffer.toString("ascii", buffer.length - 8, buffer.length - 4) !== "IEND") fail("YOUTUBE_DETAILS_INVALID");
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) return fail();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > maximumResponseBytes) return fail();
      chunks.push(item.value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await reader.cancel().catch(() => undefined); }
}

function imageDimensions(bytes: Buffer, mime: string): readonly [number, number] {
  if (mime === "image/png" && bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.readUInt32BE(8) === 13 && bytes.toString("ascii", 12, 16) === "IHDR") return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (mime === "image/jpeg" && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 0xff) break;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === undefined || marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > bytes.length) break;
      const size = bytes.readUInt16BE(offset);
      if (size < 2 || offset + size > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && size >= 8) return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
      offset += size;
    }
  }
  return fail("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
}

function pixels(bytes: Buffer, mime: string): Buffer {
  const [width, height] = imageDimensions(bytes, mime);
  if (width !== 1280 || height !== 720) return fail("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
  const image = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><image x="0" y="0" width="1280" height="720" href="data:${mime};base64,${bytes.toString("base64")}"/></svg>`, { font: { loadSystemFonts: false }, fitTo: { mode: "original" }, imageRendering: 0, logLevel: "off" }).render();
  if (image.width !== 1280 || image.height !== 720 || image.pixels.length !== 1280 * 720 * 4) return fail("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
  return image.pixels;
}

/**
 * Visual-equivalence policy v1, not a checksum or proof of byte identity.
 * RGB RMS <= 8/255 globally; each 32px block RMS <= 16 and absolute signed
 * mean error per colour <= 3. Alpha must be opaque in both images. Local
 * bounds prevent a small replaced title/region being hidden by a large background.
 * Conservative bounds intentionally fail closed on stronger JPEG degradation.
 */
function visuallyEquivalent(expected: Buffer, actual: Buffer): boolean {
  let totalSquared = 0;
  for (let top = 0; top < 720; top += 32) {
    for (let left = 0; left < 1280; left += 32) {
      let squared = 0; let count = 0;
      const signed = [0, 0, 0];
      for (let y = top; y < Math.min(top + 32, 720); y++) {
        for (let x = left; x < left + 32; x++) {
          const index = (y * 1280 + x) * 4;
          if (expected[index + 3] !== 255 || actual[index + 3] !== 255) return false;
          for (let channel = 0; channel < 3; channel++) {
            const difference = actual[index + channel]! - expected[index + channel]!;
            signed[channel] = signed[channel]! + difference;
            squared += difference * difference;
          }
          count++;
        }
      }
      if (squared > count * 3 * 16 ** 2 || signed.some((sum) => Math.abs(sum) > count * 3)) return false;
      totalSquared += squared;
    }
  }
  return totalSquared <= 1280 * 720 * 3 * 8 ** 2;
}

async function boundedImage(response: Response, signal: AbortSignal): Promise<Buffer> {
  const declared = response.headers.get("content-length");
  if (!response.ok || response.body === null || (declared !== null && (!/^[0-9]+$/u.test(declared) || Number(declared) > youtubeThumbnailPngMaximumBytes))) {
    await response.body?.cancel().catch(() => undefined);
    return fail("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
  }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > youtubeThumbnailPngMaximumBytes) return fail("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
      chunks.push(item.value);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks);
  } finally { await reader.cancel().catch(() => undefined); }
}

/** Native fetch boundary: no retries, redirects, remote error bodies or secret-bearing causes. */
export class GoogleYoutubeVideoDetailsProvider implements YoutubeVideoDetailsProvider {
  public constructor(private readonly fetchImplementation: typeof fetch = fetch, private readonly quotaMeter?: YoutubeQuotaMeter,private readonly authorizedData?:YoutubeAuthorizedDataAccess) {}

  private async request(url: URL, init: RequestInit, signal: AbortSignal, operation:YoutubeQuotaOperation, quotaScope?:YoutubeQuotaScope): Promise<unknown> {
    try {
      signal.throwIfAborted();
      const response = await observeAuthorizedYoutubeRequest(this.authorizedData,this.quotaMeter,quotaScope,operation,(ownershipSignal)=>this.fetchImplementation(url, { ...init, redirect: "error", signal: AbortSignal.any([signal, ...(ownershipSignal?[ownershipSignal]:[]), AbortSignal.timeout(30_000)]) }));
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 401) return fail("YOUTUBE_OAUTH_REAUTH_REQUIRED");
        if (response.status === 403) return fail("YOUTUBE_DETAILS_FORBIDDEN");
        if (response.status === 404) return fail("YOUTUBE_DETAILS_NOT_FOUND");
        if (response.status === 412) return fail("YOUTUBE_DETAILS_CONFLICT");
        if (response.status === 429) return fail("YOUTUBE_DETAILS_RATE_LIMIT");
        return fail(response.status >= 500 ? "YOUTUBE_DETAILS_RESULT_UNKNOWN" : "YOUTUBE_DETAILS_FAILED");
      }
      const result = await boundedJson(response);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof StepExecutionError) throw error;
      return fail();
    }
  }

  public async read(input: Parameters<YoutubeVideoDetailsProvider["read"]>[0]): Promise<YoutubeRemoteVideoDetails> {
    assertCommand(input.accessToken, input.videoId);
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.searchParams.set("part", "snippet,status"); url.searchParams.set("id", input.videoId);
    const body = record(await this.request(url, { method: "GET", headers: { authorization: "Bearer " + input.accessToken } }, input.signal,"videos.list",input.quotaScope));
    if (!Array.isArray(body.items) || body.items.length !== 1) return fail();
    const video = record(body.items[0]); const source = record(video.snippet); const status = record(video.status);
    if (video.id !== input.videoId || typeof source.channelId !== "string" || !channelIdPattern.test(source.channelId) || status.privacyStatus !== "private") return fail();
    // Future mutable snippet fields must be reviewed before a replacement PUT may erase them.
    if (Object.keys(source).some((key) => !["publishedAt", "channelId", "title", "description", "thumbnails", "channelTitle", "tags", "categoryId", "liveBroadcastContent", "defaultLanguage", "localized", "defaultAudioLanguage"].includes(key))) return fail();
    return Object.freeze({ videoId: input.videoId, channelId: source.channelId, privacyStatus: "private", containsSyntheticMedia:typeof status.containsSyntheticMedia==="boolean"?status.containsSyntheticMedia:null, etag: etag(video.etag), snippet: Object.freeze({ title: text(source.title, 100), description: text(source.description, 5000, true), tags: tags(source.tags), categoryId: category(source.categoryId), ...(source.defaultLanguage === undefined ? {} : { defaultLanguage: language(source.defaultLanguage) }), ...(source.defaultAudioLanguage === undefined ? {} : { defaultAudioLanguage: language(source.defaultAudioLanguage) }) }), thumbnailUrls: thumbnailUrls(source.thumbnails, false) });
  }

  public async updateMetadata(input: Parameters<YoutubeVideoDetailsProvider["updateMetadata"]>[0]): Promise<void> {
    assertCommand(input.accessToken, input.video.videoId);
    if (input.video.privacyStatus !== "private" || !channelIdPattern.test(input.video.channelId)) fail("YOUTUBE_DETAILS_INVALID");
    const current = input.video.snippet;
    const snippet = { title: text(input.metadata.title, 100), description: text(input.metadata.description, 5000, true), tags: tags(input.metadata.tags), categoryId: category(input.metadata.categoryId ?? current.categoryId), ...(current.defaultLanguage === undefined ? {} : { defaultLanguage: language(current.defaultLanguage) }), ...(current.defaultAudioLanguage === undefined ? {} : { defaultAudioLanguage: language(current.defaultAudioLanguage) }) };
    const body = record(await this.request(new URL("https://www.googleapis.com/youtube/v3/videos?part=snippet"), { method: "PUT", headers: { authorization: "Bearer " + input.accessToken, "content-type": "application/json; charset=utf-8", "if-match": etag(input.video.etag) }, body: JSON.stringify({ id: input.video.videoId, snippet }) }, input.signal,"videos.update",input.quotaScope));
    if (body.id !== input.video.videoId) return fail();
  }

  public async setThumbnail(input: Parameters<YoutubeVideoDetailsProvider["setThumbnail"]>[0]) {
    assertCommand(input.accessToken, input.videoId); assertYoutubeThumbnailPng(input.png);
    const url = new URL("https://www.googleapis.com/upload/youtube/v3/thumbnails/set");
    url.searchParams.set("videoId", input.videoId); url.searchParams.set("uploadType", "media");
    const body = record(await this.request(url, { method: "POST", headers: { authorization: "Bearer " + input.accessToken, "content-type": "image/png", "content-length": String(input.png.byteLength) }, body: Buffer.from(input.png) }, input.signal,"thumbnails.set",input.quotaScope));
    if (!Array.isArray(body.items) || body.items.length !== 1) return fail();
    return Object.freeze({ urls: thumbnailUrls(body.items[0], true) });
  }

  public async verifyThumbnail(input: Readonly<{ accessToken: string; videoId: string; png: Uint8Array; urls: readonly string[]; signal: AbortSignal; quotaScope?: YoutubeQuotaScope }>): Promise<void> {
    try {
      assertCommand(input.accessToken, input.videoId); assertYoutubeThumbnailPng(input.png);
      input.signal.throwIfAborted();
      if (!Array.isArray(input.urls) || input.urls.length < 1 || input.urls.length > 5) return fail("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
      // Validate the entire observed receipt/readback intersection before any CDN request.
      const urls = [...new Set(input.urls.map((url) => thumbnailUrls({ maxres: { url } }, true)[0]!))];
      const expected = pixels(Buffer.from(input.png), "image/png");
      const signal = AbortSignal.any([input.signal, AbortSignal.timeout(30_000)]);
      for (const url of urls) {
        signal.throwIfAborted();
        try {
          const read=(ownershipSignal?:AbortSignal)=>this.fetchImplementation(url, { method: "GET", redirect: "error", credentials: "omit", cache: "no-store", headers: { accept: "image/png,image/jpeg", "cache-control": "no-cache" }, signal:AbortSignal.any([signal,...(ownershipSignal?[ownershipSignal]:[])]) });
          const response = await (this.authorizedData ? this.authorizedData.withAccess(input.quotaScope,read) : read());
          const mime = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
          if (mime !== "image/png" && mime !== "image/jpeg") { await response.body?.cancel().catch(() => undefined); continue; }
          const image = await boundedImage(response, signal);
          if (visuallyEquivalent(expected, pixels(image, mime))) { signal.throwIfAborted(); return; }
        } catch { /* Different observed sizes/CDN failures never authorize a second mutation. */ }
      }
    } catch { /* Do not expose CDN content, URLs, credentials or decoder causes. */ }
    return fail("YOUTUBE_THUMBNAIL_VERIFICATION_FAILED");
  }
}
