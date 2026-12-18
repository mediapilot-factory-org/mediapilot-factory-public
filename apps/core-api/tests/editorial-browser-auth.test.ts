import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { EditorialBrowserAuth } from "../src/security/editorial-browser-auth.js";
import { loadEditorialBrowserAuthConfig } from "../src/security/editorial-browser-auth-config.js";
import { GithubOwnerIdentity } from "../src/security/github-owner-identity.js";
import { MemoryBrowserAuthRepository, browserConfig, browserScope } from "./helpers/browser-auth.js";

const digest=(v:string)=>createHash("sha256").update(v).digest("hex");
const cookieValue=(header:string)=>header.split(";")[0]!;
test("every callback refusal is safely audited, including missing browser, expiry, mismatch and replay",async()=>{
 const h=setup(),start=await h.auth.start(),state=new URL(start.url).searchParams.get("state")!;
 for(const cookie of [undefined,"__Host-mpf-editorial-login="+"x".repeat(43)])await assert.rejects(()=>h.auth.callback({code:"fixture-code",state,cookie}));
 h.setTime(new Date("2026-11-05T10:05:00Z"));await assert.rejects(()=>h.auth.callback({code:"fixture-code",state,cookie:cookieValue(start.cookie)}));
 assert.deepEqual(h.repository.events,["DENIED","DENIED","DENIED"]);assert.equal(h.providerCalls,0);
 const c=setup(),s=await c.auth.start(),input={code:"fixture-code",state:new URL(s.url).searchParams.get("state")!,cookie:cookieValue(s.cookie)};
 await c.auth.callback(input);await assert.rejects(()=>c.auth.callback(input));assert.deepEqual(c.repository.events,["LOGIN","DENIED"]);
});
function setup(){
 let now=new Date("2026-11-05T10:00:00Z"); const repository=new MemoryBrowserAuthRepository();
 let identity={githubUserId:"123456789",twoFactorEnabled:true}; let providerCalls=0;
 const auth=new EditorialBrowserAuth({config:browserConfig,repository,now:()=>now,provider:{async identify(){providerCalls++;return identity;}}});
 return {auth,repository,setTime:(value:Date)=>{now=value;},setIdentity:(value:typeof identity)=>{identity=value;},get providerCalls(){return providerCalls;}};
}
async function login(h:ReturnType<typeof setup>){
 const start=await h.auth.start(); const state=new URL(start.url).searchParams.get("state")!;
 return h.auth.callback({code:"fixture-github-code",state,cookie:cookieValue(start.cookie)});
}
test("OWNER login binds the existing actor and exact review; only hashes persist; state is single-use",async()=>{
 const h=setup(),start=await h.auth.start(),url=new URL(start.url);
 assert.equal(url.origin,"https://github.com");assert.equal(url.pathname,"/login/oauth/authorize");
 assert.equal(url.searchParams.get("scope"),"read:user");assert.equal(url.searchParams.get("allow_signup"),"false");
 assert.equal(url.searchParams.get("code_challenge_method"),"S256");assert.equal(url.searchParams.get("redirect_uri"),"https://api.example.invalid/editorial-review/auth/github/callback");
 assert.match(start.cookie,/Secure; HttpOnly; SameSite=Lax/u);
 const state=url.searchParams.get("state")!,cookie=cookieValue(start.cookie);
 assert.ok(!JSON.stringify([...h.repository.attempts.values()]).includes(state));
 const result=await h.auth.callback({code:"fixture-github-code",state,cookie});
 assert.equal(h.providerCalls,1);assert.equal(h.repository.sessions.size,1);assert.match(result.cookie,/Secure; HttpOnly; SameSite=Strict/u);
 assert.ok(result.returnTo.startsWith("/editorial-review?"));assert.ok(result.returnTo.includes(browserScope.reviewSetId));
 await assert.rejects(()=>h.auth.callback({code:"fixture-github-code",state,cookie}));assert.equal(h.providerCalls,1);
 const session=await h.auth.session(cookieValue(result.cookie),browserScope);
 assert.equal(session.userId,browserConfig.ownerId);assert.match(session.csrfToken,/^[0-9a-f]{64}$/u);
 const actor=await h.auth.authenticate({cookie:cookieValue(result.cookie),scope:browserScope,write:true,origin:browserConfig.origin.origin,csrf:session.csrfToken,fetchSite:"same-origin"});
 assert.equal(actor.userId,browserConfig.ownerId);assert.ok(!JSON.stringify([...h.repository.sessions.values()]).includes(cookieValue(result.cookie).split("=")[1]!));
 assert.deepEqual(h.repository.events,["LOGIN","DENIED"]);
});
test("wrong account, missing MFA and unverified OWNER binding issue no session",async()=>{
 for(const identity of [{githubUserId:"2",twoFactorEnabled:true},{githubUserId:"123456789",twoFactorEnabled:false}]){
  const h=setup();h.setIdentity(identity);await assert.rejects(()=>login(h));assert.equal(h.repository.sessions.size,0);assert.deepEqual(h.repository.events,["DENIED"]);
 }
 const h=setup();h.repository.ownerReady=false;await assert.rejects(()=>login(h));assert.equal(h.repository.sessions.size,0);
});
test("missing browser binding, expired state and concurrent callbacks cannot authenticate",async()=>{
 const h=setup(),start=await h.auth.start(),state=new URL(start.url).searchParams.get("state")!;
 await assert.rejects(()=>h.auth.callback({code:"fixture-github-code",state,cookie:""}));assert.equal(h.providerCalls,0);
 h.setTime(new Date("2026-11-05T10:05:00Z"));await assert.rejects(()=>h.auth.callback({code:"fixture-github-code",state,cookie:cookieValue(start.cookie)}));assert.equal(h.providerCalls,0);
 const c=setup(),fresh=await c.auth.start(),input={code:"fixture-github-code",state:new URL(fresh.url).searchParams.get("state")!,cookie:cookieValue(fresh.cookie)};
 const results=await Promise.allSettled([c.auth.callback(input),c.auth.callback(input)]);
 assert.equal(results.filter(r=>r.status==="fulfilled").length,1);assert.equal(c.repository.sessions.size,1);
});
test("session enforces target, expiry, revoked OWNER, CSRF, exact origin and unambiguous identity",async()=>{
 const h=setup(),created=await login(h),cookie=cookieValue(created.cookie),session=await h.auth.session(cookie,browserScope);
 const base={cookie,scope:browserScope,write:true,origin:browserConfig.origin.origin,csrf:session.csrfToken,fetchSite:"same-origin"};
 for(const change of [{cookie:""},{csrf:undefined},{csrf:"wrong"},{origin:"https://evil.example"},{origin:undefined},{fetchSite:"same-site"},{authorization:"Bearer fixture-technical-token"},{scope:{...browserScope,reviewSetId:"11111111-1111-4111-8111-111111111111"}},{cookie:cookie+"; "+cookie}]) await assert.rejects(()=>h.auth.authenticate({...base,...change}));
 assert.equal(h.repository.events.filter(e=>e==="LOGIN").length,1);
 h.repository.ownerReady=false;await assert.rejects(()=>h.auth.session(cookie,browserScope));h.repository.ownerReady=true;
 h.setTime(new Date("2026-11-05T10:30:00Z"));await assert.rejects(()=>h.auth.session(cookie,browserScope));
});
test("logout revokes only the authenticated scoped session and requires CSRF",async()=>{
 const h=setup(),created=await login(h),cookie=cookieValue(created.cookie),s=await h.auth.session(cookie,browserScope);
 await assert.rejects(()=>h.auth.logout({cookie,origin:browserConfig.origin.origin,csrf:"wrong",fetchSite:"same-origin"}));
 await h.auth.session(cookie,browserScope);
 await h.auth.logout({cookie,origin:browserConfig.origin.origin,csrf:s.csrfToken,fetchSite:"same-origin"});
 await assert.rejects(()=>h.auth.session(cookie,browserScope));assert.deepEqual(h.repository.events,["LOGIN","LOGOUT"]);
});
test("login rate limit and unavailable persistence fail closed without contacting GitHub",async()=>{
 const h=setup();h.repository.allowAttempts=false;await assert.rejects(()=>h.auth.start());assert.equal(h.providerCalls,0);
 const c=setup();c.repository.failIssue=true;await assert.rejects(()=>login(c));assert.equal(c.repository.sessions.size,0);
});
test("browser configuration is default disabled and requires an explicit immutable identity/scope binding",()=>{
 assert.equal(loadEditorialBrowserAuthConfig({}),undefined);
 const env={MEDIAPILOT_EDITORIAL_BROWSER_AUTH_ENABLED:"true",MEDIAPILOT_EDITORIAL_BROWSER_ORIGIN:"https://api.example.invalid",MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_ID:"fixture-client",MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_SECRET:"fixture-private-secret",MEDIAPILOT_EDITORIAL_BROWSER_OWNER_ID:browserConfig.ownerId,MEDIAPILOT_EDITORIAL_BROWSER_GITHUB_ID:"123456789",MEDIAPILOT_EDITORIAL_BROWSER_APPROVAL_REFERENCE:"OWNER:20261105:GITHUB",MEDIAPILOT_EDITORIAL_BROWSER_WORKSPACE_ID:browserScope.workspaceId,MEDIAPILOT_EDITORIAL_BROWSER_CHANNEL_ID:browserScope.channelProfileId,MEDIAPILOT_EDITORIAL_BROWSER_REVIEW_SET_ID:browserScope.reviewSetId};
 assert.equal(loadEditorialBrowserAuthConfig(env)?.githubUserId,"123456789");
 for(const changes of [{MEDIAPILOT_EDITORIAL_BROWSER_OWNER_ID:""},{MEDIAPILOT_EDITORIAL_BROWSER_ORIGIN:"http://api.example.invalid"},{MEDIAPILOT_EDITORIAL_BROWSER_ORIGIN:"https://api.example.invalid/path"},{MEDIAPILOT_EDITORIAL_BROWSER_APPROVAL_REFERENCE:""},{MEDIAPILOT_EDITORIAL_BROWSER_AUTH_ENABLED:"yes"}]) assert.throws(()=>loadEditorialBrowserAuthConfig({...env,...changes}));
});
test("provider uses bounded server exchange with PKCE; rejects broad scope, wrong identity types and missing MFA",async()=>{
 const calls:{url:string;init:RequestInit}[]=[];
 const provider=new GithubOwnerIdentity(browserConfig,async(input,init)=>{const url=String(input);calls.push({url,init:init!});return Response.json(url.includes("access_token")?{access_token:"fixture-provider-token",token_type:"bearer",scope:"read:user"}:{id:123456789,type:"User",two_factor_authentication:true});});
 assert.deepEqual(await provider.identify("fixture-code","v".repeat(43)),{githubUserId:"123456789",twoFactorEnabled:true});
 assert.equal(calls.length,2);assert.equal(calls[0]!.init.redirect,"error");assert.equal(new URLSearchParams(String(calls[0]!.init.body)).get("code_verifier"),"v".repeat(43));
 assert.equal(calls[1]!.url,"https://api.github.com/user");assert.equal((calls[1]!.init.headers as Record<string,string>).authorization,"Bearer fixture-provider-token");
 for(const token of [{access_token:"fixture",token_type:"bearer",scope:"repo,read:user"},{access_token:"fixture",token_type:"bearer",scope:""}]){
  const denied=new GithubOwnerIdentity(browserConfig,async()=>Response.json(token));await assert.rejects(()=>denied.identify("fixture-code","v".repeat(43)));
 }
 const huge=new GithubOwnerIdentity(browserConfig,async()=>new Response("x".repeat(65_537)));await assert.rejects(()=>huge.identify("fixture-code","v".repeat(43)));
 const failed=new GithubOwnerIdentity(browserConfig,async()=>{throw Error("PRIVATE_PROVIDER_SENTINEL");});
 await assert.rejects(()=>failed.identify("fixture-code","v".repeat(43)),error=>error instanceof Error&&!error.message.includes("PRIVATE_PROVIDER_SENTINEL"));
});
