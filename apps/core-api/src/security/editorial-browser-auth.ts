import { createHash,createHmac,randomBytes,randomUUID,timingSafeEqual } from "node:crypto";
import type { AuthenticatedApiActor,EditorialBrowserAuthBinding,EditorialBrowserAuthRepository,EditorialBrowserScope,EditorialBrowserSession,WorkspaceBrowserScope } from "@mediapilot/application";
import { ApiAccessError } from "./api-access.js";
import { githubOwnerCallbackUri, type EditorialBrowserAuthConfig } from "./editorial-browser-auth-config.js";
import type { GithubOwnerIdentityProvider } from "./github-owner-identity.js";

export const sessionCookieName="__Host-mpf-editorial-session";
const loginCookieName="__Host-mpf-editorial-login";
const cockpitSessionCookieName="__Host-mpf-cockpit-session";
const cockpitLoginCookieName="__Host-mpf-cockpit-login";
const hash=(v:string)=>createHash("sha256").update(v,"utf8").digest("hex");
const opaque=()=>randomBytes(32).toString("base64url");
const tokenPattern=/^[A-Za-z0-9_-]{43}$/u;
const adminAttemptPattern=/^([A-Za-z0-9_-]{43})\.([0-9]{13})\.([A-Za-z0-9_-]{43})$/u;
const loginDurationMs = 300_000;
export class EditorialBrowserAuthError extends Error {
  public constructor(public readonly code:"EDITORIAL_BROWSER_AUTH_DENIED"|"EDITORIAL_BROWSER_AUTH_UNAVAILABLE"|"EDITORIAL_BROWSER_AUTH_RATE_LIMITED"){super("La connexion OWNER ne peut pas être vérifiée. Recommencez la connexion ou contactez l’opérateur.");}
}
export interface BrowserRequest {
  readonly cookie:string|undefined;
  readonly authorization?:string|undefined;
  readonly origin?:string|undefined;
  readonly csrf?:string|undefined;
  readonly fetchSite?:string|undefined;
}
function readCookie(header:string|undefined,name:string,pattern=tokenPattern):string|null{
  if(!header||header.length>8192)return null;
  const matches=header.split(";").map(v=>v.trim()).filter(v=>v.startsWith(name+"="));
  if(matches.length!==1)return null;
  const value=matches[0]!.slice(name.length+1);return pattern.test(value)?value:null;
}
export function hasEditorialSessionCookie(header:string|undefined):boolean{return typeof header==="string"&&header.split(";").some(v=>v.trim().startsWith(sessionCookieName+"="));}
export function clearEditorialSessionCookie():string{return `${sessionCookieName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`;}
export function clearEditorialLoginCookie():string{return `${loginCookieName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;}
export class EditorialBrowserAuth<Scope extends WorkspaceBrowserScope = EditorialBrowserScope> {
  private readonly now:()=>Date;
  public constructor(private readonly deps:{config:EditorialBrowserAuthConfig<Scope>;repository:EditorialBrowserAuthRepository<Scope>;provider:GithubOwnerIdentityProvider;now?:()=>Date}){this.now=deps.now??(()=>new Date());}
  private get isCockpit(): boolean { return this.deps.config.surface === "cockpit"; }
  private get loginCookie(): string { return this.isCockpit ? cockpitLoginCookieName : loginCookieName; }
  private get sessionCookie(): string { return this.isCockpit ? cockpitSessionCookieName : sessionCookieName; }
  public clearSessionCookie(): string { return this.isCockpit ? `${cockpitSessionCookieName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict` : clearEditorialSessionCookie(); }
  public hasSessionCookie(header: string | undefined): boolean {
    return typeof header === "string" && header.split(";").some((part) => part.trim().startsWith(this.sessionCookie + "="));
  }
  public get scope():Scope{return this.deps.config.scope;}
  public get browserOrigin(): string { return this.deps.config.origin.origin; }
  public get adminBrowserOrigin(): string | undefined { return this.deps.config.adminOrigin?.origin; }
  private binding():EditorialBrowserAuthBinding<Scope>{const {scope,ownerId,githubUserId,approvalReference}=this.deps.config;return {scope,ownerId,githubUserId,approvalReference};}
  public assertScope(scope: WorkspaceBrowserScope): void {
    if (Object.entries(this.scope).some(([key, value]) => !Object.hasOwn(scope, key) || Reflect.get(scope, key) !== value)) {
      throw new ApiAccessError("API_AUTHORIZATION_DENIED", "The browser session belongs to another scope.");
    }
  }
  private signAdminAttempt(state: string, verifier: string, expiresAt: number): string {
    return createHmac("sha256", this.deps.config.clientSecret).update(JSON.stringify([
      "mediapilot-admin-pkce-v1", this.adminBrowserOrigin, this.scope.workspaceId,
      this.deps.config.ownerId, this.deps.config.githubUserId, state, verifier, expiresAt,
    ])).digest("base64url");
  }
  private readAdminAttempt(state: string, cookie: string | undefined, now: Date): { verifier: string; expiresAt: number } | null {
    const raw = readCookie(cookie, this.loginCookie, adminAttemptPattern);
    const match = raw ? adminAttemptPattern.exec(raw) : null;
    if (!match || !this.adminBrowserOrigin) return null;
    const [, verifier, stamp, signature] = match;
    if (!verifier || !stamp || !signature) return null;
    const expiresAt = Number(stamp);
    if (expiresAt <= now.getTime() || expiresAt > now.getTime() + loginDurationMs) return null;
    const expected = this.signAdminAttempt(state, verifier, expiresAt);
    return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? { verifier, expiresAt } : null;
  }
  public async start(admin = false):Promise<{url:string;cookie:string}>{
    const state=opaque(),verifier=opaque(),now=this.now();
    const expiresAt = now.getTime() + loginDurationMs;
    const redirectUri = githubOwnerCallbackUri(this.deps.config, admin);
    if (!admin) await this.persistAttempt(state, verifier, now, expiresAt);
    // The public admin entry cannot allocate an OWNER login attempt in PostgreSQL.
    const cookieValue = admin ? [verifier, expiresAt, this.signAdminAttempt(state, verifier, expiresAt)].join(".") : verifier;
    const url=new URL("https://github.com/login/oauth/authorize");
    url.search=new URLSearchParams({client_id:this.deps.config.clientId,redirect_uri:redirectUri,scope:"read:user",state,code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256",allow_signup:"false"}).toString();
    return {url:url.href,cookie:`${this.loginCookie}=${cookieValue}; Path=/; Max-Age=300; Secure; HttpOnly; SameSite=Lax`};
  }
  private async persistAttempt(state: string, verifier: string, now: Date, expiresAt: number): Promise<void> {
    const accepted = await this.deps.repository.createLoginAttempt({ stateHash:hash(state), browserHash:hash(verifier),
      scope:this.scope, createdAt:now, expiresAt:new Date(expiresAt) });
    if (!accepted) throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_RATE_LIMITED");
  }
  private async consumeAttempt(state: string, verifier: string): Promise<void> {
    const attempt = await this.deps.repository.consumeLoginAttempt(hash(state), hash(verifier), this.now());
    if (!attempt) throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_DENIED");
    this.assertScope(attempt);
  }
  public async callback(input:{code:string;state:string;cookie:string|undefined}, admin = false):Promise<{cookie:string;returnTo:string}>{
    try {
      if (!tokenPattern.test(input.state)||!input.code||input.code.length>512||!/^[A-Za-z0-9_-]+$/u.test(input.code)) {
        throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_DENIED");
      }
      const signed = admin ? this.readAdminAttempt(input.state, input.cookie, this.now()) : null;
      const verifier = admin ? signed?.verifier : readCookie(input.cookie, this.loginCookie);
      if (!verifier) throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_DENIED");
      if (!admin) await this.consumeAttempt(input.state, verifier);
      const identity=await this.deps.provider.identify(input.code,verifier,admin);
      if(identity.githubUserId!==this.deps.config.githubUserId||identity.twoFactorEnabled!==true)throw new Error();
      const token=opaque(),now=this.now();
      if (signed) {
        if (signed.expiresAt <= now.getTime()) throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_DENIED");
        await this.persistAttempt(input.state, verifier, now, signed.expiresAt);
        await this.consumeAttempt(input.state, verifier);
      }
      const session:EditorialBrowserSession<Scope>={id:randomUUID(),tokenHash:hash(token),csrfHash:hash(this.csrf(token)),binding:this.binding(),createdAt:now,expiresAt:new Date(now.getTime()+1800000)};
      if(!await this.deps.repository.createSession(session))throw new Error();
      return {cookie:`${this.sessionCookie}=${token}; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict`,returnTo:admin ? "/admin/cockpit" : this.isCockpit ? "/cockpit" : "/editorial-review?"+new URLSearchParams(Object.entries(this.scope)).toString()};
    }catch(error){
      await this.deps.repository.auditDenied(this.binding());
      if (error instanceof EditorialBrowserAuthError) throw error;
      throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_DENIED");
    }
  }
  public async rejectCallback():Promise<never>{await this.deps.repository.auditDenied(this.binding());throw new EditorialBrowserAuthError("EDITORIAL_BROWSER_AUTH_DENIED");}
  public async auditInvalidCallback():Promise<void>{await this.deps.repository.auditDenied(this.binding());}
  private csrf(token:string):string{return hash((this.isCockpit ? "cockpit-csrf\0" : "editorial-review-csrf\0")+token);}
  private async verified(input:BrowserRequest):Promise<{token:string;session:EditorialBrowserSession<Scope>}>{
    if(input.authorization!==undefined)throw new ApiAccessError("API_AUTHORIZATION_DENIED","Ambiguous browser and technical identities.");
    const token=readCookie(input.cookie,this.sessionCookie);
    if(!token)throw new ApiAccessError("API_AUTHENTICATION_REQUIRED","OWNER sign-in is required.");
    const session=await this.deps.repository.findSession(hash(token),this.binding(),this.now());
    if(!session)throw new ApiAccessError("API_AUTHENTICATION_REQUIRED","OWNER sign-in is required.");
    return {token,session};
  }
  public async session(cookie:string|undefined,scope:Scope):Promise<{userId:string;csrfToken:string}>{
    this.assertScope(scope);const {token,session}=await this.verified({cookie});return {userId:session.binding.ownerId,csrfToken:this.csrf(token)};
  }
  public async authenticate(input:BrowserRequest&{scope:Scope;write:boolean}):Promise<AuthenticatedApiActor>{
    this.assertScope(input.scope);const {session}=await this.verified(input);
    if(input.write){
      const allowedOrigin = input.origin === this.browserOrigin || (this.adminBrowserOrigin !== undefined && input.origin === this.adminBrowserOrigin);
      if(!allowedOrigin||input.fetchSite!=="same-origin"||!input.csrf||!/^[0-9a-f]{64}$/u.test(input.csrf)||!timingSafeEqual(Buffer.from(hash(input.csrf)),Buffer.from(session.csrfHash)))throw new ApiAccessError("API_AUTHORIZATION_DENIED","Browser request verification failed.");
    }
    return {credentialId:session.id,userId:session.binding.ownerId};
  }
  public async logout(input:BrowserRequest):Promise<void>{
    await this.authenticate({...input,scope:this.scope,write:true});const token=readCookie(input.cookie,this.sessionCookie)!;
    await this.deps.repository.revokeSession(hash(token),this.binding(),this.now());
  }
}
