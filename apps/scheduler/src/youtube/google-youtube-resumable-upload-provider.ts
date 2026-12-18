import { isYoutubeUploadPrivacyStatus, StepExecutionError } from "@mediapilot/application";
import { observeAuthorizedYoutubeRequest, type YoutubeAuthorizedDataAccess, type YoutubeQuotaMeter } from "@mediapilot/application";
import {
  YoutubeResumableUploadProviderError,
  type YoutubeResumableTransferResult,
  type YoutubeResumableUploadProvider,
} from "@mediapilot/application";

const INITIALIZE_ENDPOINT =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
const PROVIDER_RESPONSE_MAX_BYTES = 65_536;
const ACCESS_TOKEN_MAX_LENGTH = 8_192;
const TITLE_MAX_CHARACTERS = 100;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/u;
const RANGE_PATTERN = /^bytes=0-([0-9]+)$/u;
const ALLOWED_SESSION_HOSTS = new Set(["www.googleapis.com", "upload.youtube.com"]);
const RETRYABLE_STATUSES = new Set([500, 502, 503, 504]);

function providerError(input: ConstructorParameters<typeof YoutubeResumableUploadProviderError>[0]): YoutubeResumableUploadProviderError {
  return new YoutubeResumableUploadProviderError(input);
}

function unknown(retryable: boolean): YoutubeResumableUploadProviderError {
  return providerError({
    code: retryable ? "YOUTUBE_UPLOAD_TRANSIENT" : "YOUTUBE_UPLOAD_RESULT_UNKNOWN",
    message: retryable
      ? "YouTube upload transport is temporarily unavailable."
      : "YouTube upload result is unknown.",
    retryable,
    resultUnknown: true,
  });
}

function failed(): YoutubeResumableUploadProviderError {
  return providerError({
    code: "YOUTUBE_UPLOAD_FAILED",
    message: "YouTube upload failed.",
    retryable: false,
    resultUnknown: false,
  });
}

function reauth(credentialRejected:boolean): YoutubeResumableUploadProviderError {
  return providerError({
    code: "YOUTUBE_OAUTH_REAUTH_REQUIRED",
    credentialRejected,
    message: "YouTube OAuth reauthentication is required.",
    retryable: false,
    resultUnknown: false,
  });
}

function assertToken(value: string): void {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > ACCESS_TOKEN_MAX_LENGTH ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) throw failed();
}

function assertTotalBytes(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) throw failed();
}

function assertSessionUri(value: string): void {
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" ||
      !ALLOWED_SESSION_HOSTS.has(parsed.hostname) ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.hash !== ""
    ) throw new Error("invalid");
  } catch {
    throw failed();
  }
}

function requestSignal(signal: AbortSignal,ownershipSignal?:AbortSignal): AbortSignal {
  return AbortSignal.any([signal, ...(ownershipSignal?[ownershipSignal]:[]), AbortSignal.timeout(30_000)]);
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function readBounded(response: Response): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.byteLength;
    if (size > PROVIDER_RESPONSE_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw unknown(false);
    }
    chunks.push(item.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw unknown(false);
  }
}

async function finalResult(response: Response): Promise<YoutubeResumableTransferResult> {
  try {
    const raw: unknown = JSON.parse(await readBounded(response));
    if (raw === null || Array.isArray(raw) || typeof raw !== "object") throw unknown(false);
    const id = (raw as Record<string, unknown>).id;
    if (typeof id !== "string" || !VIDEO_ID_PATTERN.test(id)) throw unknown(false);
    return Object.freeze({ kind: "COMPLETED" as const, videoId: id });
  } catch (error) {
    if (error instanceof YoutubeResumableUploadProviderError) throw error;
    throw unknown(false);
  }
}

function incomplete(response: Response, totalBytes: number): YoutubeResumableTransferResult {
  const range = response.headers.get("range");
  if (range === null) return Object.freeze({ kind: "INCOMPLETE" as const, nextByteOffset: 0 });
  const match = RANGE_PATTERN.exec(range);
  const end = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isSafeInteger(end) || end < 0 || end >= totalBytes) throw unknown(false);
  return Object.freeze({ kind: "INCOMPLETE" as const, nextByteOffset: end + 1 });
}

async function classifyUnexpected(response: Response, active: boolean): Promise<never> {
  const status = response.status;
  await discard(response);
  if (status === 401 || status === 403) throw reauth(status===401);
  if (RETRYABLE_STATUSES.has(status)) throw unknown(active);
  if (active && status >= 500) throw unknown(false);
  throw failed();
}

export class GoogleYoutubeResumableUploadProvider implements YoutubeResumableUploadProvider {
  public constructor(private readonly fetchImplementation: typeof fetch = fetch, private readonly quotaMeter?: YoutubeQuotaMeter,private readonly authorizedData?:YoutubeAuthorizedDataAccess) {}

  public async initialize(input: Parameters<YoutubeResumableUploadProvider["initialize"]>[0]) {
    assertToken(input.accessToken);
    assertTotalBytes(input.totalBytes);
    if (
      !isYoutubeUploadPrivacyStatus(input.privacyStatus) || typeof input.containsSyntheticMedia!=="boolean" ||
      typeof input.description !== "string" || Buffer.byteLength(input.description, "utf8") > 5000
        || /[\u0000-\u0008\u000b-\u001f\u007f<>]/u.test(input.description) ||
      /[\u0000-\u001f\u007f<>]/u.test(input.title) ||
      input.title.trim() !== input.title ||
      Array.from(input.title).length < 1 ||
      Array.from(input.title).length > TITLE_MAX_CHARACTERS
    ) throw failed();
    let response: Response;
    let dispatched = false;
    try {
      input.signal.throwIfAborted();
      response = await observeAuthorizedYoutubeRequest(this.authorizedData,this.quotaMeter,input.quotaScope,"videos.insert",(ownershipSignal) => {
        dispatched = true;
        return this.fetchImplementation(INITIALIZE_ENDPOINT, {
          method: "POST",
          redirect: "error",
          headers: new Headers({
            authorization: `Bearer ${input.accessToken}`,
            "content-type": "application/json; charset=utf-8",
            "x-upload-content-length": String(input.totalBytes),
            "x-upload-content-type": "video/mp4",
          }),
          body: JSON.stringify({
            snippet: { title: input.title, description: input.description },
            status: { privacyStatus: input.privacyStatus,containsSyntheticMedia:input.containsSyntheticMedia },
          }),
          signal: requestSignal(input.signal,ownershipSignal),
        });
      });
    } catch (error) {
      if (!dispatched && error instanceof StepExecutionError && error.code === "YOUTUBE_DATA_ACCESS_BLOCKED") {
        throw providerError({code:"YOUTUBE_DATA_ACCESS_BLOCKED",message:"G03 blocked initialization before dispatch.",retryable:false,resultUnknown:false});
      }
      throw unknown(false);
    }
    if (!response.ok) await classifyUnexpected(response, false);
    const location = response.headers.get("location");
    await discard(response);
    if (location === null) throw unknown(false);
    try {
      assertSessionUri(location);
    } catch {
      throw unknown(false);
    }
    return Object.freeze({ kind: "ACTIVE" as const, sessionUri: location });
  }

  public async probe(input: Parameters<YoutubeResumableUploadProvider["probe"]>[0]): Promise<YoutubeResumableTransferResult> {
    assertToken(input.accessToken);
    assertSessionUri(input.sessionUri);
    assertTotalBytes(input.totalBytes);
    let response: Response;
    try {
      input.signal.throwIfAborted();
      response = await observeAuthorizedYoutubeRequest(this.authorizedData,this.quotaMeter,input.quotaScope,"upload.probe",(ownershipSignal)=>this.fetchImplementation(input.sessionUri, {
        method: "PUT",
        redirect: "error",
        headers: new Headers({
          authorization: `Bearer ${input.accessToken}`,
          "content-length": "0",
          "content-range": `bytes */${input.totalBytes}`,
        }),
        signal: requestSignal(input.signal,ownershipSignal),
      }));
    } catch {
      throw unknown(true);
    }
    return this.parseTransferResponse(response, input.totalBytes);
  }

  public async uploadChunk(input: Parameters<YoutubeResumableUploadProvider["uploadChunk"]>[0]): Promise<YoutubeResumableTransferResult> {
    assertToken(input.accessToken);
    assertSessionUri(input.sessionUri);
    assertTotalBytes(input.totalBytes);
    if (
      !Number.isSafeInteger(input.startByte) ||
      !Number.isSafeInteger(input.endByte) ||
      !Number.isSafeInteger(input.contentLength) ||
      input.startByte < 0 ||
      input.endByte < input.startByte ||
      input.endByte >= input.totalBytes ||
      input.contentLength !== input.endByte - input.startByte + 1 ||
      (input.endByte + 1 < input.totalBytes && input.contentLength % (256 * 1024) !== 0)
    ) throw failed();
    let response: Response;
    try {
      input.signal.throwIfAborted();
      response = await observeAuthorizedYoutubeRequest(this.authorizedData,this.quotaMeter,input.quotaScope,"upload.chunk",(ownershipSignal)=>this.fetchImplementation(input.sessionUri, {
        method: "PUT",
        redirect: "error",
        headers: new Headers({
          authorization: `Bearer ${input.accessToken}`,
          "content-length": String(input.contentLength),
          "content-range": `bytes ${input.startByte}-${input.endByte}/${input.totalBytes}`,
          "content-type": "video/mp4",
        }),
        body: input.body as never,
        duplex: "half",
        signal: requestSignal(input.signal,ownershipSignal),
      } as RequestInit & { duplex: "half" }));
    } catch {
      throw unknown(true);
    }
    return this.parseTransferResponse(response, input.totalBytes);
  }

  private async parseTransferResponse(response: Response, totalBytes: number): Promise<YoutubeResumableTransferResult> {
    if (response.status === 404 || response.status === 410) {
      await discard(response);
      return Object.freeze({ kind: "EXPIRED" as const });
    }
    if (response.status === 308) {
      const result = incomplete(response, totalBytes);
      await discard(response);
      return result;
    }
    if (response.status === 200 || response.status === 201) return finalResult(response);
    return classifyUnexpected(response, true);
  }
}
