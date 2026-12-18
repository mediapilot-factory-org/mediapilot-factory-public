import { observeYoutubeRequest, type YoutubeQuotaMeter, type YoutubeQuotaScope } from "@mediapilot/application";
export type YoutubeChannelVerificationErrorCode =
  | "YOUTUBE_OAUTH_REAUTH_REQUIRED"
  | "YOUTUBE_CHANNEL_VERIFICATION_FAILED";

export class YoutubeChannelVerificationError extends Error {
  public constructor(
    public readonly code: YoutubeChannelVerificationErrorCode,
    message: string,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = "YoutubeChannelVerificationError";
  }
}

export interface YoutubeChannelVerifier {
  verify(accessToken: string, quotaScope?:YoutubeQuotaScope): Promise<string>;
  verifyByHandle?(accessToken: string, handle: string, quotaScope?: YoutubeQuotaScope): Promise<string>;
}

const GOOGLE_CHANNELS_ENDPOINT = "https://www.googleapis.com/youtube/v3/channels";
const PROVIDER_RESPONSE_MAX_BYTES = 65_536;
const ACCESS_TOKEN_MAX_LENGTH = 8_192;
const CHANNEL_ID_PATTERN = /^UC[A-Za-z0-9_-]{22}$/u;

function failed(retryable=false): YoutubeChannelVerificationError {
  return new YoutubeChannelVerificationError(
    "YOUTUBE_CHANNEL_VERIFICATION_FAILED",
    "YouTube channel verification failed.",
    retryable,
  );
}

function reauthenticationRequired(): YoutubeChannelVerificationError {
  return new YoutubeChannelVerificationError(
    "YOUTUBE_OAUTH_REAUTH_REQUIRED",
    "YouTube OAuth reauthentication is required.",
  );
}

async function readBounded(response: Response): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    size += result.value.byteLength;
    if (size > PROVIDER_RESPONSE_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw failed();
    }
    chunks.push(result.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export class GoogleYoutubeChannelVerifier implements YoutubeChannelVerifier {
  public constructor(private readonly fetchImplementation: typeof fetch = fetch, private readonly quotaMeter?:YoutubeQuotaMeter) {}

  public verify(accessToken: string, quotaScope?: YoutubeQuotaScope): Promise<string> {
    return this.lookup(accessToken, "mine", "true", quotaScope);
  }

  public verifyByHandle(accessToken: string, handle: string, quotaScope?: YoutubeQuotaScope): Promise<string> {
    if (handle.length > 31 || !/^@[\p{L}\p{N}][\p{L}\p{N}_.-]{1,28}[\p{L}\p{N}]$/u.test(handle)) throw failed();
    return this.lookup(accessToken, "forHandle", handle, quotaScope);
  }

  private async lookup(
    accessToken: string, filter: "mine" | "forHandle", value: string, quotaScope?: YoutubeQuotaScope,
  ): Promise<string> {
    try {
      if (
        typeof accessToken !== "string" ||
        accessToken.length === 0 ||
        accessToken.length > ACCESS_TOKEN_MAX_LENGTH ||
        accessToken.trim() !== accessToken ||
        /[\u0000-\u001f\u007f]/u.test(accessToken)
      ) {
        throw failed();
      }
      const url = new URL(GOOGLE_CHANNELS_ENDPOINT);
      url.searchParams.set(filter, value);
      url.searchParams.set("part", "id");
      let response:Response;
      try { response = await observeYoutubeRequest(this.quotaMeter,quotaScope,"channels.list",()=>this.fetchImplementation(url, {
        method: "GET",
        redirect: "error",
        headers: new Headers({ authorization: `Bearer ${accessToken}` }),
        signal: AbortSignal.timeout(10_000),
      })); } catch { throw failed(true); }
      if (response.status === 401) {
        throw reauthenticationRequired();
      }
      if (response.status===403||response.status===429||response.status>=500) throw failed(true);
      if (!response.ok) throw failed();
      let text:string;
      try { text=await readBounded(response); }
      catch(error) { if(error instanceof YoutubeChannelVerificationError)throw error; throw failed(true); }
      const parsed: unknown = JSON.parse(text);
      if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") {
        throw failed();
      }
      const data = parsed as Record<string, unknown>;
      if (data.nextPageToken !== undefined) throw failed();
      const items = data.items;
      if (!Array.isArray(items) || items.length !== 1) throw failed();
      const item: unknown = items[0];
      if (item === null || Array.isArray(item) || typeof item !== "object") {
        throw failed();
      }
      const id = (item as Record<string, unknown>).id;
      if (typeof id !== "string" || !CHANNEL_ID_PATTERN.test(id)) throw failed();
      return id;
    } catch (error: unknown) {
      if (error instanceof YoutubeChannelVerificationError) throw error;
      throw failed();
    }
  }
}
