import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import * as application from "../../src/index.js";
import { parseEditorialReviewSet,editorialReviewHash,createEditorialReviewDecision } from "@mediapilot/domain";
const id="10000000-0000-4000-8000-000000000001";
const sourceFixture={schemaVersion:"editorial-dossier.v1",script:{hook:"Reviewed"},target:{storyId:"offline"},contentHash:""};sourceFixture.contentHash=application.dossierContentHash(sourceFixture);
const set=parseEditorialReviewSet({id,workspaceId:id,channelProfileId:id,dossierHash:sourceFixture.contentHash,storyboardHash:"2".repeat(64),proposals:[{id:"p1",kind:"JUSTIFICATION",title:"Point",detail:"Justification",advice:"REVIEW",adviceSource:"Dossier"}]});
const decision=createEditorialReviewDecision(set,[],{commandId:"20000000-0000-4000-8000-000000000001",proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,expectedHead:null,decision:"ACCEPT",reason:"Examiné et accepté"},id,"2026-11-05T00:00:00.000Z");
const command={commandId:"20000000-0000-4000-8000-000000000002",workspaceId:id,channelProfileId:id,storyId:id,expectedStoryVersion:2,expectedFactsVersion:1,reviewSetId:set.id,expectedReviewHead:decision.hash,expectedSetHash:editorialReviewHash(set),dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,editorialDossierContentHash:"3".repeat(64),sourceDossier:sourceFixture,maximumMinor:50,currency:"EUR",reason:"Démarrage distinct"};
const snapshot={set,setHash:editorialReviewHash(set),history:[decision],head:decision.hash,count:1};

test("a successor command binds the previous receipt and exact storyboard bytes", () => {
 const storyboardJson = JSON.stringify({
  assets: [{id:"example",imageSHA256:"a".repeat(64)}],
  units: [{narration:"Reviewed",startMs:0,endMs:1000,layout:"SUCCESSIVE_SHOTS",manufactureDisclaimer:null,
   shots:[{assetId:"example",imageSHA256:"a".repeat(64),startMs:0,endMs:1000,durationMs:1000,cropNormalizedXYWH:[0,0,1,1],scaleLabel:null}]}],
 });
 const storyboardHash = createHash("sha256").update(storyboardJson,"utf8").digest("hex");
 const successor = {...command,previousKickoffReceiptId:id,storyboardHash,storyboardJson};
 assert.equal(application.parseProductionStartCommandV1(successor).previousKickoffReceiptId,id);
 assert.equal(application.parseProductionStartCommandV1(successor).storyboardJson,storyboardJson);
 const revised={...successor,previousEditorialDossierContentHash:"4".repeat(64)};
 assert.equal(application.parseProductionStartCommandV1(revised).previousEditorialDossierContentHash,"4".repeat(64));
 for(const parent of ["foreign",revised.editorialDossierContentHash])assert.throws(()=>application.parseProductionStartCommandV1({...revised,previousEditorialDossierContentHash:parent}));
 const {previousKickoffReceiptId:_parent,...orphanRevision}=revised;
 assert.throws(()=>application.parseProductionStartCommandV1(orphanRevision));
 const {storyboardJson: _omitted, ...withoutStoryboard} = successor;
 assert.throws(() => application.parseProductionStartCommandV1(withoutStoryboard));
 assert.throws(() => application.parseProductionStartCommandV1({...successor,storyboardJson:storyboardJson+" "}));
 assert.throws(() => application.parseProductionStartCommandV1({...successor,previousKickoffReceiptId:"foreign"}));
});
test("production start requires a complete current accepted editorial review bound to the exact content",()=>{
 const parsed=application.parseProductionStartCommandV1(command);
 application.assertProductionStartReviewV1(parsed,snapshot);
 assert.throws(()=>application.assertProductionStartReviewV1(parsed,{...snapshot,history:[],head:null,count:0}));
 for(const patch of [{storyboardHash:"0".repeat(64)},{dossierHash:"0".repeat(64)},{expectedReviewHead:"0".repeat(64)},{expectedSetHash:"0".repeat(64)},{workspaceId:"30000000-0000-4000-8000-000000000001"}]) assert.throws(()=>application.assertProductionStartReviewV1({...parsed,...patch},snapshot));
 const rejected=createEditorialReviewDecision(set,[decision],{proposalId:"p1",dossierHash:set.dossierHash,storyboardHash:set.storyboardHash,commandId:"20000000-0000-4000-8000-000000000003",expectedHead:decision.hash,decision:"REJECT",reason:"Retiré"},id,"2026-11-05T00:00:01.000Z");
 assert.throws(()=>application.assertProductionStartReviewV1({...parsed,expectedReviewHead:rejected.hash},{...snapshot,history:[decision,rejected],head:rejected.hash,count:2}));
});

 test("start binds reviewed source to contextual imported dossier while preserving its distinct source hash",()=>{
 const source={schemaVersion:"editorial-dossier.v1",script:{hook:"Reviewed narration"},target:{storyId:"offline"},contentHash:""};
 source.contentHash=application.dossierContentHash(source);
 const imported={...source,target:{workspaceId:id,channelProfileId:id,storyId:id,storyVersion:2,factsVersion:1},contentHash:""};
 imported.contentHash=application.dossierContentHash(imported);
 const c={...command,dossierHash:source.contentHash,sourceDossier:source,editorialDossierContentHash:imported.contentHash};
 application.assertProductionStartDossierV1(c,imported);
 const other={...imported,script:{hook:"Other narration"},contentHash:""};other.contentHash=application.dossierContentHash(other);
 assert.throws(()=>application.assertProductionStartDossierV1({...c,editorialDossierContentHash:other.contentHash},other));
 assert.throws(()=>application.assertProductionStartDossierV1(c,{...imported,target:{...imported.target,storyId:"other"}}));
 assert.throws(()=>application.assertProductionStartDossierV1(c,{...imported,contentHash:source.contentHash}));
 assert.throws(()=>application.assertProductionStartDossierV1({...c,dossierHash:"a".repeat(64)},imported));
 });

test("optional exact thumbnail reference is canonical while historical commands keep their original bytes", () => {
 const legacy=application.parseProductionStartCommandV1(command);
 assert.equal(Object.hasOwn(legacy,"thumbnailPresentationProfile"),false);
 assert.deepEqual(legacy,command);
 const reference={profileId:"prestige",profileVersion:"2",contentHash:"a".repeat(64)};
 assert.deepEqual(application.parseProductionStartCommandV1({...command,thumbnailPresentationProfile:reference}).thumbnailPresentationProfile,reference);
 for(const bad of [null,{}, {...reference,unknown:"ignored"}, {...reference,profileVersion:""}, {...reference,contentHash:"latest"}, {...reference,profileId:" prestige"}]) assert.throws(()=>application.parseProductionStartCommandV1({...command,thumbnailPresentationProfile:bad}),{code:"PRODUCTION_START_INVALID"});
});

test("Supertonic F1 requires its exact commercial selection and a production voice policy", () => {
 const selection = {
  schemaVersion: "supertonic-f1-qualification.v1",
  profileKey: "supertonic-f1-fr-v1",
  use: "COMMERCIAL_NARRATION",
  voiceConfigVersion: "voice-config-fr-supertonic-f1-v1",
 };
 assert.deepEqual(application.parseProductionStartCommandV1({ ...command, voiceQualification: selection }).voiceQualification, selection);
 const voice = application.supertonicF1AudioMasterVoiceConfigV1;
 assert.equal(voice.profileKey, selection.profileKey);
 assert.equal(voice.version, selection.voiceConfigVersion);
 assert.equal(voice.sampleRateHertz, 24000);
 for (const bad of [{ ...selection, use: "INTERNAL_QUALIFICATION" }, { ...selection, profileKey: "french-mvp-v1" },
  { ...selection, allowFallback: true }]) {
  assert.throws(() => application.parseProductionStartCommandV1({ ...command, voiceQualification: bad }), { code: "PRODUCTION_START_INVALID" });
 }
});

test("an explicit internal Piper selection pins the exact qualification in a production start", () => {
 const selection = {
  schemaVersion: "piper-siwis-qualification.v1",
  profileKey: "piper-siwis-fr-v1",
  use: "INTERNAL_QUALIFICATION",
  voiceConfigVersion: "voice-config-fr-siwis-qualification-v1",
 };
 assert.deepEqual(application.parseProductionStartCommandV1({ ...command, voiceQualification: selection }).voiceQualification, selection);
 assert.equal(Object.hasOwn(application.parseProductionStartCommandV1(command), "voiceQualification"), false);
 for (const bad of [null, {}, { ...selection, use: "PUBLICATION" }, { ...selection, profileKey: "french-mvp-v1" },
  { ...selection, voiceConfigVersion: "other" }, { ...selection, commercialRights: true }]) {
  assert.throws(() => application.parseProductionStartCommandV1({ ...command, voiceQualification: bad }), { code: "PRODUCTION_START_INVALID" });
 }
});
