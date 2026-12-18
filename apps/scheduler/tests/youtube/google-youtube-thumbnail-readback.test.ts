import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Resvg } from "@resvg/resvg-js";
import { GoogleYoutubeVideoDetailsProvider } from "../../src/youtube/google-youtube-video-details-provider.js";

const approved = await readFile(new URL("./readback-visual-equivalence.png",import.meta.url));
const jpeg = await readFile(new URL("./readback-visual-equivalence.jpg",import.meta.url));
const jpeg420 = await readFile(new URL("./readback-visual-equivalence-420.jpg",import.meta.url));
const url="https://i.ytimg.com/vi/abc123_DEF-/maxresdefault.jpg";
const input={accessToken:"synthetic-secret-token",videoId:"abc123_DEF-",png:approved,urls:[url],signal:new AbortController().signal};
const failure=(error:unknown)=>error instanceof Error&&"code" in error&&error.code==="YOUTUBE_THUMBNAIL_VERIFICATION_FAILED"&&!error.message.includes(input.accessToken);
function solid(fill:string,width=1280,height=720):Buffer{return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${fill}"/></svg>`,{font:{loadSystemFonts:false}}).render().asPng();}

test("thumbnail readback independently decodes exact PNG and JPEG transcoding without CDN credentials",async()=>{
  for(const [bytes,mime]of [[approved,"image/png"],[jpeg,"image/jpeg"],[jpeg420,"image/jpeg"]]as const){
    const calls:{url:string;init:RequestInit|undefined}[]=[];
    const provider=new GoogleYoutubeVideoDetailsProvider((async(remote,init)=>{calls.push({url:String(remote),init});return new Response(bytes,{headers:{"content-type":mime}});})as typeof fetch);
    await provider.verifyThumbnail(input);assert.equal(calls.length,1);assert.equal(calls[0]?.url,url);
    const request=calls[0]?.init;assert.equal(request?.method,"GET");assert.equal(request?.redirect,"error");assert.equal(request?.credentials,"omit");assert.equal(request?.cache,"no-store");assert.equal(new Headers(request?.headers).has("authorization"),false);
  }
});

test("a URL reused for an old image or a small localized edit cannot confirm the selected thumbnail",async()=>{
  const edit=new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><image width="1280" height="720" href="data:image/png;base64,${approved.toString("base64")}"/><rect x="100" y="120" width="25" height="50" fill="#ffffff"/></svg>`,{font:{loadSystemFonts:false}}).render().asPng();
  for(const bytes of [solid("#44aa55"),solid("#102030"),edit]){
    let calls=0;const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{calls++;return new Response(Buffer.from(bytes),{headers:{"content-type":"image/png"}});})as typeof fetch);
    await assert.rejects(provider.verifyThumbnail(input),failure);assert.equal(calls,1);
  }
});

test("thumbnail readback fails closed on malformed, resized, oversized, mislabeled, unavailable and cancelled images",async()=>{
  for(const response of [
    new Response("secret malformed",{headers:{"content-type":"image/jpeg"}}),
    new Response(Buffer.from(solid("#102030",640,360)),{headers:{"content-type":"image/png"}}),
    new Response(new Uint8Array(2*1024*1024+1),{headers:{"content-type":"image/png"}}),
    new Response(approved,{headers:{"content-type":"text/html"}}),
    new Response(approved,{headers:{"content-type":"image/jpeg"}}),
    new Response("secret",{status:503}),
  ])await assert.rejects(new GoogleYoutubeVideoDetailsProvider((async()=>response)as typeof fetch).verifyThumbnail(input),failure);
  const controller=new AbortController();controller.abort();let calls=0;
  const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{calls++;throw new Error(input.accessToken);})as typeof fetch);
  await assert.rejects(provider.verifyThumbnail({...input,signal:controller.signal}),failure);assert.equal(calls,0);
  await assert.rejects(provider.verifyThumbnail(input),failure);assert.equal(calls,1);
});

test("thumbnail verification reads at most each distinct observed candidate once and cancels aborted bodies",async()=>{
  let calls=0;const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{calls++;return new Response(calls===1?Buffer.from(solid("#102030",640,360)):approved,{headers:{"content-type":"image/png"}});})as typeof fetch);
  await provider.verifyThumbnail({...input,urls:[url.replace("maxresdefault","hqdefault"),url]});assert.equal(calls,2);
  const controller=new AbortController();let cancelled=false;
  const aborted=new GoogleYoutubeVideoDetailsProvider((async()=>{controller.abort();return new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{"content-type":"image/png"}});})as typeof fetch);
  await assert.rejects(aborted.verifyThumbnail({...input,signal:controller.signal}),failure);assert.equal(cancelled,true);
});

test("thumbnail readback validates every candidate URL before dispatch and bounds candidate count",async()=>{
  let calls=0;const provider=new GoogleYoutubeVideoDetailsProvider((async()=>{calls++;return new Response(approved,{headers:{"content-type":"image/png"}});})as typeof fetch);
  for(const urls of [[],Array(6).fill(url),[url,"https://evil.example/image.png"],["http://i.ytimg.com/image.png"],["https://secret@i.ytimg.com/x"],["https://i.ytimg.com:444/x"],["https://i.ytimg.com/x#fragment"]])await assert.rejects(provider.verifyThumbnail({...input,urls}),failure);
  assert.equal(calls,0);
});
