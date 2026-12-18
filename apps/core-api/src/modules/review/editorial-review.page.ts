import { createHash } from "node:crypto";

// Static script: durable content is always inserted as text, never HTML.
export const editorialReviewClientScript = String.raw`
(async () => {
  'use strict';
  const byId = id => document.getElementById(id);
  const context = new URLSearchParams(window.location.search);
  const workspaceId = context.get('workspaceId'), channelProfileId = context.get('channelProfileId'), reviewSetId = context.get('reviewSetId');
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  let csrfToken = '', ownerId = '', snapshot = null, busy = false, editors = [], loginAvailable = true;
  const pending = new Map(), rejected = new Set();
  const status = message => { byId('status').textContent = message; };
  const node = (tag, text) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const decisionLabel = value => ({ACCEPT:'Acceptée',CORRECT:'À corriger',REJECT:'Rejetée'})[value] || value;
  function clearPresentation(){snapshot=null;editors=[];byId('proposals').replaceChildren();byId('proposal-nav').replaceChildren();byId('progress').textContent='';byId('hashes').textContent='';}
  if (![workspaceId,channelProfileId,reviewSetId].every(value => typeof value === 'string' && uuid.test(value))) {
    status('Lien de revue incomplet ou invalide.'); byId('load').disabled = true; byId('batch-submit').disabled = true; return;
  }
  const endpoint = '/api/v1/editorial-review-sets/' + reviewSetId;
  const authQuery = new URLSearchParams({workspaceId,channelProfileId,reviewSetId});
  const storageKey = 'mpf.editorial.pending.v1:'+workspaceId+':'+channelProfileId+':'+reviewSetId;
  const lock = value => { busy=value;byId('login').disabled=value||!loginAvailable;byId('logout').disabled=value;byId('load').disabled=value;byId('batch-submit').disabled=value;for(const editor of editors)editor.submit.disabled=value; };
  function persistPending(){if(pending.size)sessionStorage.setItem(storageKey,JSON.stringify({ownerId,commands:[...pending.values()]}));else sessionStorage.removeItem(storageKey);}
  function restorePending(){
    const raw=sessionStorage.getItem(storageKey);if(!raw)return;
    if(raw.length>2000000)throw new Error('État en attente non vérifiable.');
    const stored=JSON.parse(raw);
    if(!stored||stored.ownerId!==ownerId||!Array.isArray(stored.commands)||stored.commands.length>100)throw new Error('Les choix en attente doivent être réconciliés avec leur OWNER initial.');
    for(const c of stored.commands){
      if(!c||Object.keys(c).sort().join(',')!==['commandId','proposalId','dossierHash','storyboardHash','expectedHead','decision','reason'].sort().join(',')||!uuid.test(c.commandId)||typeof c.proposalId!=='string'||!['ACCEPT','CORRECT','REJECT'].includes(c.decision)||typeof c.reason!=='string'||!c.reason.trim()||c.reason.length>10000||!/^[0-9a-f]{64}$/.test(c.dossierHash)||!/^[0-9a-f]{64}$/.test(c.storyboardHash)||(c.expectedHead!==null&&!/^[0-9a-f]{64}$/.test(c.expectedHead)))throw new Error('État en attente non vérifiable.');
      pending.set(c.proposalId,c);
    }
  }
  async function request(url, body) {
    const response = await fetch(url, {method:body === undefined?'GET':'POST',mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',headers:{'x-correlation-id':crypto.randomUUID(),...(body===undefined?{}:{'content-type':'application/json','x-csrf-token':csrfToken})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    if (!response.ok) {
      if(response.status===401){csrfToken='';clearPresentation();byId('login').hidden=false;byId('logout').hidden=true;}
      const error=new Error(response.status===409?'Conflit de version : rechargez la revue avant une nouvelle décision.':response.status===401?'Connectez-vous avec GitHub pour ouvrir votre revue.':'Requête refusée. Vérifiez votre accès OWNER et rechargez la revue.');error.responseStatus=response.status;throw error;
    }
    return response.json();
  }
  async function record(proposal, decision, reason) {
    const data={proposalId:proposal.id,dossierHash:snapshot.set.dossierHash,storyboardHash:snapshot.set.storyboardHash,decision,reason};
    let command=pending.get(proposal.id);
    if(command && Object.keys(data).some(key=>command[key]!==data[key])) throw new Error('Résultat incertain : réconciliez ou rejouez le choix exact avant de le modifier.');
    if(!command) { command={commandId:crypto.randomUUID(),...data,expectedHead:snapshot.head}; pending.set(proposal.id,command); }
    persistPending();
    let result;
    try { result=await request(endpoint+'/decisions',{workspaceId,channelProfileId,command}); }
    catch(error) { if(error.responseStatus===409) rejected.add(proposal.id); throw error; }
    if(result.commandId!==command.commandId || result.proposalId!==proposal.id || result.expectedHead!==command.expectedHead || typeof result.hash!=='string') throw new Error('Accusé non vérifiable : réconciliez la revue.');
    pending.delete(proposal.id); rejected.delete(proposal.id); persistPending();
    snapshot={...snapshot,history:[...snapshot.history,result],head:result.hash,count:snapshot.count+1};
  }
  async function load() {
    snapshot = await request(endpoint+'?'+new URLSearchParams({workspaceId,channelProfileId}));
    const set = snapshot.set;
    if (set.id!==reviewSetId || set.workspaceId!==workspaceId || set.channelProfileId!==channelProfileId) throw new Error('Contexte de revue différent.');
    // A durable read can reconcile a lost receipt; never invent a new command for it.
    for(const [id,command] of pending) {
      if(command.dossierHash!==set.dossierHash||command.storyboardHash!==set.storyboardHash)throw new Error('Le dossier des choix en attente a changé. Réconciliation nécessaire.');
      const durable=snapshot.history.find(item=>item.commandId===command.commandId);
      if((durable && Object.keys(command).every(key=>durable[key]===command[key])) || (!durable && rejected.has(id))) { pending.delete(id); rejected.delete(id); }
    }
    persistPending();
    byId('hashes').textContent = 'Dossier SHA-256 : '+set.dossierHash+' | Storyboard SHA-256 : '+set.storyboardHash;
    const recorded=set.proposals.filter(p=>snapshot.history.some(item=>item.proposalId===p.id)).length;
    byId('progress').textContent=set.proposals.length+' propositions · '+recorded+' décision'+(recorded===1?'':'s')+' enregistrée'+(recorded===1?'':'s')+' · '+(set.proposals.length-recorded)+' à examiner';
    const list = byId('proposals'), navigation=byId('proposal-nav');list.replaceChildren();navigation.replaceChildren();editors=[];
    for (const [index,proposal] of set.proposals.entries()) {
      const article=node('article');article.className='proposal-card';article.id='proposal-'+(index+1);
      const heading=node('h2',proposal.id+' — '+proposal.title);heading.id=article.id+'-title';article.setAttribute('aria-labelledby',heading.id);
      const kind=node('p',({RETOUCH:'Retouche proposée',JUSTIFICATION:'Justification éditoriale'})[proposal.kind]||proposal.kind);kind.className='eyebrow';
      const explanation=node('p',proposal.detail);explanation.className='explanation';
      const advice=node('div');advice.className='prepared-advice';advice.append(node('strong','Avis préparatoire : '+(proposal.advice==='FAVORABLE'?'favorable':proposal.advice)),node('p','Source : '+proposal.adviceSource));
      article.append(kind,heading,explanation,advice);
      const history=snapshot.history.filter(item=>item.proposalId===proposal.id);
      const current=history.at(-1),state=node('p',current?'Décision enregistrée : '+decisionLabel(current.decision):'Aucune décision OWNER.');state.className=current?'decision-state recorded':'decision-state';article.append(state);
      if(current){const reason=node('p','Motif enregistré : '+current.reason);reason.className='recorded-reason';article.append(reason);}
      const jump=node('a',(index+1)+'. '+proposal.title+' — '+(current?decisionLabel(current.decision):'À examiner'));jump.href='#'+article.id;navigation.append(jump);
      const details=node('details');details.append(node('summary','Historique vérifiable ('+history.length+')'));
      details.className='history';
      for(const item of history) details.append(node('p',item.decision+' — '+item.reason+' — Acteur : '+item.actorId+' — '+item.decidedAt+' — Hash : '+item.hash));
      article.append(details);
      const uncertain=pending.get(proposal.id);
      if(uncertain){
        article.append(node('p','Choix en attente de réconciliation : '+uncertain.decision+' — '+uncertain.reason));
        const replay=node('button','Rejouer exactement ce choix en attente');replay.type='button';article.append(replay);
        replay.addEventListener('click',async()=>{if(busy||!window.confirm('Rejouer exactement '+uncertain.decision+' pour '+proposal.id+' ?'))return;lock(true);try{await record(proposal,uncertain.decision,uncertain.reason);await load();}catch(error){status(error.message);}finally{lock(false);}});
      }
      const form=node('form'), fieldset=node('fieldset');fieldset.append(node('legend',history.length?'Réviser cette décision si nécessaire':'Votre décision individuelle'));
      const inputs=[];
      for (const [value,label] of [['ACCEPT','Accepter'],['CORRECT','Corriger'],['REJECT','Rejeter']]) {
        const input=node('input');input.type='radio';input.name='decision';input.value=value;input.required=true;inputs.push(input);
        const labelNode=node('label');labelNode.className='choice';labelNode.append(input,node('span',label));fieldset.append(labelNode);
      }
      const reason=node('textarea');reason.name='reason';reason.required=true;reason.maxLength=10000;reason.placeholder='Expliquez votre décision…';
      const reasonLabel=node('label','Justification obligatoire');reasonLabel.className='reason-field';reasonLabel.append(reason);fieldset.append(reasonLabel);
      const submit=node('button','Confirmer cette décision');submit.type='submit';fieldset.append(submit);form.append(fieldset);article.append(form);list.append(article);
      const directions=node('div');directions.className='proposal-directions';
      if(index>0){const previous=node('a','← Proposition précédente');previous.href='#proposal-'+index;directions.append(previous);}
      if(index<set.proposals.length-1){const next=node('a','Proposition suivante →');next.href='#proposal-'+(index+2);directions.append(next);}
      article.append(directions);
      editors.push({proposal,form,reason,submit,inputs});
      form.addEventListener('submit',async event=>{
        event.preventDefault();if(busy)return;
        const selected=form.querySelector('input[name="decision"]:checked'), explanation=reason.value.trim();
        if(!selected || !explanation) {status('Choisissez une décision et saisissez une justification.');return;}
        if(!window.confirm('Confirmer '+selected.value+' pour '+proposal.id+' — '+proposal.title+' ?\nJustification : '+explanation)) return;
        lock(true);
        try {await record(proposal,selected.value,explanation);await load();status('Décision individuelle enregistrée. REVIEW et validations séparées restent applicables.');}
        catch(error){status(error.message);}finally{lock(false);}
      });
    }
    if(set.variety) {
      const group=node('fieldset');group.append(node('legend','Exceptions pédagogiques — préparation groupée après examen'));
      group.append(node('p','Examinez les scènes, images et règles ci-dessus. Un motif commun peut préparer les exceptions restantes ; la confirmation finale conserve une décision individuelle par proposition.'));
      const common=node('textarea');common.name='exception-reason';common.maxLength=10000;
      const label=node('label','Justification commune aux exceptions examinées');label.append(common);group.append(label);
      const apply=node('button','Appliquer aux exceptions restantes examinées');apply.type='button';group.append(apply);list.append(group);
      apply.addEventListener('click',()=>{
        if(busy)return;
        const reason=common.value.trim();if(!reason){status('Saisissez la justification du groupe examiné.');return;}
        for(const editor of editors) {
          if(snapshot.history.filter(item=>item.proposalId===editor.proposal.id).at(-1)?.decision==='ACCEPT')continue;
          for(const input of editor.inputs)input.checked=input.value==='ACCEPT';
          editor.reason.value=reason;
        }
        status('Choix préparés pour les exceptions examinées. Confirmez le groupe pour enregistrer les preuves individuelles. Aucune production lancée.');
      });
    }
    status('Revue chargée depuis le registre durable. Les décisions déjà enregistrées ne sont pas redemandées.');
  }
  byId('batch').addEventListener('submit',async event=>{
    event.preventDefault();if(busy || !snapshot)return;
    const choices=[];
    for(const editor of editors) {
      const selected=editor.form.querySelector('input[name="decision"]:checked'), reason=editor.reason.value.trim();
      const previous=snapshot.history.filter(item=>item.proposalId===editor.proposal.id).at(-1);
      if(!selected && !reason && previous)continue;
      if(!selected || !reason) {status('Examinez chaque proposition restante, choisissez sa décision et justifiez-la.');return;}
      if(previous && previous.decision===selected.value && previous.reason===reason)continue;
      choices.push({proposal:editor.proposal,decision:selected.value,reason});
    }
    if(!choices.length){status('Toutes les décisions sont déjà enregistrées ; aucune répétition.');return;}
    if(!window.confirm('Confirmer les '+choices.length+' décisions examinées ?\n'+choices.map(c=>c.proposal.id+' — '+c.decision+' : '+c.reason).join('\n')+'\nEnregistrement individuel dans Core ; aucun lancement de production.'))return;
    lock(true);
    try {
      for(const choice of choices) await record(choice.proposal,choice.decision,choice.reason);
      await load();status('Décisions enregistrées individuellement. Aucune production autorisée ou démarrée.');
    } catch(error){status(error.message+' Le lot est arrêté ; les décisions confirmées restent conservées.');}
    finally{lock(false);}
  });
  byId('access').addEventListener('submit',async event=>{
    event.preventDefault();if(busy)return;await refresh();
  });
  byId('login').addEventListener('click',()=>{if(!busy&&loginAvailable)window.location.assign('/editorial-review/auth/github/start?'+authQuery);});
  byId('logout').addEventListener('click',async()=>{if(busy)return;lock(true);try{await request('/editorial-review/auth/logout',{});csrfToken='';ownerId='';clearPresentation();byId('login').hidden=false;byId('logout').hidden=true;status('Vous êtes déconnecté.');}catch(error){status(error.message);}finally{lock(false);}});
  async function refresh(){
    lock(true);
    try{
      const response=await fetch('/editorial-review/auth/session?'+authQuery,{mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});
      if(response.status===503){loginAvailable=false;throw new Error('La connexion GitHub OWNER doit encore être configurée par l’opérateur.');}
      loginAvailable=true;
      if(!response.ok)throw new Error('Connectez-vous avec GitHub pour ouvrir votre revue.');
      const session=await response.json();if(session.authenticated!==true||!uuid.test(session.userId)||typeof session.csrfToken!=='string'||!/^[0-9a-f]{64}$/.test(session.csrfToken))throw new Error('Session OWNER non vérifiable.');
      ownerId=session.userId;csrfToken=session.csrfToken;byId('login').hidden=true;byId('logout').hidden=false;restorePending();await load();
    }catch(error){csrfToken='';clearPresentation();byId('login').hidden=false;byId('logout').hidden=true;status(error.message);}finally{lock(false);}
  }
  window.addEventListener('pagehide',()=>{csrfToken='';ownerId='';pending.clear();rejected.clear();clearPresentation();});
  window.addEventListener('pageshow',async event=>{if(event.persisted)await refresh();});
  await refresh();
})();`;
const editorialReviewStyles = `
:root{color-scheme:light;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#172235;background:#f4f6fa;font-size:16px;line-height:1.6}
*{box-sizing:border-box}body{margin:0}button,input,textarea{font:inherit}[hidden]{display:none!important}a{color:#203e7e;text-underline-offset:.2em}a:hover{text-decoration-thickness:2px}a,button,textarea,input{scroll-margin-top:2rem}:focus-visible{outline:3px solid #4067bd;outline-offset:4px}
.brand{border-bottom:1px solid #dce2ed;background:#fff;padding:1rem max(1.25rem,calc((100vw - 1200px)/2));font-weight:750;letter-spacing:.02em}.brand span{font-weight:400;color:#49566c;margin-left:.75rem}
main{max-width:1200px;margin:auto;padding:2.5rem 1.5rem 4rem}.hero{max-width:780px;margin-bottom:1.75rem}.eyebrow{font-size:.75rem;text-transform:uppercase;letter-spacing:.1em;font-weight:750;color:#49566c;margin:0 0 .5rem}h1{font-size:clamp(2rem,4vw,2.8rem);line-height:1.15;letter-spacing:-.04em;margin:.25rem 0 1rem}h2{font-size:1.3rem;line-height:1.4;margin:.35rem 0 1rem;overflow-wrap:anywhere}p{margin:.6rem 0 1rem}.intro{color:#49566c;font-size:1.1rem}.access-panel,.notice,.proof,.batch-panel{border:1px solid #dce2ed;border-radius:14px;background:#fff;padding:1.25rem 1.5rem;margin-bottom:1rem}
.access-actions{display:flex;gap:.75rem;align-items:center;flex-wrap:wrap}.access-actions form{margin:0}button{border:1px solid #203e7e;border-radius:8px;background:#203e7e;color:#fff;padding:.65rem 1rem;font-weight:650;cursor:pointer;min-height:44px}button:hover{background:#142b5d}button:disabled{opacity:.55;cursor:wait}#logout,#load{background:#fff;color:#203e7e}#logout:hover,#load:hover{background:#edf1fa}.status{padding:.75rem 0;color:#49566c;min-height:2.75rem}#progress{font-weight:700;margin:0 0 1.5rem}
.review-layout{display:grid;grid-template-columns:250px minmax(0,1fr);gap:1.5rem;align-items:start}.review-sidebar{position:sticky;top:1.25rem;max-height:calc(100vh - 2.5rem);overflow:auto;background:#fff;border:1px solid #dce2ed;border-radius:14px;padding:1.1rem}.review-sidebar h2{font-size:1rem;margin:0 0 .75rem}#proposal-nav{display:grid;gap:.35rem}#proposal-nav a{font-size:.875rem;line-height:1.5;text-decoration:none;padding:.5rem;border-radius:6px;overflow-wrap:anywhere}#proposal-nav a:hover{background:#edf1fa;text-decoration:underline}.notice{background:#fff6dd;border-color:#e5d6ad;color:#604409;font-size:.9rem}.notice p:last-child,.access-panel p:last-child{margin-bottom:0}.proof{font-size:.875rem;background:#fafbfe}summary{cursor:pointer;font-weight:650}#hashes,.history p{overflow-wrap:anywhere;font-size:.8rem;line-height:1.6}
.proposal-card{background:#fff;border:1px solid #dce2ed;border-radius:16px;padding:1.75rem;margin-bottom:1.5rem;box-shadow:0 3px 12px #17223506;scroll-margin-top:1.5rem}.explanation,.recorded-reason{white-space:pre-line;overflow-wrap:anywhere}.prepared-advice{border-left:3px solid #9eacc9;background:#f6f8fc;padding:.8rem 1rem;margin:1.25rem 0;font-size:.9rem}.prepared-advice p{margin:.25rem 0 0;color:#49566c;overflow-wrap:anywhere}.decision-state{font-weight:650;color:#49566c}.decision-state.recorded{color:#12645f}.recorded-reason{background:#edf7f5;padding:.8rem 1rem;border-radius:8px}.history{border-top:1px solid #e4e8f0;padding:1rem 0;margin-top:1rem;color:#49566c}.history summary{font-size:.875rem}
fieldset{border:0;padding:0;margin:1.25rem 0 0}legend{font-weight:700;margin-bottom:.75rem}.choice{display:inline-flex;gap:.5rem;align-items:center;border:1px solid #bdc8db;padding:.6rem .85rem;margin:0 .5rem .6rem 0;border-radius:8px;cursor:pointer;min-height:44px}.choice:has(input:checked){border-color:#203e7e;background:#edf1fa}.choice input{accent-color:#203e7e;width:1rem;height:1rem;margin:0}.reason-field{display:block;font-weight:600;margin:.75rem 0 1rem}textarea{display:block;width:100%;min-height:110px;resize:vertical;border:1px solid #a5b2c9;border-radius:8px;background:#fff;color:#172235;padding:.75rem;margin-top:.4rem;font-weight:400}.proposal-directions{display:flex;flex-wrap:wrap;justify-content:space-between;gap:1rem;border-top:1px solid #e4e8f0;margin-top:1.5rem;padding-top:1rem;font-size:.85rem}.batch-panel{margin-top:1.5rem}.batch-panel p{font-size:.9rem;color:#49566c}footer{color:#49566c;font-size:.8rem;margin-top:2rem}
@media(max-width:800px){main{padding:1.5rem 1rem 2.5rem}.review-layout{grid-template-columns:1fr;gap:1rem}.review-sidebar{position:static;max-height:13rem}.proposal-card{padding:1.25rem}.brand{padding:1rem}.brand span{display:block;margin:.15rem 0 0}.access-panel,.notice,.proof,.batch-panel{padding:1rem}.choice{padding:.6rem}.access-actions>button,.access-actions form,.access-actions form button{width:100%}}`;
export function editorialReviewPage(): {html:string;csp:string} {
  const hash=createHash("sha256").update(editorialReviewClientScript).digest("base64");
  const styleHash=createHash("sha256").update(editorialReviewStyles).digest("base64");
  return {csp:`default-src 'none'; script-src 'sha256-${hash}'; style-src 'sha256-${styleHash}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'`,
    html:`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Revue éditoriale OWNER · MediaPilot Factory</title><style>${editorialReviewStyles}</style></head><body><header class="brand">MediaPilot Factory<span>Revue éditoriale</span></header><main><section class="hero"><p class="eyebrow">Espace OWNER</p><h1>Votre revue éditoriale</h1><p class="intro">Examinez les propositions, consultez les explications et consignez vos décisions.</p></section><section class="access-panel" aria-label="Connexion"><div class="access-actions"><button id="login" type="button">Se connecter avec GitHub</button><button id="logout" type="button" hidden>Se déconnecter</button><form id="access"><button id="load" type="submit">Actualiser la revue</button></form></div><p id="status" class="status" role="status" aria-live="polite">Vérification de votre accès…</p></section><p id="progress" aria-live="polite"></p><div class="review-layout"><aside class="review-sidebar"><h2>Les propositions</h2><nav id="proposal-nav" aria-label="Aller à une proposition"></nav></aside><div><section class="notice" aria-label="Portée de la revue"><strong>Vos décisions portent sur la revue éditoriale.</strong><p>REVIEW — PENDING_REVIEW reste applicable, même après ACCEPT. Un avis favorable ne constitue pas une décision OWNER.</p><p>Rights, miniature, master et production restent des validations séparées. Cette revue ne lance aucun workflow et n’accorde aucun usage média ni PASS.</p></section><details class="proof"><summary>Empreintes du dossier et du storyboard</summary><p id="hashes"></p></details><section id="proposals" aria-label="Propositions"></section><form id="batch" class="batch-panel"><h2>Confirmation des décisions examinées</h2><p>Choisissez et justifiez chaque décision restante, puis confirmez collectivement les avoir examinées. Core conserve les preuves individuelles. En cas d’interruption, le lot s’arrête et les décisions acquises restent enregistrées.</p><button id="batch-submit" type="submit">Confirmer les décisions examinées</button></form></div></div><footer>Validation éditoriale uniquement · Aucun lancement de production.</footer></main><script>${editorialReviewClientScript}</script></body></html>`};
}
