import type { EditorialBrowserAuthBinding, EditorialBrowserAuthRepository, EditorialBrowserLoginAttempt, EditorialBrowserSession } from "@mediapilot/application";
import { EditorialBrowserAuth } from "../../src/security/editorial-browser-auth.js";
export const browserScope={workspaceId:"22222222-2222-4222-8222-222222222222",channelProfileId:"44444444-4444-4444-8444-444444444444",reviewSetId:"22222222-2222-4222-8222-222222222222"};
export const browserConfig={origin:new URL("https://api.example.invalid"),clientId:"fixture-client",clientSecret:"fixture-private-secret",githubUserId:"123456789",ownerId:"33333333-3333-4333-8333-333333333333",approvalReference:"OWNER:20261105:GITHUB",scope:browserScope};
export class MemoryBrowserAuthRepository implements EditorialBrowserAuthRepository {
 public attempts=new Map<string,EditorialBrowserLoginAttempt>();public sessions=new Map<string,EditorialBrowserSession>();public events:string[]=[];
 public ownerReady=true;public allowAttempts=true;public failIssue=false;
 public async createLoginAttempt(attempt:EditorialBrowserLoginAttempt){if(!this.allowAttempts)return false;this.attempts.set(attempt.stateHash,attempt);return true;}
 public async consumeLoginAttempt(stateHash:string,browserHash:string,now:Date){const a=this.attempts.get(stateHash);if(!a||a.browserHash!==browserHash||a.expiresAt<=now)return null;this.attempts.delete(stateHash);return a.scope;}
 public async createSession(session:EditorialBrowserSession){if(!this.ownerReady||this.failIssue)return false;this.sessions.set(session.tokenHash,session);this.events.push("LOGIN");return true;}
 public async findSession(tokenHash:string,binding:EditorialBrowserAuthBinding,now:Date){const s=this.sessions.get(tokenHash);if(!s||!this.ownerReady||s.expiresAt<=now||JSON.stringify(s.binding)!==JSON.stringify(binding))return null;return s;}
 public async revokeSession(tokenHash:string,_binding:EditorialBrowserAuthBinding,_now:Date){if(this.sessions.delete(tokenHash))this.events.push("LOGOUT");}
 public async auditDenied(){this.events.push("DENIED");}
}
export async function signInBrowserFixture(auth:EditorialBrowserAuth):Promise<string>{
 const start=await auth.start(),state=new URL(start.url).searchParams.get("state")!;
 const result=await auth.callback({code:"fixture-code",state,cookie:start.cookie.split(";")[0]!});return result.cookie.split(";")[0]!;
}
export async function authenticatedBrowserFixture(){
 const repository=new MemoryBrowserAuthRepository();
 const auth=new EditorialBrowserAuth({config:browserConfig,repository,provider:{async identify(){return {githubUserId:"123456789",twoFactorEnabled:true};}}});
 return {auth,repository,cookie:await signInBrowserFixture(auth)};
}
