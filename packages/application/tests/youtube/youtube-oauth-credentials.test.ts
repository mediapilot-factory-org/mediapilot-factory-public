import assert from "node:assert/strict";
import test from "node:test";
import {isYoutubeGrant,sameYoutubeScopes,YOUTUBE_READ_SCOPE,YOUTUBE_UPLOAD_SCOPE,YOUTUBE_METADATA_SCOPE,
 YOUTUBE_ANALYTICS_SCOPE,YOUTUBE_DATA_SCOPES,YOUTUBE_COMBINED_SCOPES} from "../../src/index.js";
test("closed scope policy permits historical Data, basic Analytics and combined capabilities only",()=>{
 for(const grant of [[YOUTUBE_READ_SCOPE,YOUTUBE_UPLOAD_SCOPE],YOUTUBE_DATA_SCOPES,[YOUTUBE_READ_SCOPE,YOUTUBE_ANALYTICS_SCOPE],YOUTUBE_COMBINED_SCOPES]){
  assert.equal(isYoutubeGrant(grant),true);assert.equal(isYoutubeGrant([...grant].reverse()),true);
 }
 for(const grant of [null,{},[],[YOUTUBE_READ_SCOPE],[YOUTUBE_READ_SCOPE,YOUTUBE_METADATA_SCOPE],
  [...YOUTUBE_COMBINED_SCOPES,"https://www.googleapis.com/auth/youtube"],
  [...YOUTUBE_COMBINED_SCOPES,"https://www.googleapis.com/auth/yt-analytics-monetary.readonly"],
  [...YOUTUBE_DATA_SCOPES,YOUTUBE_READ_SCOPE],[YOUTUBE_READ_SCOPE,YOUTUBE_UPLOAD_SCOPE,YOUTUBE_ANALYTICS_SCOPE]]){
  assert.equal(isYoutubeGrant(grant),false);
 }
 assert.equal(sameYoutubeScopes(YOUTUBE_DATA_SCOPES,YOUTUBE_COMBINED_SCOPES),false);
 assert.equal(sameYoutubeScopes(YOUTUBE_COMBINED_SCOPES,[...YOUTUBE_COMBINED_SCOPES].reverse()),true);
});
