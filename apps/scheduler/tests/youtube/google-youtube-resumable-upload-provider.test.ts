import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { YoutubeResumableUploadProviderError } from "@mediapilot/application";

import { GoogleYoutubeResumableUploadProvider } from "../../src/youtube/google-youtube-resumable-upload-provider.js";

const accessToken = "synthetic-access-token-provider-sentinel";
const sessionUri = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=session-secret";
const totalBytes = 10_000_000;
const chunkLength = 256 * 1024;
const signal = new AbortController().signal;

test("initializes the exact private-only resumable endpoint with minimal metadata", async () => {
  let observed: Readonly<{ url: string; init: RequestInit }> | null = null;
  const provider = new GoogleYoutubeResumableUploadProvider(async (input, init) => {
    observed = { url: String(input), init: init ?? {} };
    return new Response(null, { status: 200, headers: { location: sessionUri } });
  });

  assert.deepEqual(await provider.initialize({description:"",
    accessToken,
    title: "Titre approuvé",
    privacyStatus: "private", containsSyntheticMedia:false,
    totalBytes,
    signal,
  }), { kind: "ACTIVE", sessionUri });
  const request = observed as Readonly<{ url: string; init: RequestInit }> | null;
  assert.ok(request);
  assert.equal(request.url, "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status");
  assert.equal(request.init.method, "POST");
  const headers = new Headers(request.init.headers);
  assert.equal(headers.get("authorization"), `Bearer ${accessToken}`);
  assert.equal(headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(headers.get("x-upload-content-length"), String(totalBytes));
  assert.equal(headers.get("x-upload-content-type"), "video/mp4");
  assert.deepEqual(JSON.parse(String(request.init.body)), {
    snippet: { title: "Titre approuvé", description:"" },
    status: { privacyStatus: "private", containsSyntheticMedia:false },
  });
});

test("fails initialization closed without leaking provider data", async () => {
  for (const response of [
    new Response("provider-secret-body", { status: 200 }),
    new Response("provider-secret-body", { status: 503 }),
  ]) {
    const provider = new GoogleYoutubeResumableUploadProvider(async () => response);
    await assert.rejects(
      provider.initialize({description:"", accessToken, title: "Titre", privacyStatus: "private", containsSyntheticMedia:false, totalBytes, signal }),
      (error: unknown) => {
        assert.ok(error instanceof YoutubeResumableUploadProviderError);
        assert.equal(error.resultUnknown, true);
        const serialized = JSON.stringify({ name: error.name, message: error.message, code: error.code });
        assert.equal(serialized.includes(accessToken), false);
        assert.equal(serialized.includes("provider-secret-body"), false);
        assert.equal(serialized.includes(sessionUri), false);
        return true;
      },
    );
  }
});

test("parses strict 308 probes including an absent Range", async () => {
  const responses = [
    new Response(null, { status: 308, headers: { range: "bytes=0-8388607" } }),
    new Response(null, { status: 308 }),
  ];
  const provider = new GoogleYoutubeResumableUploadProvider(async (_input, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(init?.method, "PUT");
    assert.equal(headers.get("content-length"), "0");
    assert.equal(headers.get("content-range"), `bytes */${totalBytes}`);
    return responses.shift()!;
  });

  assert.deepEqual(await provider.probe({ accessToken, sessionUri, totalBytes, signal }), { kind: "INCOMPLETE", nextByteOffset: 8 * 1024 * 1024 });
  assert.deepEqual(await provider.probe({ accessToken, sessionUri, totalBytes, signal }), { kind: "INCOMPLETE", nextByteOffset: 0 });
});

test("rejects malformed or incoherent probe ranges and maps 404/410 to expiry", async () => {
  for (const range of ["bytes=1-2", "bytes=0-nope", `bytes=0-${totalBytes}`]) {
    const provider = new GoogleYoutubeResumableUploadProvider(async () => new Response(null, { status: 308, headers: { range } }));
    await assert.rejects(
      provider.probe({ accessToken, sessionUri, totalBytes, signal }),
      (error: unknown) => error instanceof YoutubeResumableUploadProviderError && error.resultUnknown,
    );
  }
  for (const status of [404, 410]) {
    const provider = new GoogleYoutubeResumableUploadProvider(async () => new Response(null, { status }));
    assert.deepEqual(await provider.probe({ accessToken, sessionUri, totalBytes, signal }), { kind: "EXPIRED" });
  }
});

test("sends exact chunk headers and validates the final video id", async () => {
  let observedHeaders = new Headers();
  let observedBody: unknown;
  const provider = new GoogleYoutubeResumableUploadProvider(async (_input, init) => {
    observedHeaders = new Headers(init?.headers);
    observedBody = init?.body;
    return new Response(JSON.stringify({ id: "abc123_DEF-" }), { status: 201, headers: { "content-type": "application/json" } });
  });
  const result = await provider.uploadChunk({
    accessToken,
    sessionUri,
    totalBytes,
    startByte: 0,
    endByte: chunkLength - 1,
    contentLength: chunkLength,
    body: Readable.from([Buffer.from("stream-fragment")]),
    signal,
  });

  assert.deepEqual(result, { kind: "COMPLETED", videoId: "abc123_DEF-" });
  assert.equal(observedHeaders.get("content-length"), String(chunkLength));
  assert.equal(observedHeaders.get("content-range"), `bytes 0-${chunkLength - 1}/${totalBytes}`);
  assert.equal(observedHeaders.get("content-type"), "video/mp4");
  assert.ok(observedBody instanceof Readable);
});

test("classifies only bounded safe statuses as retryable and 401/403 as reauth", async () => {
  for (const status of [500, 502, 503, 504]) {
    const provider = new GoogleYoutubeResumableUploadProvider(async () => new Response(null, { status }));
    await assert.rejects(
      provider.uploadChunk({ accessToken, sessionUri, totalBytes, startByte: 0, endByte: chunkLength - 1, contentLength: chunkLength, body: Readable.from(["x"]), signal }),
      (error: unknown) => error instanceof YoutubeResumableUploadProviderError && error.retryable && error.resultUnknown,
    );
  }
  for (const status of [401, 403]) {
    const provider = new GoogleYoutubeResumableUploadProvider(async () => new Response(null, { status }));
    await assert.rejects(
      provider.probe({ accessToken, sessionUri, totalBytes, signal }),
      (error: unknown) => error instanceof YoutubeResumableUploadProviderError && error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED",
    );
  }
});

test("treats network and malformed final responses as unknown without secrets", async () => {
  const errors: unknown[] = [];
  const providers = [
    new GoogleYoutubeResumableUploadProvider(async () => { throw new Error(`network ${accessToken} ${sessionUri}`); }),
    new GoogleYoutubeResumableUploadProvider(async () => new Response("provider-body-sentinel", { status: 201 })),
  ];
  for (const provider of providers) {
    try {
      await provider.uploadChunk({ accessToken, sessionUri, totalBytes, startByte: 0, endByte: chunkLength - 1, contentLength: chunkLength, body: Readable.from(["x"]), signal });
    } catch (error) {
      errors.push(error);
    }
  }
  assert.equal(errors.length, 2);
  for (const error of errors) {
    assert.ok(error instanceof YoutubeResumableUploadProviderError);
    assert.equal(error.resultUnknown, true);
    assert.equal(error.message.includes(accessToken), false);
    assert.equal(error.message.includes(sessionUri), false);
    assert.equal(error.message.includes("provider-body-sentinel"), false);
  }
});

test("401 proves rejected credentials; quota/permission 403 remains blocked without revoking credentials",async()=>{
 for(const status of [401,403]){
  const provider=new GoogleYoutubeResumableUploadProvider(async()=>new Response("synthetic-body",{status}));
  await assert.rejects(provider.initialize({description:"",accessToken:"synthetic-access",title:"Synthetic title",totalBytes:10,privacyStatus:"private",containsSyntheticMedia:false,signal:new AbortController().signal}),
   (error:unknown)=>error instanceof YoutubeResumableUploadProviderError&&error.code==="YOUTUBE_OAUTH_REAUTH_REQUIRED"
    &&error.credentialRejected===(status===401));
 }
});

test("401/403 credential evidence survives probe and chunk HTTP boundaries",async()=>{
 for(const status of [401,403])for(const method of ["probe","chunk"] as const){
  const provider=new GoogleYoutubeResumableUploadProvider(async()=>new Response("synthetic-body",{status}));
  const attempt=method==="probe"?provider.probe({accessToken,sessionUri,totalBytes,signal}):
   provider.uploadChunk({accessToken,sessionUri,totalBytes,startByte:0,endByte:chunkLength-1,contentLength:chunkLength,body:Readable.from([Buffer.alloc(chunkLength)]),signal});
  await assert.rejects(attempt,(error:unknown)=>error instanceof YoutubeResumableUploadProviderError
   &&error.code==="YOUTUBE_OAUTH_REAUTH_REQUIRED"&&error.credentialRejected===(status===401));
 }
});

test("G04 transmits the explicit approved disclosure with strictly private insertion",async()=>{
 for(const containsSyntheticMedia of [true,false]){
  let body:unknown;
  const provider=new GoogleYoutubeResumableUploadProvider(async(_url,init)=>{
   body=JSON.parse(String(init?.body));return new Response(null,{status:200,headers:{location:sessionUri}});
  });
  await provider.initialize({description:"",accessToken,title:"Approved disclosure",privacyStatus:"private",totalBytes,signal,
   containsSyntheticMedia} as Parameters<GoogleYoutubeResumableUploadProvider["initialize"]>[0]);
  assert.deepEqual(body,{snippet:{title:"Approved disclosure",description:""},status:{privacyStatus:"private",containsSyntheticMedia}});
 }
});

test("G05 sends the exact approved UTF-8 description at resumable initialization", async () => {
  let body: unknown;
  const provider = new GoogleYoutubeResumableUploadProvider(async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return new Response(null, { status: 200, headers: { location: sessionUri } });
  });
  const input = {
    accessToken, title: "Titre explicitement approuvé", description: "Description validée — émoji 🎬",
    privacyStatus: "private" as const, containsSyntheticMedia: false, totalBytes, signal,
  };
  await provider.initialize(input);
  assert.deepEqual(body, {
    snippet: { title: input.title, description: input.description },
    status: { privacyStatus: "private", containsSyntheticMedia: false },
  });
});

test("G05 initial request keeps each explicit visibility and approved description",async()=>{
  for(const privacyStatus of ["private","unlisted","public"] as const){
    let captured:unknown;
    const provider=new GoogleYoutubeResumableUploadProvider(async(_url,init)=>{
      captured=JSON.parse(String(init?.body));return new Response(null,{status:200,headers:{location:sessionUri}});
    });
    await provider.initialize({accessToken,title:"🎬".repeat(100),description:"é".repeat(2500),privacyStatus,containsSyntheticMedia:true,totalBytes,signal});
    assert.deepEqual(captured,{snippet:{title:"🎬".repeat(100),description:"é".repeat(2500)},status:{privacyStatus,containsSyntheticMedia:true}});
  }
});
test("G05 invalid title description or absent visibility fails before any simulated HTTP",async()=>{
  let calls=0;
  const provider=new GoogleYoutubeResumableUploadProvider(async()=>{calls++;throw Error("must not call");});
  const valid={accessToken,title:"Approved",description:"Description",privacyStatus:"private" as const,containsSyntheticMedia:false,totalBytes,signal};
  for(const changed of [
    {title:"x".repeat(101)},{title:"<Title>"},{description:"é".repeat(2500)+"x"},
    {description:"<Description>"},{privacyStatus:undefined},{privacyStatus:"unknown"},
    {privacyStatus:"public",description:undefined},
  ]){
    await assert.rejects(provider.initialize({...valid,...changed} as unknown as Parameters<typeof provider.initialize>[0]));
  }
  assert.equal(calls,0);
});
