// Test-only loopback app: no real credential, provider, database or pilot decision.
import { buildApp } from "../../src/app.js";
import { browserConfig,browserScope,MemoryBrowserAuthRepository } from "./browser-auth.js";
import { EditorialBrowserAuth } from "../../src/security/editorial-browser-auth.js";
import { FakeApiActorRepository } from "../fake-api-actor.js";
import { createEditorialReviewDecision,editorialReviewHash,parseEditorialReviewSet,type EditorialReviewDecision } from "@mediapilot/domain";
import type { EditorialReviewRepository } from "@mediapilot/application";
const origin=new URL("http://127.0.0.1:3187");
const repository=new MemoryBrowserAuthRepository();
const auth=new EditorialBrowserAuth({config:{...browserConfig,origin},repository,provider:{async identify(code){if(code!=="fixture-browser-owner-code")throw Error("Fixture login refused");return {githubUserId:"123456789",twoFactorEnabled:true};}}});
const packet=parseEditorialReviewSet({id:browserScope.reviewSetId,workspaceId:browserScope.workspaceId,channelProfileId:browserScope.channelProfileId,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:Array.from({length:17},(_,i)=>({id:"p"+(i+1),kind:"RETOUCH",title:"Proposition de test "+(i+1),detail:"ENVIRONNEMENT DE TEST — aucun média ni décision Art déco réelle.",advice:"REVIEW",adviceSource:"Fixture de validation UX"}))});
let history:readonly EditorialReviewDecision[]=[];
const reviews:EditorialReviewRepository={async prepare(){return "EXISTING";},async read(){return {set:packet,setHash:editorialReviewHash(packet),history,head:history.at(-1)?.hash??null,count:history.length};},async decide(_scope,command,actor){const replay=history.find(d=>d.commandId===command.commandId);if(replay)return replay;const d=createEditorialReviewDecision(packet,history,command,actor.actorId,new Date().toISOString());history=[...history,d];return d;}};
const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(),editorialReviewRepository:reviews,editorialBrowserAuth:auth});
// The fixture replaces only the provider redirect. Production routes stay unchanged.
app.addHook("onSend",async(_request,reply,payload)=>{const location=reply.getHeader("location");if(typeof location==="string"&&location.startsWith("https://github.com/login/oauth/authorize?")){const state=new URL(location).searchParams.get("state")!;reply.header("location","/fixture/github?"+new URLSearchParams({state}));}return payload;});
app.get<{Querystring:{state:string}}>("/fixture/github",async(request,reply)=>{
 const state=request.query.state;if(!/^[A-Za-z0-9_-]{43}$/u.test(state))return reply.status(400).send("Invalid fixture state");
 return reply.header("cache-control","no-store").type("text/html; charset=utf-8").send('<!doctype html><html lang="fr"><meta charset="utf-8"><title>Connexion de test</title><h1>Fournisseur GitHub simulé — test uniquement</h1><p>Aucun accès GitHub réel, secret, donnée LIVE ou dépense.</p><a href="/editorial-review/auth/github/callback?'+new URLSearchParams({state,code:"fixture-browser-owner-code"})+'">Confirmer le compte OWNER de test</a></html>');
});
await app.listen({host:"127.0.0.1",port:3187});
process.stdout.write("EDITORIAL_BROWSER_FIXTURE_READY http://127.0.0.1:3187/editorial-review?"+new URLSearchParams(browserScope)+"\n");
for(const signal of ["SIGTERM","SIGINT"] as const)process.on(signal,()=>{void app.close().then(()=>process.exit(0));});
