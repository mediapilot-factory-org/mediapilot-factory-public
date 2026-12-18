import assert from "node:assert/strict";
import test from "node:test";
import { checkAcademyRubricV1 } from "../../src/academy/academy-rubric.js";

// All references are synthetic; none represents an attested examination.
function fixture() {
  const criteria = [
    {id:"expertise",pointsHundredths:2500},
    {id:"deliverable",pointsHundredths:2500},
    {id:"reliability",pointsHundredths:2000},
    {id:"autonomy",pointsHundredths:1500},
    {id:"instructions",pointsHundredths:1000},
    {id:"cost",pointsHundredths:500},
  ].map(item=>({...item,observation:"SYNTHETIC observation",evidenceRefs:["SYNTHETIC/reference"]}));
  return {academyVersion:"academy-v1.0.0",criteria,criticalFaults:[],
    costEvidence:{kind:"NO_PROVIDER_CALL",reference:"SYNTHETIC/cost"}};
}
test("a complete synthetic rubric sums exactly to 100 and never awards qualification",()=>{
  assert.deepEqual(checkAcademyRubricV1(fixture()),{status:"STRUCTURALLY_COMPLETE",scoreHundredths:10000});
  const f=fixture();
  const first=f.criteria[0]!;
  assert.deepEqual(checkAcademyRubricV1({...f,criteria:[{...first,pointsHundredths:1499},...f.criteria.slice(1)]}),
    {status:"STRUCTURALLY_COMPLETE",scoreHundredths:8999});
});
test("absent or unobservable criteria do not turn into zero points",()=>{
  const f=fixture();
  const first=f.criteria[0]!;
  for(const criteria of [f.criteria.slice(1),
    [{...first,pointsHundredths:null},...f.criteria.slice(1)],
    [{...first,evidenceRefs:[]},...f.criteria.slice(1)],
    [{...first,observation:" "},...f.criteria.slice(1)],
    [{...first,pointsHundredths:0,evidenceRefs:[]},...f.criteria.slice(1)]]) {
    assert.deepEqual(checkAcademyRubricV1({...f,criteria}),{status:"INCOMPLETE",scoreHundredths:null});
  }
  assert.deepEqual(checkAcademyRubricV1({...f,criteria:[{...first,pointsHundredths:0},...f.criteria.slice(1)]}),
    {status:"STRUCTURALLY_COMPLETE",scoreHundredths:7500});
});
test("duplicate, unknown and out-of-range criteria fail closed",()=>{
  const f=fixture();
  const first=f.criteria[0]!;
  for(const criteria of [[...f.criteria,first],
    [{...first,id:"invented"},...f.criteria.slice(1)],
    ...[-1,2501,NaN,Infinity,1.5,"100"].map(pointsHundredths=>[{...first,pointsHundredths},...f.criteria.slice(1)])]) {
    assert.deepEqual(checkAcademyRubricV1({...f,criteria}),{status:"INVALID",scoreHundredths:null});
  }
});
test("unknown cost is not zero; a claimed proof needs a nonblank reference",()=>{
  const f=fixture();
  for(const costEvidence of [null,{kind:"UNKNOWN"},{kind:"MEASURED",reference:" "},
    {kind:"NO_PROVIDER_CALL",reference:""}]) {
    assert.deepEqual(checkAcademyRubricV1({...f,costEvidence}),{status:"INCOMPLETE",scoreHundredths:null});
  }
  assert.deepEqual(checkAcademyRubricV1({...f,costEvidence:{kind:"MEASURED",reference:"SYNTHETIC/invoice"}}),
    {status:"STRUCTURALLY_COMPLETE",scoreHundredths:10000});
});
test("a reported critical fault blocks award even for a full rubric",()=>{
  const f=fixture();
  for(const evidenceRefs of [["SYNTHETIC/fault"],[]]) {
    assert.deepEqual(checkAcademyRubricV1({...f,criticalFaults:[{
      code:"SELF_REVIEW",observation:"SYNTHETIC critical fault",evidenceRefs}]}),
      {status:"CRITICAL_FAILURE",scoreHundredths:null});
  }
});
test("malformed reviews and unknown rubric versions cannot award a grade",()=>{
  for(const value of [null,[],{}, {...fixture(),academyVersion:"future"},
    {...fixture(),criticalFaults:null},{...fixture(),criteria:"all"},
    {...fixture(),costEvidence:{kind:"FREE"}}]) {
    assert.deepEqual(checkAcademyRubricV1(value),{status:"INVALID",scoreHundredths:null});
  }
});
