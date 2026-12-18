import assert from "node:assert/strict";
import test from "node:test";

import {
  assertGoogleSsmlBillingPolicyV1,
  countGoogleSsmlBillableCharacters,
  officialGoogleNeural2SsmlBillingPolicyV1,
  publishGoogleSsmlBillingPolicyV1,
} from "../../src/tts/google-ssml-billing-policy.js";

function count(value: string) {
  const result = countGoogleSsmlBillableCharacters(value);
  assert.equal(result.inputCharacters, result.billableCharacters + result.excludedMarkCharacters);
  return result;
}

test("counts empty, ASCII, whitespace, and Unicode code points", () => {
  assert.deepEqual(count(""), {
    inputCharacters: 0, billableCharacters: 0, excludedMarkCharacters: 0,
    countingPolicyVersion: "google-ssml-billing-v1",
    countingPolicyHash: officialGoogleNeural2SsmlBillingPolicyV1.contentHash,
  });
  assert.equal(count("Hello world").billableCharacters, 11);
  assert.equal(count("a b\t\n").billableCharacters, 5);
  assert.equal(count("é😀e\u0301").billableCharacters, 4);
});

test("charges ordinary SSML and excludes only complete mark elements", () => {
  const ordinary = "<speak>Bonjour<break time=\"250ms\"/></speak>";
  assert.equal(count(ordinary).billableCharacters, [...ordinary].length);
  const first = "<mark name=\"unit-1\"/>";
  const second = "<mark name='unit-2' data=\"x\"/>";
  const ssml = `<speak>${first}Bonjour${second}!</speak>`;
  const result = count(ssml);
  assert.equal(result.excludedMarkCharacters, [...(first + second)].length);
  assert.equal(result.billableCharacters, [...ssml].length - [...(first + second)].length);
});

test("handles quoted greater-than signs and varied mark whitespace", () => {
  const mark = "<mark  name = 'a>b'  custom=\"x > y\" />";
  const result = count(`<speak>${mark}text</speak>`);
  assert.equal(result.excludedMarkCharacters, [...mark].length);
  assert.equal(result.billableCharacters, [..."<speak>text</speak>"].length);
});

test("keeps malformed and pseudo mark fragments billable", () => {
  for (const value of ["<mark name=\"unfinished\"", "<mark name=unquoted/>", "<markish name=\"x\"/>", "</mark>", "&lt;mark name=\"x\"/&gt;"]) {
    const result = count(value);
    assert.equal(result.excludedMarkCharacters, 0, value);
    assert.equal(result.billableCharacters, [...value].length, value);
  }
});

test("keeps a mark inside an XML comment billable", () => {
  const value = "<!-- <mark name=\"x\"/> -->";
  const result = count(value);
  assert.equal(result.excludedMarkCharacters, 0);
  assert.equal(result.billableCharacters, [...value].length);
});

test("keeps a mark inside CDATA billable", () => {
  const value = "<![CDATA[<mark name=\"x\"/>]]>";
  const result = count(value);
  assert.equal(result.excludedMarkCharacters, 0);
  assert.equal(result.billableCharacters, [...value].length);
});

test("keeps a mark inside a processing instruction billable", () => {
  const value = "<?instruction value=\"<mark name='x'/>\"?>";
  const result = count(value);
  assert.equal(result.excludedMarkCharacters, 0);
  assert.equal(result.billableCharacters, [...value].length);
});

test("keeps incomplete XML comments and invalid mark attributes billable", () => {
  for (const value of [
    "<!-- <mark name=\"x\"/>",
    "<mark <=\"x\"/>",
  ]) {
    const result = count(value);
    assert.equal(result.excludedMarkCharacters, 0, value);
    assert.equal(result.billableCharacters, [...value].length, value);
  }
});

test("keeps marker, bookmark, and markish elements billable", () => {
  for (const value of [
    "<marker name=\"x\"/>",
    "<bookmark name=\"x\"/>",
    "<markish name=\"x\"/>",
  ]) {
    assert.equal(count(value).excludedMarkCharacters, 0, value);
  }
});

test("counts successive literal constructions without excluding their marks", () => {
  const value = [
    "<!-- <mark name=\"comment\"/> -->",
    "<![CDATA[<mark name=\"cdata\"/>]]>",
    "<?instruction value=\"<mark name='pi'/>\"?>",
    "<mark name=\"real\"/>",
  ].join(" ");
  const result = count(value);
  assert.equal(
    result.excludedMarkCharacters,
    [..."<mark name=\"real\"/>"].length,
  );
  assert.equal(
    result.billableCharacters,
    result.inputCharacters - result.excludedMarkCharacters,
  );
});

test("publishes a stable immutable counting policy and rejects tampering", () => {
  const rebuilt = publishGoogleSsmlBillingPolicyV1({
    id: "google-ssml-billing-v1", version: 1, provider: "GOOGLE", billingFamily: "NEURAL2",
    unit: "CHARACTER", unicodeCounting: "UNICODE_CODE_POINTS", markExclusion: "COMPLETE_MARK_ELEMENTS",
    provenance: "GitHub issue #61, Google Cloud TTS billing rule controlled 2026-07-30",
  });
  assert.equal(rebuilt.contentHash, officialGoogleNeural2SsmlBillingPolicyV1.contentHash);
  assert.equal(Object.isFrozen(rebuilt), true);
  assert.throws(() => { (rebuilt as { id: string }).id = "changed"; });
  assert.throws(() => assertGoogleSsmlBillingPolicyV1({ ...rebuilt, ssml: "secret" }));
  assert.throws(() => assertGoogleSsmlBillingPolicyV1({ ...rebuilt, provenance: "changed" }));
});
