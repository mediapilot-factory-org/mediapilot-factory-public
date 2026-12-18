import assert from "node:assert/strict";
import { randomUUID,createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { editorialReviewPage } from "../src/modules/review/editorial-review.page.js";
import { buildApp } from "../src/app.js";
import { FakeApiActorRepository,testAuthorization } from "./fake-api-actor.js";
import { authenticatedBrowserFixture,signInBrowserFixture,browserConfig,browserScope } from "./helpers/browser-auth.js";
import { createEditorialReviewDecision,editorialReviewHash,parseEditorialReviewSet,type EditorialReviewDecision } from "@mediapilot/domain";
import type { EditorialReviewRepository } from "@mediapilot/application";
class Element {
 public type="";public name="";public value="";public checked=false;public disabled=false;public required=false;public maxLength=0;public textContent="";public hidden=false;
 public id="";public href="";public className="";public placeholder="";public attributes=new Map<string,string>();
 public children:Element[]=[];public listeners=new Map<string,(event:{preventDefault():void})=>Promise<void>|void>();
 constructor(public readonly tag:string){}
 public append(...values:Element[]){this.children.push(...values);}
 public replaceChildren(...values:Element[]){this.children=values;}
 public setAttribute(name:string,value:string){this.attributes.set(name,value);}
 public addEventListener(name:string,handler:(event:{preventDefault():void})=>Promise<void>|void){this.listeners.set(name,handler);}
 public querySelector(_selector:string):Element|null{return this.all().find(el=>el.tag==="input"&&el.type==="radio"&&el.checked)??null;}
 public all():Element[]{return [this,...this.children.flatMap(child=>child.all())];}
 public async submit(){await this.listeners.get("submit")?.({preventDefault(){}});}
 public async click(){await this.listeners.get("click")?.({preventDefault(){}});}
 public set innerHTML(_value:string){throw new Error("Unsafe HTML insertion");}
}
const id=browserScope.reviewSetId,channelProfileId=browserScope.channelProfileId;
const script=editorialReviewPage().html.match(/<script>([\s\S]*)<\/script>/u)![1]!;
async function harness(count=17,variety=false){
 const packet=parseEditorialReviewSet({id,workspaceId:browserScope.workspaceId,channelProfileId,dossierHash:"a".repeat(64),storyboardHash:"b".repeat(64),proposals:Array.from({length:count},(_,i)=>({id:'p'+(i+1),kind:variety?'JUSTIFICATION':'RETOUCH',...(variety?{varietyFindingHashes:['3'.repeat(64)]}:{}),title:'<img src=x onerror=alert(1)>',detail:'<script>malicious()</script>',advice:'FAVORABLE',adviceSource:'Evidence'})),...(variety?{variety:{schemaVersion:'variety-editorial-target.v1',storyId:'story',scriptVersionId:'script',renderPlanContentHash:'4'.repeat(64),varietyReportContentHash:'5'.repeat(64),policyHash:'6'.repeat(64)}}:{})});
 let history:readonly EditorialReviewDecision[]=[],confirmations=0,approved=true,dropResponse=false,expirePost=false,sessionUnavailable=false;
 const browser=await authenticatedBrowserFixture();let cookie=browser.cookie;
 const posts:any[]=[],requests:{url:string;options:any}[]=[],storage=new Map<string,string>(),lifecycle=new Map<string,(event?:{persisted:boolean})=>Promise<void>|void>(),navigations:string[]=[];
 let elements:Map<string,Element>;
 const byId=(name:string)=>{assert.notEqual(name,'credential','technical credential UI is forbidden');return elements.get(name)!;};
 const repository:EditorialReviewRepository={async prepare(){return 'EXISTING';},async read(){return {set:packet,setHash:editorialReviewHash(packet),history,head:history.at(-1)?.hash??null,count:history.length};},async decide(_scope,command,actor){const replay=history.find(d=>d.commandId===command.commandId);if(replay)return replay;const decision=createEditorialReviewDecision(packet,history,command,actor.actorId,'2026-11-05T12:00:00.000Z');history=[...history,decision];return decision;}};
 const app=buildApp({logger:false,apiActorRepository:new FakeApiActorRepository(),editorialReviewRepository:repository,editorialBrowserAuth:browser.auth});
 async function mount(){
  elements=new Map(['access','login','logout','load','status','hashes','proposals','proposal-nav','progress','batch','batch-submit'].map(name=>[name,new Element(name)]));
  await runInNewContext(script,{document:{getElementById:byId,createElement:(tag:string)=>new Element(tag)},window:{location:{search:'?'+new URLSearchParams(browserScope),assign:(url:string)=>navigations.push(url)},confirm:()=>{confirmations++;return approved;},addEventListener:(name:string,fn:(event?:{persisted:boolean})=>Promise<void>|void)=>lifecycle.set(name,fn)},URLSearchParams,crypto:{randomUUID},sessionStorage:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>{assert.ok(!value.includes(testAuthorization.slice(7)));assert.ok(!value.includes(cookie.split('=')[1]!));storage.set(key,value);},removeItem:(key:string)=>storage.delete(key)},localStorage:{setItem(){assert.fail('authentication persisted');}},console:{log(){assert.fail('credential logged');}},fetch:async(url:string,options:any)=>{
   assert.equal(options.credentials,'same-origin');assert.equal(options.headers?.authorization,undefined);
   if(sessionUnavailable&&url.startsWith('/editorial-review/auth/session'))return {ok:false,status:503,json:()=>({})};
   if(url.startsWith('/api/'))requests.push({url,options});
   if(options.method==='POST'&&url.endsWith('/decisions')){posts.push(JSON.parse(options.body));if(expirePost){expirePost=false;browser.repository.ownerReady=false;}}
   const response=await app.inject({method:options.method??'GET',url,headers:{...options.headers,cookie,origin:browserConfig.origin.origin,'sec-fetch-site':'same-origin'},...(options.body?{payload:options.body}:{})});
   if(dropResponse&&options.method==='POST'){dropResponse=false;throw Error('network');}
   return {ok:response.statusCode<300,status:response.statusCode,json:()=>response.json()};
  }});
 }
 await mount();
 function fill(){for(const form of byId('proposals').all().filter(el=>el.tag==='form')){form.all().find(el=>el.value==='ACCEPT')!.checked=true;form.all().find(el=>el.tag==='textarea')!.value='Motif individuel examiné';}}
 return {app,byId,fill,posts,requests,storage,lifecycle,navigations,packet,setSessionUnavailable(value:boolean){sessionUnavailable=value;},get history(){return history;},get confirmations(){return confirmations;},cancel(){approved=false;},approve(){approved=true;},loseNextResponse(){dropResponse=true;},expireNextPost(){expirePost=true;},async reconnect(){browser.repository.ownerReady=true;cookie=await signInBrowserFixture(browser.auth);await mount();},concurrentDecision(choice:"ACCEPT"|"REJECT"|"CORRECT"="ACCEPT"){const decision=createEditorialReviewDecision(packet,history,{commandId:randomUUID(),proposalId:'p2',dossierHash:packet.dossierHash,storyboardHash:packet.storyboardHash,expectedHead:history.at(-1)?.hash??null,decision:choice,reason:'Motif individuel examiné'},id,'2026-11-05T12:00:00.000Z');history=[...history,decision];}};
}
test('the real review page offers GitHub sign-in and never requests or embeds a technical credential',()=>{
 const {html}=editorialReviewPage();assert.doesNotMatch(html,/Credential OWNER|id="credential"|type="password"|authorization:'Bearer/u);assert.match(html,/Se connecter avec GitHub/u);assert.match(html,/credentials:'same-origin'/u);
});
test('review navigation uses safe ordinal anchors, counts actual proposals and disappears with protected content on logout',async()=>{
 const h=await harness();try{
  const links=h.byId('proposal-nav').all().filter(e=>e.tag==='a');assert.equal(links.length,17);
  assert.equal(links[0]!.href,'#proposal-1');assert.equal(links[16]!.href,'#proposal-17');assert.ok(links[0]!.textContent.includes(h.packet.proposals[0]!.title));
  assert.equal(h.byId('proposals').children[0]!.id,'proposal-1');assert.match(h.byId('progress').textContent,/17 propositions.*0 décisions.*17 à examiner/u);
  assert.equal(h.posts.length,0);await h.byId('logout').click();assert.equal(h.byId('proposal-nav').children.length,0);assert.equal(h.byId('progress').textContent,'');assert.equal(h.byId('proposals').children.length,0);
 }finally{await h.app.close();}
});
test('latest recorded decision and reason are readable in French, with no preselected next decision; revisions count once',async()=>{
 const h=await harness(2);try{
  let form=h.byId('proposals').all().find(e=>e.tag==='form')!;form.all().find(e=>e.value==='CORRECT')!.checked=true;form.all().find(e=>e.tag==='textarea')!.value='Motif visible conservé';await form.submit();
  assert.ok(h.byId('proposals').all().some(e=>e.textContent==='Décision enregistrée : À corriger'));assert.ok(h.byId('proposals').all().some(e=>e.textContent==='Motif enregistré : Motif visible conservé'));
  assert.match(h.byId('progress').textContent,/2 propositions.*1 décision enregistrée.*1 à examiner/u);assert.equal(h.byId('proposals').all().filter(e=>e.tag==='input'&&e.checked).length,0);
  form=h.byId('proposals').all().find(e=>e.tag==='form')!;form.all().find(e=>e.value==='ACCEPT')!.checked=true;form.all().find(e=>e.tag==='textarea')!.value='Motif révisé explicite';await form.submit();
  assert.equal(h.history.length,2);assert.match(h.byId('progress').textContent,/2 propositions.*1 décision enregistrée.*1 à examiner/u);assert.ok(h.byId('proposals').all().some(e=>e.textContent==='Décision enregistrée : Acceptée'));
 }finally{await h.app.close();}
});
test('presentation styles are local and admitted only by their exact CSP hash',()=>{
 const page=editorialReviewPage(),styles=page.html.match(/<style>([\s\S]*?)<\/style>/u)?.[1];assert.ok(styles);
 assert.ok(page.csp.includes("style-src 'sha256-"+createHash('sha256').update(styles).digest('base64')+"'"));assert.doesNotMatch(page.csp,/unsafe-inline/u);assert.doesNotMatch(page.html,/<link[^>]+href="https?:/u);
});
test('navigation-cache restoration refreshes authority and reconciles an uncertain command without duplicate decision',async()=>{
 const h=await harness(1);try{h.fill();h.loseNextResponse();await h.byId('batch').submit();assert.equal(h.storage.size,1);h.lifecycle.get('pagehide')!();assert.equal(h.byId('proposals').children.length,0);await h.lifecycle.get('pageshow')?.({persisted:true});assert.equal(h.byId('proposals').children.length,1);assert.equal(h.history.length,1);assert.equal(h.posts.length,1);assert.equal(h.storage.size,0);}finally{await h.app.close();}
});
test('a healthy refresh restores sign-in after a transient unavailable response',async()=>{
 const h=await harness(1);try{h.setSessionUnavailable(true);await h.byId('access').submit();assert.equal(h.byId('login').disabled,true);h.setSessionUnavailable(false);await h.byId('access').submit();assert.equal(h.byId('login').disabled,false);assert.equal(h.byId('proposals').children.length,1);}finally{await h.app.close();}
});
test('served page executes same-origin authenticated requests, escapes content and persists only explicit individual decisions',async()=>{
 const h=await harness(1);try{
  assert.equal(h.requests.length,1);assert.equal(h.byId('proposals').all().find(el=>el.tag==='h2')?.textContent,'p1 — '+h.packet.proposals[0]!.title);
  assert.ok(h.byId('proposals').all().some(el=>el.textContent==='Aucune décision OWNER.'));
  let form=h.byId('proposals').all().find(el=>el.tag==='form')!;assert.equal(form.all().filter(el=>el.tag==='input'&&el.checked).length,0);
  await form.submit();assert.equal(h.requests.length,1);
  form.all().find(el=>el.value==='CORRECT')!.checked=true;form.all().find(el=>el.tag==='textarea')!.value='Correction argumentée';
  h.cancel();await form.submit();assert.equal(h.requests.length,1,'cancelled confirmation emits no POST');
  h.approve();await form.submit();assert.equal(h.requests.length,3);assert.equal(h.history.length,1);
  const post=h.requests[1]!;assert.equal(post.options.redirect,'error');assert.equal(post.options.mode,'same-origin');assert.equal(post.options.cache,'no-store');assert.equal(post.options.headers.authorization,undefined);assert.match(post.options.headers['x-csrf-token'],/^[0-9a-f]{64}$/u);
  const sent=JSON.parse(post.options.body);assert.equal(sent.command.decision,'CORRECT');assert.equal(sent.command.reason,'Correction argumentée');assert.equal(sent.command.expectedHead,null);assert.equal(sent.command.dossierHash,h.packet.dossierHash);assert.equal(sent.command.storyboardHash,h.packet.storyboardHash);assert.equal(sent.workspaceId,id);assert.equal(sent.channelProfileId,channelProfileId);assert.equal(sent.command.actorId,undefined);
  await h.byId('access').submit();assert.ok(h.byId('proposals').all().some(el=>el.textContent==='Décision enregistrée : À corriger'));
  h.lifecycle.get('pagehide')!();assert.equal(h.byId('proposals').children.length,0);assert.equal(h.storage.size,0);
 }finally{await h.app.close();}
});
test('batch requires every undecided proposal examined and one confirmation, preserves 17 individual proofs and skips recorded decisions',async()=>{
 const h=await harness();try{
  await h.byId('batch').submit();assert.equal(h.posts.length,0);assert.equal(h.confirmations,0);
  h.fill();h.cancel();await h.byId('batch').submit();assert.equal(h.posts.length,0);assert.equal(h.confirmations,1);
  h.approve();await h.byId('batch').submit();assert.equal(h.history.length,17);assert.equal(h.confirmations,2);assert.equal(h.posts.length,17);assert.equal(new Set(h.posts.map(p=>p.command.commandId)).size,17);
  for(let i=0;i<17;i++){assert.equal(h.posts[i].command.expectedHead,i===0?null:h.history[i-1]!.hash);assert.equal(h.history[i]!.proposalId,'p'+(i+1));assert.equal(h.history[i]!.actorId,browserConfig.ownerId);}
  await h.byId('batch').submit();assert.equal(h.posts.length,17);assert.equal(h.confirmations,2);assert.equal(h.storage.size,0);
 }finally{await h.app.close();}
});
test('batch stops on an uncertain result and retries the exact command before continuing without duplicate decisions',async()=>{
 const h=await harness(3);try{h.fill();h.loseNextResponse();await h.byId('batch').submit();assert.equal(h.posts.length,1);assert.equal(h.history.length,1);assert.equal(h.storage.size,1);
  await h.byId('batch').submit();assert.equal(h.history.length,3);assert.equal(h.posts.length,4);assert.deepEqual(h.posts[0],h.posts[1]);assert.equal(h.storage.size,0);
 }finally{await h.app.close();}
});
test('a definitive concurrent conflict is reconciled by reload before a freshly confirmed command uses the current head',async()=>{
 const h=await harness(2);try{h.fill();h.concurrentDecision();await h.byId('batch').submit();assert.equal(h.posts.length,1);assert.equal(h.history.length,1);
  await h.byId('access').submit();h.fill();await h.byId('batch').submit();assert.equal(h.history.length,2);assert.equal(h.posts.length,2);assert.notEqual(h.posts[0].command.commandId,h.posts[1].command.commandId);assert.equal(h.posts[1].command.expectedHead,h.history[0]!.hash);
 }finally{await h.app.close();}
});
test('individual choices and reasons plus collective confirmation suffice without a redundant acknowledgment per proposal',async()=>{
 const h=await harness(2);try{h.fill();await h.byId('batch').submit();assert.equal(h.history.length,2);assert.equal(h.confirmations,1);}finally{await h.app.close();}
});
test('reconnection preserves uncertain command IDs and reconciles already durable decisions without inventing a replacement',async()=>{
 const h=await harness(2);try{
  h.fill();h.expireNextPost();await h.byId('batch').submit();assert.equal(h.history.length,0);assert.equal(h.storage.size,1);assert.equal(h.byId('proposals').children.length,0);
  await h.reconnect();h.fill();await h.byId('batch').submit();assert.equal(h.history.length,2);assert.deepEqual(h.posts[0],h.posts[1]);assert.equal(h.storage.size,0);
 }finally{await h.app.close();}
 const c=await harness(2);try{c.fill();c.loseNextResponse();await c.byId('batch').submit();assert.equal(c.history.length,1);await c.reconnect();assert.equal(c.storage.size,0);c.fill();await c.byId('batch').submit();assert.equal(c.history.length,2);assert.equal(c.posts.length,2);}finally{await c.app.close();}
});

test('ninety-four pedagogical exceptions can share one examined reason and one confirmation while retaining individual decisions',async()=>{
 const h=await harness(94,true);try{
 const controls=h.byId('proposals').all();
 const apply=controls.find(el=>el.tag==='button'&&el.textContent==='Appliquer aux exceptions restantes examinées');
 assert.ok(apply,'group preparation control must exist for exact variety exceptions');
 const reason=controls.find(el=>el.tag==='textarea'&&el.name==='exception-reason')!;
 reason.value='Comparaisons pédagogiques du storyboard exact, toutes examinées.';
 await apply.listeners.get('click')!({preventDefault(){}});
 assert.equal(h.posts.length,0);assert.equal(h.requests.length,1);assert.equal(h.confirmations,0);assert.equal(h.storage.size,0);
 await h.byId('batch').submit();assert.equal(h.confirmations,1);assert.equal(h.history.length,94);
 assert.equal(new Set(h.history.map(d=>d.commandId)).size,94);
 for(let i=0;i<94;i++){assert.equal(h.posts[i].command.expectedHead,i===0?null:h.history[i-1]!.hash);assert.equal(h.history[i]!.proposalId,'p'+(i+1));assert.equal(h.history[i]!.actorId,browserConfig.ownerId);assert.match(h.requests[i+1]!.options.headers['x-csrf-token'],/^[0-9a-f]{64}$/u);}
 assert.ok(h.history.every(d=>d.reason===reason.value&&d.decision==='ACCEPT'));
 await h.byId('batch').submit();assert.equal(h.confirmations,1);assert.equal(h.posts.length,94);
 }finally{await h.app.close();}
});
test('exception group preparation is unavailable for the seventeen ordinary editorial decisions',async()=>{
 const h=await harness();try{assert.equal(h.byId('proposals').all().some(el=>el.textContent==='Appliquer aux exceptions restantes examinées'),false);}finally{await h.app.close();}
});

for(const previous of ['REJECT','CORRECT'] as const)test('an explicitly examined exception group can revise prior '+previous+' without approving ordinary editorial decisions',async()=>{
 const h=await harness(2,true);try{
 h.concurrentDecision(previous);await h.byId('access').submit();
 const controls=h.byId('proposals').all(),apply=controls.find(el=>el.textContent==='Appliquer aux exceptions restantes examinées')!;
 assert.ok(apply,'group preparation control must exist for explicit revisions');
 controls.find(el=>el.tag==='textarea'&&el.name==='exception-reason')!.value='Nouvel examen collectif des justifications exactes.';
 await apply.click();assert.equal(h.posts.length,0);h.cancel();await h.byId('batch').submit();assert.equal(h.posts.length,0);h.approve();await h.byId('batch').submit();
 assert.equal(h.confirmations,2);assert.equal(h.history.length,3);
 assert.equal(h.history.filter(d=>d.proposalId==='p2').at(-1)?.decision,'ACCEPT');
 }finally{await h.app.close();}
});
