import { isYoutubeUploadPrivacyStatus } from "@mediapilot/application";
import { observeAuthorizedYoutubeRequest, type YoutubeAuthorizedDataAccess, type YoutubeQuotaMeter } from "@mediapilot/application";
import { StepExecutionError, type YoutubePrivateVideoVerifier } from "@mediapilot/application";

function unavailable(unauthorized=false,classification:"PERMANENT"|"TRANSIENT"="TRANSIENT"): StepExecutionError {
  return new StepExecutionError({code:unauthorized?"YOUTUBE_OAUTH_REAUTH_REQUIRED":"YOUTUBE_PUBLICATION_VERIFICATION_FAILED",classification,
    message:"YouTube private video could not be verified."});
}
export class GoogleYoutubePrivateVideoVerifier implements YoutubePrivateVideoVerifier {
  public constructor(private readonly fetchImplementation: typeof fetch = fetch, private readonly quotaMeter?: YoutubeQuotaMeter,private readonly authorizedData?:YoutubeAuthorizedDataAccess) {}
  public async verify(input: Parameters<YoutubePrivateVideoVerifier["verify"]>[0]) {
    const expected = input.expectedPrivacyStatus ?? "private";
    if (!isYoutubeUploadPrivacyStatus(expected)) throw unavailable(false,"PERMANENT");
    const video=await this.lookup(input,true);
    if(video.privacyStatus!==expected)throw unavailable(false,"PERMANENT");
    return video;
  }
  /** Existence and owning channel proof; visibility changes do not withdraw consent. */
  public async verifyAuthorization(input: Parameters<YoutubePrivateVideoVerifier["verify"]>[0]) { return this.lookup(input,false); }
  private async lookup(input: Parameters<YoutubePrivateVideoVerifier["verify"]>[0],strictPrivateProof:boolean) {
    const invalidProof=()=>unavailable(false,strictPrivateProof?"PERMANENT":"TRANSIENT");
    if (!/^[A-Za-z0-9_-]{11}$/u.test(input.videoId)
      || input.accessToken.length < 1 || input.accessToken.length > 8192
      || /[\u0000-\u0020\u007f]/u.test(input.accessToken)) throw unavailable(false,"PERMANENT");
    let unauthorized=false;
    try {
      const url = new URL("https://www.googleapis.com/youtube/v3/videos");
      url.searchParams.set("part","snippet,status");
      url.searchParams.set("id",input.videoId);
      input.signal.throwIfAborted();
      const response = await observeAuthorizedYoutubeRequest(this.authorizedData,this.quotaMeter,input.quotaScope,"videos.list",(ownershipSignal)=>this.fetchImplementation(url, {
        method:"GET",redirect:"error",headers:{authorization:"Bearer "+input.accessToken},
        signal:AbortSignal.any([input.signal,...(ownershipSignal?[ownershipSignal]:[]),AbortSignal.timeout(30_000)]),
      }));
      if (!response.ok || response.body === null) {
        unauthorized=response.status===401;
        await response.body?.cancel().catch(() => undefined);
        throw unavailable(unauthorized,strictPrivateProof||unauthorized||response.status===404?"PERMANENT":"TRANSIENT");
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const item = await reader.read();
          if (item.done) break;
          length += item.value.length;
          if (length > 65536) throw invalidProof();
          chunks.push(item.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (body === null || typeof body !== "object" || !("items" in body) || !Array.isArray(body.items)) throw invalidProof();
      if(body.items.length===0)throw unavailable(false,"PERMANENT");
      if(body.items.length!==1)throw invalidProof();
      const video = body.items[0] as unknown;
      if (video === null || typeof video !== "object" || !("id" in video) || video.id !== input.videoId
        || !("snippet" in video) || video.snippet === null || typeof video.snippet !== "object"
        || !("channelId" in video.snippet) || typeof video.snippet.channelId !== "string"
        || !/^UC[A-Za-z0-9_-]{22}$/u.test(video.snippet.channelId)
        || !("status" in video) || video.status === null || typeof video.status !== "object"
        || !("privacyStatus" in video.status) || !["private","public","unlisted"].includes(String(video.status.privacyStatus))) throw invalidProof();
      if (strictPrivateProof && "containsSyntheticMedia" in video.status && typeof video.status.containsSyntheticMedia !== "boolean") {
        throw invalidProof();
      }
      const metadata = input.expectedMetadata;
      if (metadata !== undefined && (!("title" in video.snippet) || video.snippet.title !== metadata.title
        || !("description" in video.snippet) || video.snippet.description !== metadata.description)) throw invalidProof();
      return {...(metadata === undefined ? {} : {title:metadata.title,description:metadata.description}),
        videoId:input.videoId,channelId:video.snippet.channelId,privacyStatus:video.status.privacyStatus as "private"|"public"|"unlisted",
        containsSyntheticMedia:"containsSyntheticMedia" in video.status&&typeof video.status.containsSyntheticMedia==="boolean"?video.status.containsSyntheticMedia:null};
    } catch(error) { if(error instanceof StepExecutionError)throw error;throw unavailable(unauthorized,strictPrivateProof?"PERMANENT":"TRANSIENT"); }
  }
}
