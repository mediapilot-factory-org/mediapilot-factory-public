import assert from "node:assert/strict";
import test from "node:test";
import {
  assertYoutubeApprovedUploadV2, youtubeUploadMetadataHash,
  type YoutubeApprovedUploadV2,
} from "../../src/youtube/youtube-approved-upload.js";
import { resolveS11UploadWorkflowAuthority, S11_PRIVATE_WORKFLOW_AUTHORITY, S11_UPLOAD_WORKFLOW_AUTHORITY_V2 } from "../../src/youtube/youtube-private-workflow.js";

const approved: YoutubeApprovedUploadV2 = {
  schemaVersion:"youtube-approved-upload.v2",approvalId:"95000000-0000-4000-8000-000000000099",
  contentHash:"a".repeat(64),title:"Titre approuvé",description:"Description approuvée 🎬",privacyStatus:"private",
};
test("G05 accepts exact UTF-8 limits and the three explicit visibility choices",()=>{
  for(const privacyStatus of ["private","unlisted","public"] as const){
    const value={...approved,privacyStatus,title:"🎬".repeat(100),description:"é".repeat(2500)};
    assert.deepEqual(assertYoutubeApprovedUploadV2(value),value);
  }
});
test("G05 rejects missing approval, invalid visibility, overlong UTF-8 and unsafe characters",()=>{
  assert.throws(()=>assertYoutubeApprovedUploadV2(undefined),{code:"YOUTUBE_METADATA_APPROVAL_INVALID"});
  for(const value of [
    {...approved,title:""}, {...approved,title:"🎬".repeat(101)},
    {...approved,description:"é".repeat(2500)+"a"}, {...approved,title:"<titre>"},
    {...approved,description:"Description >"}, {...approved,title:"line\nline"},
    {...approved,approvalId:"wrong"}, {...approved,contentHash:""}, {...approved,privacyStatus:""},
  ]) assert.throws(()=>assertYoutubeApprovedUploadV2(value as YoutubeApprovedUploadV2),{code:"YOUTUBE_METADATA_APPROVAL_INVALID"});
});
test("G05 transport hash binds the internal approval and explicit visibility without Google identifiers",()=>{
  const hash=youtubeUploadMetadataHash(approved);
  for(const value of [
    {...approved,privacyStatus:"public" as const}, {...approved,contentHash:"b".repeat(64)},
    {...approved,approvalId:"95000000-0000-4000-8000-000000000098"},
  ]) assert.notEqual(youtubeUploadMetadataHash(value),hash);
  assert.equal(youtubeUploadMetadataHash({...approved}),hash);
});
test("G05 activation defaults to immutable private v1 and requires explicit valid version 2 selection",()=>{
  assert.equal(resolveS11UploadWorkflowAuthority(undefined),S11_PRIVATE_WORKFLOW_AUTHORITY);
  assert.equal(resolveS11UploadWorkflowAuthority("1"),S11_PRIVATE_WORKFLOW_AUTHORITY);
  assert.equal(resolveS11UploadWorkflowAuthority("2"),S11_UPLOAD_WORKFLOW_AUTHORITY_V2);
  assert.notEqual(S11_PRIVATE_WORKFLOW_AUTHORITY.definitionId,S11_UPLOAD_WORKFLOW_AUTHORITY_V2.definitionId);
  assert.notEqual(S11_PRIVATE_WORKFLOW_AUTHORITY.contentHash,S11_UPLOAD_WORKFLOW_AUTHORITY_V2.contentHash);
  for(const invalid of ["", "3", "true", " 2"]) assert.throws(()=>resolveS11UploadWorkflowAuthority(invalid));
});
