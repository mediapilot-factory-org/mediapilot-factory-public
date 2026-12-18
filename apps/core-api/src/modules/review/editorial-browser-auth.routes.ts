import type { FastifyInstance,FastifyReply,FastifyRequest } from "fastify";
import { DomainError,editorialReviewUuid } from "@mediapilot/domain";
import type { EditorialBrowserScope, WorkspaceBrowserScope } from "@mediapilot/application";
import { ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { EditorialBrowserAuth,EditorialBrowserAuthError,clearEditorialLoginCookie } from "../../security/editorial-browser-auth.js";
export const browserRequest=(r:FastifyRequest)=>({cookie:r.headers.cookie,authorization:r.headers.authorization,origin:r.headers.origin,csrf:typeof r.headers["x-csrf-token"]==="string"?r.headers["x-csrf-token"]:undefined,fetchSite:typeof r.headers["sec-fetch-site"]==="string"?r.headers["sec-fetch-site"]:undefined});
class InvalidBrowserParameters extends Error {}
function exact(value:unknown,keys:readonly string[]):Record<string,unknown>{if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!==[...keys].sort().join(","))throw new InvalidBrowserParameters();return value as Record<string,unknown>;}
const scope=(value:unknown):EditorialBrowserScope=>{const q=exact(value,["workspaceId","channelProfileId","reviewSetId"]);return {workspaceId:editorialReviewUuid(q.workspaceId),channelProfileId:editorialReviewUuid(q.channelProfileId),reviewSetId:editorialReviewUuid(q.reviewSetId)};};
const headers=(reply:FastifyReply)=>reply.header("cache-control","no-store").header("referrer-policy","no-referrer").header("x-content-type-options","nosniff").header("content-security-policy","default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
function fail(reply:FastifyReply,error:unknown):FastifyReply{
 if(error instanceof ApiAccessError)return sendApiAccessError(reply,error);
 if(error instanceof EditorialBrowserAuthError)return reply.status(error.code==="EDITORIAL_BROWSER_AUTH_RATE_LIMITED"?429:error.code==="EDITORIAL_BROWSER_AUTH_DENIED"?403:503).send({error:{code:error.code,message:error.message}});
 if(error instanceof InvalidBrowserParameters||error instanceof DomainError)return reply.status(422).send({error:{code:"EDITORIAL_BROWSER_AUTH_INVALID",message:"Paramètres de connexion invalides."}});
 return reply.status(503).send({error:{code:"EDITORIAL_BROWSER_AUTH_UNAVAILABLE",message:"La connexion OWNER est temporairement indisponible."}});
}

export function registerEditorialBrowserAuthRoutes(app:FastifyInstance, auth:EditorialBrowserAuth|undefined):void {
 registerBrowserAuthRoutes(app, auth, "/editorial-review", scope, clearEditorialLoginCookie);
}

export function registerCockpitBrowserAuthRoutes(app:FastifyInstance, auth:EditorialBrowserAuth<WorkspaceBrowserScope>|undefined):void {
 registerBrowserAuthRoutes(app, auth, "/cockpit", (query, active) => {
  exact(query, []);
  return active.scope;
 }, () => "__Host-mpf-cockpit-login=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax");
}

function registerBrowserAuthRoutes<Scope extends WorkspaceBrowserScope>(
 app:FastifyInstance,
 auth:EditorialBrowserAuth<Scope>|undefined,
 base: "/editorial-review" | "/cockpit",
 readScope:(query:unknown, active:EditorialBrowserAuth<Scope>)=>Scope,
 clearLogin:()=>string,
):void{
 const cockpitHost = base === "/cockpit" && auth ? new URL(auth.browserOrigin).host : undefined;
 const adminHost = base === "/cockpit" && auth?.adminBrowserOrigin ? new URL(auth.adminBrowserOrigin).host : undefined;
 function isAdminRequest(request: FastifyRequest): boolean {
   if (adminHost && adminHost === request.host) return true;
   if (cockpitHost && request.host !== cockpitHost) throw new ApiAccessError("API_AUTHORIZATION_DENIED", "Use the configured cockpit browser origin.");
   return false;
 }
 const configured=()=>{if(!auth)throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_UNAVAILABLE");return auth;};
 app.get(base + "/auth/github/start",{logLevel:"silent",exposeHeadRoute:false},async(request,reply)=>{
  headers(reply);try{
   const admin = isAdminRequest(request);
   const active=configured();active.assertScope(readScope(request.query, active));
   if(!["same-origin","none"].includes(String(request.headers["sec-fetch-site"])))throw new ApiAccessError("API_AUTHORIZATION_DENIED","Start sign-in from the review page.");
   const result=await active.start(admin);return reply.header("set-cookie",result.cookie).redirect(result.url,303);
  }catch(error){return fail(reply,error);}
 });
 app.get(base + "/auth/github/callback",{logLevel:"silent",exposeHeadRoute:false},async(request,reply)=>{
  headers(reply);
  try{
   const admin = isAdminRequest(request);
   reply.header("set-cookie",clearLogin());
   const active=configured();let q:Record<string,unknown>;
   try{
    let callbackQuery=request.query;
    // Validate optional issuer metadata before either callback branch.
    if(callbackQuery&&typeof callbackQuery==="object"&&!Array.isArray(callbackQuery)&&Object.hasOwn(callbackQuery,"iss")){
     const {iss,...parameters}=callbackQuery as Record<string,unknown>;
     if(iss!=="https://github.com/login/oauth")throw new InvalidBrowserParameters();
     callbackQuery=parameters;
    }
    if(callbackQuery&&typeof callbackQuery==="object"&&"error" in callbackQuery){
     const value=callbackQuery as Record<string,unknown>;
     if(Object.keys(value).some(k=>!["error","state","error_description","error_uri"].includes(k))||typeof value.error!=="string"||typeof value.state!=="string")throw new InvalidBrowserParameters();
     return await active.rejectCallback();
    }
    q=exact(callbackQuery,["code","state"]);
   if(typeof q.code!=="string"||typeof q.state!=="string")throw new InvalidBrowserParameters();
   }catch(error){if(error instanceof InvalidBrowserParameters)await active.auditInvalidCallback();throw error;}
   const result=await active.callback({code:q.code,state:q.state,cookie:request.headers.cookie},admin);
   return reply.removeHeader("set-cookie").header("set-cookie",[clearLogin(),result.cookie]).redirect(result.returnTo,303);
  }catch(error){return fail(reply,error);}
 });
 app.get(base + "/auth/session",{logLevel:"silent"},async(request,reply)=>{
  headers(reply);try{
   const active=configured();
   if(request.headers.authorization!==undefined)throw new ApiAccessError("API_AUTHORIZATION_DENIED","Browser session only.");
   if(request.headers["sec-fetch-site"]!=="same-origin")throw new ApiAccessError("API_AUTHORIZATION_DENIED","Same-origin browser request required.");
   const result=await active.session(request.headers.cookie,readScope(request.query, active));return reply.send({authenticated:true,...result,...(base === "/cockpit" ? {workspaceId: active.scope.workspaceId} : {})});
  }catch(error){return fail(reply,error);}
 });
 app.post(base + "/auth/logout",{logLevel:"silent",bodyLimit:1024},async(request,reply)=>{
  headers(reply);try{exact(request.body,[]);const active=configured();await active.logout(browserRequest(request));return reply.header("set-cookie",active.clearSessionCookie()).send({signedOut:true});}
  catch(error){return fail(reply,error);}
 });
}
