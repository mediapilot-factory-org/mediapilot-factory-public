import { githubOwnerCallbackUri, type EditorialBrowserAuthConfig } from "./editorial-browser-auth-config.js";
import type { WorkspaceBrowserScope } from "@mediapilot/application";

export interface GithubOwnerIdentityProvider {
  identify(code:string,verifier:string,admin?:boolean):Promise<Readonly<{githubUserId:string;twoFactorEnabled:boolean}>>;
}
export class GithubOwnerIdentity implements GithubOwnerIdentityProvider {
  public constructor(private readonly config:EditorialBrowserAuthConfig<WorkspaceBrowserScope>,private readonly fetcher:typeof fetch=fetch){}
  public async identify(code:string,verifier:string,admin = false):Promise<Readonly<{githubUserId:string;twoFactorEnabled:boolean}>> {
    const signal=AbortSignal.timeout(5000);
    const json=async(response:Response):Promise<Record<string,unknown>>=>{
      if(!response.ok||!response.body)throw new Error();
      const reader=response.body.getReader();let bytes=0;const parts:Uint8Array[]=[];
      try{for(;;){const r=await reader.read();if(r.done)break;bytes+=r.value.byteLength;if(bytes>65536)throw new Error();parts.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
      const value:unknown=JSON.parse(Buffer.concat(parts).toString("utf8"));
      if(!value||typeof value!=="object"||Array.isArray(value))throw new Error();return value as Record<string,unknown>;
    };
    try{
      const token=await json(await this.fetcher("https://github.com/login/oauth/access_token",{method:"POST",redirect:"error",signal,headers:{accept:"application/json","content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:this.config.clientId,client_secret:this.config.clientSecret,code,code_verifier:verifier,redirect_uri:githubOwnerCallbackUri(this.config,admin)})}));
      // read:user is needed to verify that the OWNER's account has MFA enabled.
      // Never accept inherited repository/email/write scopes from a reused app.
      if(typeof token.access_token!=="string"||!token.access_token||token.access_token.length>512||/\s/u.test(token.access_token)||token.token_type!=="bearer"||token.scope!=="read:user")throw new Error();
      const user=await json(await this.fetcher("https://api.github.com/user",{redirect:"error",signal,headers:{accept:"application/vnd.github+json","x-github-api-version":"2026-03-10","user-agent":"MediaPilot-Core-Owner-Login",authorization:`Bearer ${token.access_token}`}}));
      if(user.type!=="User"||!Number.isSafeInteger(user.id)||(user.id as number)<=0||typeof user.two_factor_authentication!=="boolean")throw new Error();
      return Object.freeze({githubUserId:String(user.id),twoFactorEnabled:user.two_factor_authentication});
    }catch{throw new Error("GitHub OWNER identity could not be verified.");}
  }
}
