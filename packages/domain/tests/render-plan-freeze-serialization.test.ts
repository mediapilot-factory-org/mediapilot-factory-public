import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import * as domain from '../src/index.js';
import { pedagogicalFixture } from './helpers/variety-editorial-fixture.js';

function reviewedFreeze() {
 const f=pedagogicalFixture(true);
 return domain.createRenderPlanFreezeV1({sourceRenderPlan:f.plan,varietyReport:f.report,sceneSelections:f.selections,historicalRenderPlans:[],assets:f.assets,storyId:'story',frozenAt:'2026-11-05T00:00:03.000Z',varietyReview:f.review});
}
function snapshot() {
 const stored=domain.serializeRenderPlanFreezeV1(reviewedFreeze());
 assert.ok('evidenceEncoding' in stored);
 return stored;
}
function canonical(value:unknown):string {
 if(Array.isArray(value))return `[${value.map(canonical).join(',')}]`;
 if(value && typeof value==='object')return `{${Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
 return JSON.stringify(value)!;
}
function rewritten(stored:domain.ReviewedRenderPlanFreezeSnapshotV1,change:(expanded:Record<string,any>)=>void) {
 const expanded=JSON.parse(inflateRawSync(Buffer.from(stored.evidence,'base64')).toString('utf8'));
 change(expanded);
 const bytes=Buffer.from(canonical(expanded));
 return {...stored,evidence:deflateRawSync(bytes).toString('base64'),evidenceBytes:bytes.length,evidenceHash:createHash('sha256').update(bytes).digest('hex')};
}

test('reviewed durable proof roundtrips complete immutable evidence and produces identical real QC',()=>{
 const frozen=reviewedFreeze(),stored=domain.serializeRenderPlanFreezeV1(frozen);
 const restored=domain.rehydrateRenderPlanFreezeV1(JSON.parse(JSON.stringify(stored)));
 assert.deepEqual(restored,JSON.parse(JSON.stringify(frozen)));
 const before=domain.validateRenderPlanFreezeV1({freeze:frozen,persistedUsageLedgerEntries:frozen.expectedUsageLedgerEntries});
 const after=domain.validateRenderPlanFreezeV1({freeze:restored,persistedUsageLedgerEntries:restored.expectedUsageLedgerEntries});
 assert.equal(before.verdict,'PASS');
 assert.deepEqual(after,before);
 assert.equal(restored.varietyReport.decision,'BLOCK');
 assert.ok(Object.isFrozen(restored.varietyReview!.history));
});

test('corrupt, ambiguous, oversized and decompression-bomb reviewed durable proofs are rejected',()=>{
 const s=snapshot();
 const compressed=Buffer.from(s.evidence,'base64');
 const bytes=inflateRawSync(compressed);
 const trailing=Buffer.concat([compressed,Buffer.from('trailing')]);
 const oversized=Buffer.alloc(4_194_305,32);
 const cases=[
  {...s,evidenceEncoding:'unknown'}, {...s,evidenceBytes:0}, {...s,evidenceBytes:4_194_305}, {...s,evidenceBytes:s.evidenceBytes-1},
  {...s,evidenceHash:'0'.repeat(64)}, {...s,freezeContentHash:'0'.repeat(64)}, {...s,workspaceId:'foreign'},
  {...s,evidence:s.evidence+'\n'}, {...s,evidence:'!invalid'}, {...s,evidence:trailing.toString('base64')},
  {...s,evidence:Buffer.from('invalid').toString('base64')}, {...s,unknown:true},
  {...s,evidence:'A'.repeat(524_288)},
  {...s,evidence:deflateRawSync(oversized).toString('base64'),evidenceBytes:4_194_304},
  {...s,evidence:deflateRawSync(Buffer.concat([bytes,Buffer.from(' ')])).toString('base64'),evidenceBytes:bytes.length+1,evidenceHash:createHash('sha256').update(Buffer.concat([bytes,Buffer.from(' ')])).digest('hex')},
 ];
 for(const [i,value] of cases.entries())assert.throws(()=>domain.rehydrateRenderPlanFreezeV1(value),`invalid durable case ${i}`);
});

test('valid compression cannot hide altered reports, review traces, images, rights or ledger evidence',()=>{
 const s=snapshot();
 const mutations=[
  (v:Record<string,any>)=>{delete v.varietyReview;},
  (v:Record<string,any>)=>{v.varietyReview.history.pop();},
  (v:Record<string,any>)=>{v.varietyReview.history[0].reason='tampered';},
  (v:Record<string,any>)=>{v.varietyReport.decision='PASS';},
  (v:Record<string,any>)=>{v.sourceRenderPlan.scenes[0].assets[0].assetSha256='0'.repeat(64);},
  (v:Record<string,any>)=>{v.assets=[];},
  (v:Record<string,any>)=>{v.assets[0].rightsDecision.decision='BLOCK';},
  (v:Record<string,any>)=>{v.expectedUsageLedgerEntries=[];},
 ];
 for(const [i,mutation] of mutations.entries())assert.throws(()=>domain.rehydrateRenderPlanFreezeV1(rewritten(s,mutation)),`invalid proof case ${i}`);
});


test('rejects ambiguous base64 padding bits even when they decode to the original compressed proof',()=>{
 const s=snapshot();
 assert.ok(s.evidence.endsWith('='));
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
 const index=s.evidence.endsWith('==')?s.evidence.length-3:s.evidence.length-2;
 const changed=s.evidence.slice(0,index)+alphabet[alphabet.indexOf(s.evidence[index]!)^1]+s.evidence.slice(index+1);
 assert.deepEqual(Buffer.from(changed,'base64'),Buffer.from(s.evidence,'base64'));
 assert.throws(()=>domain.rehydrateRenderPlanFreezeV1({...s,evidence:changed}));
});
