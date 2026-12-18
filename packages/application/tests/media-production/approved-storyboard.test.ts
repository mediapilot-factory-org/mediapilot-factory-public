import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { countScriptWords } from "../../src/script/script-output-schema-v1.js";
import { parseApprovedStoryboardV1 } from "../../src/media-production/approved-storyboard.js";

const source = readFileSync(new URL(
  "../../../../docs/fixtures/storyboard/storyboard.v2.json",
  import.meta.url,
), "utf8").replaceAll("\r\n", "\n");
const reviewedHash = "efbb51a34b1b8299036289dac8b2d064f6320315af585fa939e98e8bd5cb1c9a";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

test("preserves the reviewed 72 narrative units, 126 plans and ten exact synthetic images", () => {
  assert.equal(hash(source), reviewedHash);
  const plan = parseApprovedStoryboardV1(source, reviewedHash);
  assert.equal(plan.units.length, 72);
  assert.equal(plan.units.reduce((count, { scene }) =>
    count + (scene.layout === "PANELS_SIMULTANEOUS" ? 1 : scene.shots.length), 0), 126);
  assert.equal(new Set(plan.units.flatMap((unit) => unit.assetSha256s)).size, 10);
  assert.equal(plan.units.filter(({ scene }) => scene.layout === "PANELS_SIMULTANEOUS").length, 6);
  assert.equal(plan.units.flatMap(({ scene }) => scene.shots).length, 133);
  assert.ok(plan.units.every(({ scene, assetSha256s }) =>
    scene.shots.length > 0 && scene.shots.length === assetSha256s.length));
  assert.deepEqual(plan.units[0]?.assetSha256s, [
    "2ad3ddbd78d16aa2a0feee37f0e5420c8443c758c68dec28e8b37e94ad7a93df",
    "8c01d5fc39ca0c00e9e6324f9f45284fdb36e2fe41f6cce3605000f2ed80da83",
  ]);
});

test("rejects altered reviewed bytes and inconsistent shot identities and timing", () => {
  assert.throws(() => parseApprovedStoryboardV1(source + " ", reviewedHash), /reviewed digest/u);
  const divergent = JSON.parse(source);
  divergent.units[0].shots[0].imageSHA256 = "b".repeat(64);
  const wrongDigest = JSON.stringify(divergent);
  assert.throws(() => parseApprovedStoryboardV1(wrongDigest, hash(wrongDigest)), /declared asset digest/u);
  divergent.units[0].shots[0].imageSHA256 = "2ad3ddbd78d16aa2a0feee37f0e5420c8443c758c68dec28e8b37e94ad7a93df";
  divergent.units[0].shots[0].endMs++;
  const wrongTiming = JSON.stringify(divergent);
  assert.throws(() => parseApprovedStoryboardV1(wrongTiming, hash(wrongTiming)), /shot timing/u);
});

test("retains a bounded camera move from the exact reviewed storyboard bytes", () => {
  const storyboard = JSON.parse(source);
  const motion = {
    schemaVersion: "documentary-shot-motion.v1",
    start: { zoom: 1, focusX: 0.3, focusY: 0.4 },
    end: { zoom: 1.5, focusX: 0.7, focusY: 0.4 },
  };
  storyboard.units[0].shots[0].motion = motion;
  const reviewed = JSON.stringify(storyboard);
  const parsed = parseApprovedStoryboardV1(reviewed, hash(reviewed));
  assert.deepEqual(parsed.units[0]!.scene.shots[0]!.motion, motion);
  assert.throws(() => parseApprovedStoryboardV1(reviewed, reviewedHash), /reviewed digest/u);
  storyboard.units[0].shots[0].motion.end.focusX = 1.1;
  const invalid = JSON.stringify(storyboard);
  assert.throws(() => parseApprovedStoryboardV1(invalid, hash(invalid)), /motion/iu);
});

test("rejects storyboard layouts above the installed twelve-shot and three-panel limits", () => {
  for (const [layout, count] of [["SUCCESSIVE_SHOTS", 13], ["PANELS_SIMULTANEOUS", 4]] as const) {
    const storyboard = JSON.parse(source);
    const unit = storyboard.units[0];
    const shot = unit.shots[0];
    unit.layout = layout;
    unit.shots = Array.from({ length: count }, () => ({ ...shot }));
    const raw = JSON.stringify(storyboard);
    assert.throws(() => parseApprovedStoryboardV1(raw, hash(raw)), /bounded/u);
  }
});

test("the pending corrected synthetic revision removes exactly one unit and seven remaining excluded placements", () => {
  const read = (name: string) => readFileSync(new URL("../../../../docs/fixtures/storyboard/"+name,import.meta.url),"utf8").replaceAll("\r\n","\n");
  const raw=read("storyboard.v3.json"),review=JSON.parse(read("correction-review.json"));
  assert.equal(hash(raw),review.storyboardSha256);
  const parsed=parseApprovedStoryboardV1(raw,review.storyboardSha256);
  const corrected=JSON.parse(raw),parent=JSON.parse(source),dossier=JSON.parse(read("dossier.v3.json"));
  const timing=JSON.parse(read("historical-timing.json"));
  assert.equal(parsed.units.length,71);
  assert.equal(parsed.units.reduce((n,u)=>n+(u.scene.layout==="PANELS_SIMULTANEOUS"?1:u.scene.shots.length),0),124);
  assert.equal(parsed.units.flatMap(u=>u.scene.shots).length,131);
  assert.equal(new Set(parsed.units.flatMap(u=>u.assetSha256s)).size,9);
  assert.ok(parsed.units.every(u=>u.scene.shots.length===u.assetSha256s.length && u.scene.shots.length>0));
  const expectedNarration=parent.units.filter((_:unknown,i:number)=>i!==20).map((u:{narration:string})=>u.narration);
  assert.deepEqual(parsed.units.map(u=>u.narration),expectedNarration);
  assert.deepEqual([dossier.script.hook,...dossier.script.sections.map((u:{narration:string})=>u.narration),dossier.script.conclusion],expectedNarration);
  assert.equal(corrected.units.at(-1).endMs,371686);
  assert.deepEqual(timing.units[20],{endMs:111683,startMs:106278,position:21,durationMs:5405,scriptUnitId:"99ffc3b2-e948-5921-abf5-437224c628d8"});
  for(const [i,u]of corrected.units.entries()) {
    const oldIndex=i<20?i:i+1,t=timing.units[oldIndex],offset=oldIndex>20?5405:0;
    assert.equal(u.startMs,t.startMs-offset);assert.equal(u.endMs,t.endMs-offset);
    assert.equal(u.endMs-u.startMs,t.durationMs);
  }
  const expectedReplacements=[
    ["21",0,"fixture-image-04"],["21",1,"fixture-image-04"],
    ["22",0,"fixture-image-02"],["22",1,"fixture-image-02"],
    ["23",0,"fixture-image-03"],["23",1,"fixture-image-03"],
    ["61",1,"fixture-image-04"],
  ] as const;
  const expected= new Map(expectedReplacements.map(([unit,slot,asset])=>[unit+":"+slot,asset]));
  let changes=0;
  for(const u of corrected.units)for(const [slot,shot]of u.shots.entries()) {
    const before=parent.units.find((v:{unit:string})=>v.unit===u.unit).shots[slot];
    if(before.assetId!==shot.assetId) {
      changes++;assert.equal(shot.assetId,expected.get(u.unit+":"+slot));
      assert.equal(shot.caption,corrected.assets.find((a:{id:string})=>a.id===shot.assetId).title);
    }
    const proof=review.publication.find((p:{assetSha256:string;territory:string;usage:string})=>p.assetSha256===shot.imageSHA256&&p.territory==="WORLD"&&p.usage==="VIDEO_ILLUSTRATION");
    assert.ok(proof,"every exact image has a separate retained WORLD PUBLICATION proof");
  }
  assert.equal(changes,7);
  assert.equal(raw.includes("fixture-image-excluded"),false);
  assert.equal(read("narration.fr.txt").includes("Fixture narrative unit 21"),false);
  const metadata=JSON.parse(read("metadata.json"));
  assert.equal(metadata.metadata.description.includes("private-source.invalid"),false);
  assert.equal(metadata.metadata.description.includes("voix synthétique"),true);
  assert.equal(metadata.privacyStatus,"private");
  assert.equal(dossier.script.metadata.wordCount,countScriptWords(expectedNarration.join("\n\n")));
  assert.equal(dossier.validationStatus,"PENDING_REVIEW");
  assert.equal(review.newOwnerApprovalRecorded,false);
  assert.equal(review.projectionIsNewQcEvidence,false);
  assert.equal(review.thumbnail.variant,"B");
  assert.equal(review.thumbnail.templateVersion,"1.0.1");
});

test("retains the declared photo transition only for successive photographs", () => {
  const storyboard = JSON.parse(source);
  storyboard.units[0].photoTransition = "FADE_THROUGH_BLACK";
  const raw = JSON.stringify(storyboard);
  assert.equal(parseApprovedStoryboardV1(raw, hash(raw)).units[0]!.scene.photoTransition, "FADE_THROUGH_BLACK");
  storyboard.units[0].photoTransition = "CUSTOM_FILTER";
  const unsupported = JSON.stringify(storyboard);
  assert.throws(() => parseApprovedStoryboardV1(unsupported, hash(unsupported)), /photo transition/u);
});

test("retains the exact archive video interval from reviewed storyboard bytes", () => {
  const storyboard = JSON.parse(source);
  const shot = storyboard.units[0].shots[0];
  shot.videoInterval = { startMs: 100, endMs: 100 + shot.durationMs };
  const reviewed = JSON.stringify(storyboard);
  const parsed = parseApprovedStoryboardV1(reviewed, hash(reviewed));
  assert.deepEqual(parsed.units[0]!.scene.shots[0]!.videoInterval, shot.videoInterval);
  assert.throws(() => parseApprovedStoryboardV1(reviewed, reviewedHash), /reviewed digest/u);
  shot.videoInterval.endMs++;
  const divergent = JSON.stringify(storyboard);
  assert.throws(() => parseApprovedStoryboardV1(divergent, hash(divergent)), /archive video interval/u);
});
