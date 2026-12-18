import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { Readable } from "node:stream";
import test from "node:test";
import { canonicalThumbnailAuthorityV1, composeThumbnailVariantsV1, officialThumbnailSelectionPolicyV1, officialThumbnailTemplateV1, selectThumbnailV1 } from "@mediapilot/domain";
import { thumbnailObjectKeyV1, type ObjectStorageObject, type ProductionObjectStorage, type YoutubeVideoDetailsAuthority } from "@mediapilot/application";
import { Resvg } from "@resvg/resvg-js";
import { thumbnailRequest } from "../../../../packages/domain/tests/thumbnail-fixture.js";
import { ProductionSelectedThumbnailPng } from "../../src/youtube/production-selected-thumbnail-png.js";

const fontPath=process.env.YOUTUBE_THUMBNAIL_FONT_PATH ?? "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
function authority(transformSvg?: (svg:string)=>string) {
  const variants=composeThumbnailVariantsV1({schemaVersion:"thumbnail-request.v1",workspaceId:"workspace-thumbnail",channelProfileId:"channel-thumbnail",template:officialThumbnailTemplateV1,title:"UNE HISTOIRE CLAIRE",foreground:"#ffffff",background:"#102030",visual:{mode:"TEMPLATE_ONLY",useContext:{platform:"YOUTUBE",territory:"EU",transformations:["CROP"],attributionApplied:true}}}).map((variant)=>{
    if(variant.variantId!=="thumbnail-b"||!transformSvg)return variant;
    const svg=transformSvg(variant.svg);const {contentHash:_contentHash,...payload}=variant;
    const changed={...payload,svg,svgSha256:createHash("sha256").update(svg).digest("hex"),svgBytes:Buffer.byteLength(svg)};
    return {...changed,contentHash:createHash("sha256").update(canonicalThumbnailAuthorityV1(changed)).digest("hex")};
  });
  const selection=selectThumbnailV1({schemaVersion:"thumbnail-selection-request.v1",workspaceId:"workspace-thumbnail",channelProfileId:"channel-thumbnail",candidates:variants,selectedVariantId:"thumbnail-b",reasonCode:"HUMAN_VALIDATED",explanation:"Approved exact variant",policy:officialThumbnailSelectionPolicyV1});
  const variant=variants[1]!;
  return {workspaceId:"workspace-thumbnail",channelProfileId:"channel-thumbnail",productionRunId:"production-thumbnail",thumbnail:{selection,variant,objectKey:thumbnailObjectKeyV1("workspace-thumbnail","channel-thumbnail",variant)}} as YoutubeVideoDetailsAuthority;
}
function storageFor(input:YoutubeVideoDetailsAuthority) {
  const objects=new Map<string,{object:ObjectStorageObject;bytes:Uint8Array}>(); let writes=0; let uncertain=false;
  const variant=input.thumbnail.variant;
  const bytes=Buffer.from(variant.svg);
  objects.set(input.thumbnail.objectKey,{object:{objectKey:input.thumbnail.objectKey,mimeType:"image/svg+xml",sizeBytes:bytes.length,sha256:variant.svgSha256,metadata:{"artifact-id":"thumbnail-variant-v1","generation-key":variant.variantIdentity,sha256:variant.svgSha256}},bytes});
  const storage:ProductionObjectStorage={
    async head(key){const item=objects.get(key);return item?{exists:true,object:item.object}:{exists:false};},
    async download(key){const item=objects.get(key);assert.ok(item);return Readable.from([item.bytes]);},
    async putIfAbsent(request){writes++;const chunks:Buffer[]=[];for await(const chunk of request.body)chunks.push(Buffer.from(chunk));const bytes=Buffer.concat(chunks);const existing=objects.get(request.objectKey);if(existing)return{outcome:"ALREADY_EXISTS",object:existing.object};const object={objectKey:request.objectKey,mimeType:request.mimeType,sizeBytes:request.sizeBytes,sha256:request.sha256,metadata:request.metadata};objects.set(request.objectKey,{object,bytes});if(uncertain)throw new Error("opaque secret storage detail");return{outcome:"CREATED",object};},
    async verifyObject(){assert.fail("explicit HEAD/GET verification expected");},async delete(){assert.fail("immutable objects cannot be deleted");},
  };
  return{storage,objects,writes:()=>writes,setUncertain:()=>{uncertain=true;}};
}
const signal=new AbortController().signal;
test("selected PNG refuses absent physical SVG, mismatching authority, bytes and font without creating output",async()=>{
  const input=authority();
  for(const change of ["absent","physical","selection","key","font"]){
    const fake=storageFor(input);const selected=change==="selection"?{...input,thumbnail:{...input.thumbnail,selection:{...input.thumbnail.selection,selectedSvgSha256:"0".repeat(64)}}}:change==="key"?{...input,thumbnail:{...input.thumbnail,objectKey:"workspaces/other/thumbnail.svg"}}:input;
    if(change==="absent")fake.objects.clear();
    if(change==="physical")fake.objects.get(input.thumbnail.objectKey)!.bytes=Buffer.from("tampered");
    const media=new ProductionSelectedThumbnailPng(fake.storage,{fontPath:"missing-pinned-font.ttf"});
    await assert.rejects(media.materialize({authority:selected,signal}));assert.equal(fake.writes(),0);
  }
});

test("selected immutable SVG rejects external resources, injected styles and alternate fonts before rasterization",async()=>{
  for(const transform of [
    (svg:string)=>svg.replace("</svg>",'<image href="file:///secret.png"/></svg>'),
    (svg:string)=>svg.replace("</svg>",'<image href="https://external.example/image.png"/></svg>'),
    (svg:string)=>svg.replace("</svg>",'<image href="data:image/svg+xml;base64,PHN2Zy8+"/></svg>'),
    (svg:string)=>svg.replace("<text ",'<text style="font-family:Other" '),
    (svg:string)=>svg.replace('font-family="DejaVu Sans" font-size','font-family="Other" font-size'),
    (svg:string)=>svg.replace("</svg>",'<script>secret()</script></svg>'),
  ]){
    const input=authority(transform);const fake=storageFor(input);const media=new ProductionSelectedThumbnailPng(fake.storage,{fontPath:"missing-pinned-font.ttf"});
    await assert.rejects(media.materialize({authority:input,signal}),(error:unknown)=>error instanceof Error&&"code" in error&&error.code==="YOUTUBE_THUMBNAIL_MEDIA_INVALID");assert.equal(fake.writes(),0);
  }
});

test("the exact selected candidate content hash also binds its original provenance",async()=>{
  const input=authority();const original=input.thumbnail.variant;const {contentHash:_hash,...payload}=original;
  const changed={...payload,provenance:{...payload.provenance,useContext:{...payload.provenance.useContext,territory:"US"}}};
  const variant={...changed,contentHash:createHash("sha256").update(canonicalThumbnailAuthorityV1(changed)).digest("hex")};
  const selected={...input,thumbnail:{...input.thumbnail,variant}};const fake=storageFor(selected);
  const media=new ProductionSelectedThumbnailPng(fake.storage,{fontPath:"missing-pinned-font.ttf"});
  await assert.rejects(media.materialize({authority:selected,signal}),(error:unknown)=>error instanceof Error&&"code" in error&&error.code==="YOUTUBE_THUMBNAIL_MEDIA_INVALID");
});

test("real selected SVG raster is deterministic 1280x720 PNG, immutable and reconciles lost acknowledgement",{skip:!existsSync(fontPath)&&process.env.MEDIAPILOT_YOUTUBE_RASTER_TESTS!=="1"},async()=>{
  const input=authority();const fake=storageFor(input);fake.setUncertain();
  const media=new ProductionSelectedThumbnailPng(fake.storage,{fontPath});
  const first=await media.materialize({authority:input,signal});const replay=await media.materialize({authority:input,signal});
  assert.deepEqual(first,replay);assert.equal(first.sourceSha256,input.thumbnail.selection.selectedSvgSha256);
  assert.equal(first.sha256,createHash("sha256").update(first.bytes).digest("hex"));
  assert.equal(Buffer.from(first.bytes).readUInt32BE(16),1280);assert.equal(Buffer.from(first.bytes).readUInt32BE(20),720);
  assert.equal(fake.writes(),1);const png=[...fake.objects.values()].find((item)=>item.object.mimeType==="image/png");assert.ok(png);
  assert.ok(png.object.objectKey.startsWith("workspaces/workspace-thumbnail/channels/channel-thumbnail/productions/production-thumbnail/"));
  png.bytes=Uint8Array.from(png.bytes);png.bytes[40]=png.bytes[40]! ^ 1;
  await assert.rejects(media.materialize({authority:input,signal}));assert.equal(fake.writes(),1);
});

test("all three photo-backed titles keep an opaque navy contrast band at full and mobile sizes",{skip:!existsSync(fontPath)&&process.env.MEDIAPILOT_YOUTUBE_RASTER_TESTS!=="1"},async()=>{
  const whitePhoto=new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="#ffffff"/></svg>').render().asPng();
  const request={...thumbnailRequest({bytes:whitePhoto}),title:"Art déco : pourquoi ce style",foreground:"#ffffff",background:"#111827"};
  const variants=composeThumbnailVariantsV1(request);
  const fullSamples=[[1200,180],[1200,400],[80,630]] as const;
  const mobileSamples=[[150,21],[150,50],[10,78]] as const;
  const pixel=(pixels:Buffer,width:number,x:number,y:number)=>[...pixels.subarray((y*width+x)*4,(y*width+x)*4+4)];
  const luminance=(rgb:readonly number[])=>rgb.slice(0,3).map((c)=>{const v=c/255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i]!,0);
  for(const [index,variant] of variants.entries()){
    const selection=selectThumbnailV1({schemaVersion:"thumbnail-selection-request.v1",workspaceId:request.workspaceId,channelProfileId:request.channelProfileId,candidates:variants,selectedVariantId:variant.variantId,reasonCode:"HUMAN_VALIDATED",explanation:"Synthetic contrast test only",policy:officialThumbnailSelectionPolicyV1});
    const input={workspaceId:request.workspaceId,channelProfileId:request.channelProfileId,productionRunId:"production-contrast-test",thumbnail:{selection,variant,objectKey:thumbnailObjectKeyV1(request.workspaceId,request.channelProfileId,variant)}} as YoutubeVideoDetailsAuthority;
    const fake=storageFor(input);
    const png=await new ProductionSelectedThumbnailPng(fake.storage,{fontPath}).materialize({authority:input,signal});
    const embedded='<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><image width="1280" height="720" href="data:image/png;base64,'+Buffer.from(png.bytes).toString("base64")+'"/></svg>';
    for(const width of [1280,160]){
      const rendered=new Resvg(embedded,{fitTo:{mode:"width",value:width}}).render();
      // The native pixels getter copies the complete image; read it once per raster.
      const pixels=rendered.pixels;
      const [x,y]=(width===1280?fullSamples:mobileSamples)[index]!;
      const backing=pixel(pixels,width,x,y);
      assert.deepEqual(backing,[17,24,39,255],variant.variantId+" backing at "+width);
      assert.ok((1.05)/(luminance(backing)+0.05)>=4.5,"actual white-title/backing contrast");
      const outside=pixel(pixels,width,Math.round(100*width/1280),Math.round(240*width/1280));
      assert.deepEqual(outside,[255,255,255,255],"source photo remains visible outside the band");
      // The real pinned font must still produce white glyphs, not only a blank dark rectangle.
      const bandTop=[80,308,536][index]!*width/1280;
      const bandBottom=[184,412,640][index]!*width/1280;
      let whitePixels=0;
      for(let py=Math.ceil(bandTop)+1;py<Math.floor(bandBottom)-1;py++)for(let px=Math.ceil(64*width/1280)+1;px<Math.floor(1216*width/1280)-1;px++){
        if(pixel(pixels,width,px,py).every((v)=>v===255))whitePixels++;
      }
      assert.ok(whitePixels>(width===1280?100:5),"white title remains rendered at "+width);
    }
  }
});
