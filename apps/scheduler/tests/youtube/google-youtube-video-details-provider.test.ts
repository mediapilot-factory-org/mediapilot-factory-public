import assert from "node:assert/strict";
import test from "node:test";
import { GoogleYoutubeVideoDetailsProvider } from "../../src/youtube/google-youtube-video-details-provider.js";

const videoId = "abc123_DEF-";
const channelId = "UC" + "a".repeat(22);
const command = { accessToken: "synthetic-secret-token", videoId, signal: new AbortController().signal };
const thumbnail = { url: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`, width:1280, height:720 };
const snippet = { channelId, title:"Original", description:"Description", tags:["tag"], categoryId:"22", defaultLanguage:"fr", defaultAudioLanguage:"fr", thumbnails:{maxres:thumbnail} };
const remote = { id:videoId, etag:'"etag-one"', snippet, status:{privacyStatus:"private",containsSyntheticMedia:false} };
const metadata = { title:"Approved", description:"Final\n00:00 Introduction", tags:["approved"], chapters:[{startSeconds:0,title:"Introduction"}], categoryId:null };
const fetchFor = (body:unknown) => (async()=>Response.json(body)) as typeof fetch;
const code = (expected:string) => (error:unknown) => error instanceof Error && "code" in error && error.code===expected && !error.message.includes(command.accessToken);
function png(): Uint8Array {
  const bytes=Buffer.alloc(45); Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes); bytes.writeUInt32BE(13,8); bytes.write("IHDR",12); bytes.writeUInt32BE(1280,16); bytes.writeUInt32BE(720,20); bytes[24]=8; bytes[25]=6; bytes.write("IEND",37); return bytes;
}

test("details GET reads exactly one private video and projects safe snippet fields",async()=>{
  const provider=new GoogleYoutubeVideoDetailsProvider((async(url,init)=>{
    const parsed=new URL(String(url)); assert.equal(parsed.origin,"https://www.googleapis.com");
    assert.equal(parsed.pathname,"/youtube/v3/videos"); assert.equal(parsed.searchParams.get("id"),videoId);
    assert.equal(parsed.searchParams.get("part"),"snippet,status"); assert.equal(init?.method,"GET"); assert.equal(init?.redirect,"error");
    return Response.json({items:[remote]});
  }) as typeof fetch);
  assert.deepEqual(await provider.read(command),{videoId,channelId,privacyStatus:"private",containsSyntheticMedia:false,etag:remote.etag,snippet:{title:snippet.title,description:snippet.description,tags:snippet.tags,categoryId:"22",defaultLanguage:"fr",defaultAudioLanguage:"fr"},thumbnailUrls:[thumbnail.url]});
});

test("metadata PUT preserves current category and language fields with optimistic If-Match and snippet only",async()=>{
  const video=await new GoogleYoutubeVideoDetailsProvider(fetchFor({items:[remote]})).read(command);
  const provider=new GoogleYoutubeVideoDetailsProvider((async(url,init)=>{
    const parsed=new URL(String(url)); assert.equal(parsed.pathname,"/youtube/v3/videos"); assert.equal(parsed.search,"?part=snippet");
    assert.equal(init?.method,"PUT"); assert.equal(init?.redirect,"error"); assert.equal(new Headers(init?.headers).get("if-match"),remote.etag);
    const body=JSON.parse(String(init?.body)); assert.deepEqual(body,{id:videoId,snippet:{title:metadata.title,description:metadata.description,tags:metadata.tags,categoryId:"22",defaultLanguage:"fr",defaultAudioLanguage:"fr"}});
    assert.doesNotMatch(JSON.stringify(body),/privacyStatus|publishAt|status/); return Response.json({id:videoId});
  }) as typeof fetch);
  await provider.updateMetadata({...command,video,metadata});
});

test("thumbnail upload transmits exact bounded PNG and parses receipt URLs",async()=>{
  const bytes=png();
  const provider=new GoogleYoutubeVideoDetailsProvider((async(url,init)=>{
    const parsed=new URL(String(url)); assert.equal(parsed.pathname,"/upload/youtube/v3/thumbnails/set");
    assert.equal(parsed.searchParams.get("videoId"),videoId); assert.equal(parsed.searchParams.get("uploadType"),"media");
    assert.equal(init?.method,"POST"); assert.equal(init?.redirect,"error"); assert.equal(new Headers(init?.headers).get("content-type"),"image/png");
    assert.deepEqual(init?.body,bytes); return Response.json({items:[{maxres:thumbnail}]});
  }) as typeof fetch);
  assert.deepEqual(await provider.setThumbnail({...command,png:bytes}),{urls:[thumbnail.url]});
});

test("thumbnail response dimensions may be omitted while supplied dimensions remain validated",async()=>{
  const optional={url:thumbnail.url};
  const read=await new GoogleYoutubeVideoDetailsProvider(fetchFor({items:[{...remote,snippet:{...snippet,thumbnails:{maxres:optional}}}]})).read(command);
  assert.deepEqual(read.thumbnailUrls,[thumbnail.url]);
  assert.deepEqual(await new GoogleYoutubeVideoDetailsProvider(fetchFor({items:[{maxres:optional}]})).setThumbnail({...command,png:png()}),{urls:[thumbnail.url]});
});

test("details rejects missing, duplicate, wrong, non-private and malformed provider identity",async()=>{
  for(const body of [null,{items:[]},{items:[remote,remote]}, {items:[{...remote,id:"wrong"}]},
    {items:[{...remote,status:{privacyStatus:"public"}}]}, {items:[{...remote,status:{privacyStatus:"unlisted"}}]},
    {items:[{...remote,etag:"\r\nunsafe"}]}, {items:[{...remote,snippet:{...snippet,channelId:"bad"}}]},
    {items:[{...remote,snippet:{...snippet,categoryId:null}}]}, {items:[{...remote,snippet:{...snippet,tags:"oops"}}]},
    {items:[{...remote,snippet:{...snippet,thumbnails:{maxres:{...thumbnail,url:"https://evil.example/x"}}}}]},
  ]) await assert.rejects(new GoogleYoutubeVideoDetailsProvider(fetchFor(body)).read(command),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));
});

test("all API statuses and transport faults produce stable redacted errors without retries",async()=>{
  for(const [status,expected] of [[401,"YOUTUBE_OAUTH_REAUTH_REQUIRED"],[403,"YOUTUBE_DETAILS_FORBIDDEN"],[404,"YOUTUBE_DETAILS_NOT_FOUND"],[412,"YOUTUBE_DETAILS_CONFLICT"],[429,"YOUTUBE_DETAILS_RATE_LIMIT"],[500,"YOUTUBE_DETAILS_RESULT_UNKNOWN"],[503,"YOUTUBE_DETAILS_RESULT_UNKNOWN"],[400,"YOUTUBE_DETAILS_FAILED"]] as const){
    let calls=0; const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{calls++;return new Response(command.accessToken,{status});}) as typeof fetch);
    await assert.rejects(provider.read(command),code(expected)); assert.equal(calls,1);
  }
  for(const implementation of [(async()=>{throw new Error(command.accessToken);}) as typeof fetch,(async()=>new Response("x".repeat(65537))) as typeof fetch,(async()=>new Response("{malformed")) as typeof fetch])
    await assert.rejects(new GoogleYoutubeVideoDetailsProvider(implementation).read(command),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));
});

test("invalid IDs, credentials, unsafe receipts and invalid PNG fail closed",async()=>{
  const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{assert.fail("must not dispatch");}) as typeof fetch);
  for(const bad of ["bad","../abc123_DEF-","abc123_DEF-\n"]) await assert.rejects(provider.read({...command,videoId:bad}),code("YOUTUBE_DETAILS_INVALID"));
  for(const token of ["","token with spaces","token\r\n", "x".repeat(8193)]) await assert.rejects(provider.read({...command,accessToken:token}),code("YOUTUBE_DETAILS_INVALID"));
  for(const bytes of [new Uint8Array(),new Uint8Array(2*1024*1024+1),Buffer.from("<svg>"),(()=>{const b=png();Buffer.from(b.buffer,b.byteOffset,b.byteLength).writeUInt32BE(1,16);return b;})()])
    await assert.rejects(provider.setThumbnail({...command,png:bytes}),code("YOUTUBE_DETAILS_INVALID"));
  for(const url of ["http://i.ytimg.com/x","https://i.ytimg.com.evil.example/x","https://user:secret@i.ytimg.com/x","https://i.ytimg.com:444/x","https://i.ytimg.com/x#fragment"])
    await assert.rejects(new GoogleYoutubeVideoDetailsProvider(fetchFor({items:[{maxres:{...thumbnail,url}}]})).setThumbnail({...command,png:png()}),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));
});

test("an already cancelled operation dispatches no request",async()=>{
  const controller=new AbortController();controller.abort();
  let calls=0;const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{calls++;return Response.json({items:[remote]});}) as typeof fetch);
  await assert.rejects(provider.read({...command,signal:controller.signal}),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));
  assert.equal(calls,0);
});

test("metadata uses an explicit approved category and supports absent remote language fields",async()=>{
  const {defaultLanguage:_language,defaultAudioLanguage:_audioLanguage,...withoutLanguages}=snippet;
  const video=await new GoogleYoutubeVideoDetailsProvider(fetchFor({items:[{...remote,etag:"opaqueHash_123",snippet:withoutLanguages}]})).read(command);
  const provider=new GoogleYoutubeVideoDetailsProvider((async(_url,init)=>{
    const body=JSON.parse(String(init?.body));assert.equal(body.snippet.categoryId,"28");
    assert.equal("defaultLanguage" in body.snippet,false);assert.equal("defaultAudioLanguage" in body.snippet,false);
    assert.equal(new Headers(init?.headers).get("if-match"),"opaqueHash_123");return Response.json({id:videoId});
  }) as typeof fetch);
  await provider.updateMetadata({...command,video,metadata:{...metadata,title:"é".repeat(100),categoryId:"28"}});
  await assert.rejects(new GoogleYoutubeVideoDetailsProvider(fetchFor({items:[{...remote,snippet:{...snippet,futureMutableProperty:"must-preserve"}}]})).read(command),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));
});

test("mutation uncertainty and unsafe or empty thumbnail receipts do not trigger retries",async()=>{
  const video=await new GoogleYoutubeVideoDetailsProvider(fetchFor({items:[remote]})).read(command);
  let calls=0;const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{calls++;throw new Error(command.accessToken);}) as typeof fetch);
  await assert.rejects(provider.updateMetadata({...command,video,metadata}),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));
  await assert.rejects(provider.setThumbnail({...command,png:png()}),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));assert.equal(calls,2);
  for(const body of [{items:[]},{items:[{}]},{items:[{maxres:{...thumbnail,width:0}}]},{items:[{maxres:{...thumbnail,height:null}}]},{items:[{maxres:thumbnail},{maxres:thumbnail}]}])
    await assert.rejects(new GoogleYoutubeVideoDetailsProvider(fetchFor(body)).setThumbnail({...command,png:png()}),code("YOUTUBE_DETAILS_RESULT_UNKNOWN"));
});
