import { createHash } from "node:crypto";

import { officialSubtitleRenderPolicyV1 } from "@mediapilot/domain";

import { studioBrand, studioEditingVisual, studioTheme as style } from "./studio.theme.js";

const script = `
const status = document.querySelector("#status");
const workspace = document.querySelector("#workspace");
const login = document.querySelector("#login");
const content = document.querySelector("#content");
const youtubeOrigin = workspace.dataset.youtubeOrigin;
const base = location.pathname === "/admin/cockpit" ? "/admin/cockpit" : "/cockpit";
const api = "/api/v1/cockpit";
const supertonicF1ProfileKey = "supertonic-f1-fr-v1";
const views = new Map([
  ["overview", ["Accueil", "⌂", "Les décisions à prendre et les vidéos à suivre."]],
  ["videos", ["Mes vidéos", "▤", "Retrouvez vos sujets, vos aperçus et vos documentaires."]],
  ["productions", ["Productions", "◷", "Suivez le montage et reprenez le travail lorsqu’une action est nécessaire."]],
  ["channels", ["Mes chaînes", "▦", "Gérez vos profils, vos budgets et vos connexions YouTube."]],
  ["agents", ["Agents", "◎", "Les 13 métiers mutualisés et les preuves de travail des productions."]],
]);
const labels = {
  ACTIVE:"Active", PAUSED:"En pause", DRAFT:"Brouillon", ONBOARDING:"Configuration",
  ARCHIVED:"Archivée", COMPLETED:"Terminée", SUCCEEDED:"Réussi", READY:"Prêt à visionner", FAILED:"Échec · action nécessaire",
  RUNNING:"En cours", PENDING:"En attente", REVIEW:"À examiner", APPROVED:"Validé", REJECTED:"Rejeté",
  IN_PRODUCTION:"En production", RESEARCHING:"Préparation en cours", READY_FOR_REVIEW:"Master à examiner", WAITING_REVIEW:"En attente de revue",
  BLOCKED:"Action nécessaire", CANCELED:"Annulé", CONFIRMED:"Constaté", ESTIMATED:"Estimé", ADJUSTMENT:"Ajustement",
  ACCEPT:"Accepté", CORRECT:"À corriger", REJECT:"Refusé", VERIFIED:"Vérifié",
  PRIVATE:"Privée", PUBLIC:"Publique", UNLISTED:"Non répertoriée", PUBLISHED:"Publié", UNKNOWN:"À réconcilier",
};
const phases = [
  ["Préparation",["editorial.","review.script"]], ["Narration",["media.generate_voice"]],
  ["Médias",["media.resolve_assets","media.","render.plan"]], ["Montage",["render.","video.","final."]],
  ["Vérification",["quality.","media.thumbnail","review.production"]],
  ["Vidéo disponible",["platform."]],
];
const stepLabel = {
  "editorial.generate_script":"Préparer le script", "review.script":"Examiner le script",
  "media.generate_voice":"Synthétiser la narration", "media.resolve_assets":"Préparer les médias",
  "media.thumbnail":"Préparer les miniatures", "review.production":"Examiner le documentaire",
  "quality.run":"Contrôler la qualité", "platform.upload":"Publication",
};
const getLabel = (value) => labels[value] ?? "Indisponible";
const time = (value) => value ? new Date(value).toLocaleString("fr-FR", {dateStyle:"short",timeStyle:"short"}) : "Indisponible";
const duration = (ms) => Number.isFinite(Number(ms)) && ms !== null && ms !== undefined
  ? Math.floor(Number(ms) / 60000) + " min " + String(Math.floor(Number(ms) / 1000) % 60).padStart(2,"0") + " s" : "Durée indisponible";
const money = (minor,currency) => minor !== null && minor !== undefined && Number.isFinite(Number(minor)) && /^[A-Z]{3}$/.test(currency ?? "")
  ? new Intl.NumberFormat("fr-FR", {style:"currency",currency,currencyDisplay:"code"}).format(Number(minor) / 100) : "Indisponible";
let session;
let workspaceId;
function make(name, text, className) {
  const node = document.createElement(name);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function link(text, href) {
  const node = make("a", text);
  node.href = href;
  return node;
}
function action(text, href, secondary = false) {
  const node = link(text,href);
  node.className = secondary ? "action secondary" : "action";
  return node;
}
function createRoute(view) { return local(view) + "&nouveau=1"; }
function titleBlock(title, description, actions = []) {
  const node = make("header",undefined,"view-heading");
  const words = make("div");
  words.append(make("h1",title));
  if (description) words.append(make("p",description,"muted"));
  node.append(words);
  if (actions.length) node.append(actionGroup(actions));
  return node;
}
function actionGroup(actions) {
  const group = make("div",undefined,"actions");
  group.append(...actions);
  return group;
}
function disclosure(title, ...children) {
  const node = make("details",undefined,"panel technical");
  node.append(make("summary",title),...children);
  return node;
}
function badge(value) {
  const node = make("span",getLabel(value),"badge");
  if (["CONFIRMED","SUCCEEDED","ACTIVE","APPROVED","READY","PUBLISHED"].includes(value)) node.dataset.tone = "good";
  else if (["BLOCKED","FAILED","REJECTED","UNKNOWN"].includes(value)) node.dataset.tone = "alert";
  else if (["DRAFT","PAUSED","PENDING"].includes(value)) node.dataset.tone = "quiet";
  return node;
}
function phaseIndex(key) {
  if (!key) return -1;
  const exact = phases.findIndex(([,patterns])=>patterns.includes(key));
  return exact >= 0 ? exact : phases.findIndex(([,patterns])=>patterns.some(pattern=>pattern.endsWith(".") && key.startsWith(pattern)));
}
function phaseLabel(key) { return stepLabel[key] ?? phases[phaseIndex(key)]?.[0] ?? "Étape indisponible"; }
function empty(title, guidance, next) {
  const node = make("section",undefined,"empty-state");
  node.append(make("h3",title),make("p",guidance,"muted"));
  if (next) node.append(next);
  return node;
}
function detailTabs(sections, preferred) {
  const wrapper = make("div"), tabs = make("div",undefined,"tabs");
  tabs.setAttribute("role","tablist"); tabs.setAttribute("aria-label","Sections de la fiche");
  wrapper.append(tabs);
  const buttons = sections.map(([key,label,region])=>{
    const button = make("button",label);
    button.id = "tab-" + key; button.type = "button"; button.setAttribute("role","tab");
    region.id = "section-" + key; region.setAttribute("role","tabpanel"); region.tabIndex = 0;
    button.setAttribute("aria-controls",region.id); region.setAttribute("aria-labelledby",button.id);
    tabs.append(button); wrapper.append(region); return button;
  });
  function activate(index,focus) {
    buttons.forEach((button,position)=>{
      button.setAttribute("aria-selected",String(index === position));
      button.tabIndex = index === position ? 0 : -1;
      sections[position][2].hidden = index !== position;
    });
    if (focus) buttons[index].focus();
  }
  buttons.forEach((button,index)=>{
    button.addEventListener("click",()=>activate(index,false));
    button.addEventListener("keydown",event=>{
      const positions = {ArrowLeft:(index-1+buttons.length)%buttons.length,ArrowRight:(index+1)%buttons.length,Home:0,End:buttons.length-1};
      if (positions[event.key] === undefined) return;
      event.preventDefault(); activate(positions[event.key],true);
    });
  });
  activate(Math.max(0,sections.findIndex(([key])=>key === preferred)),false);
  return wrapper;
}
function studioPlayer(url, audio = false, poster) {
  const container = make("div");
  const player = make(audio ? "audio" : "video",undefined,audio ? "preview-audio" : "master-preview");
  player.controls = true; player.preload = "none";
  if (!audio) { player.playsInline = true; if (poster) player.poster = poster; }
  player.setAttribute("aria-label",audio ? "Écouter la narration" : "Lire le documentaire");
  player.src = url;
  const notice = make("p",undefined,"warning"); notice.setAttribute("role","status");
  player.addEventListener("error",()=>{ notice.textContent = "Le fichier est indisponible. Rechargez la page ou consultez la production."; });
  container.append(player,notice);
  return container;
}
function local(view, id, filterStatus, offset) {
  const params = new URLSearchParams({vue:view});
  if (id) params.set("detail", id);
  if (filterStatus) params.set("etat", filterStatus);
  if (offset > 0) params.set("page", String(offset));
  return base + "?" + params;
}
function panel(title) {
  const node = make("section", undefined, "panel");
  node.append(make("h3", title));
  return node;
}
function table(container, columns, rows, empty) {
  if (!rows.length) {
    container.append(make("p", empty, "muted"));
    return;
  }
  const wrap = make("div", undefined, "table-wrap");
  const element = make("table"), head = element.createTHead(), row = head.insertRow();
  for (const column of columns) {
    const cell = make("th", column);
    cell.scope = "col";
    row.append(cell);
  }
  const body = element.createTBody();
  for (const values of rows) {
    const tr = body.insertRow();
    for (const value of values) {
      const td = tr.insertCell();
      if (value instanceof Node) td.append(value);
      else td.textContent = String(value ?? "—");
    }
  }
  wrap.append(element);
  container.append(wrap);
}
async function request(path, payload, method = "POST", correlationId) {
  const options = {credentials:"same-origin",cache:"no-store"};
  if (payload !== undefined) {
    options.method = method;
    options.headers = {"content-type":"application/json","x-csrf-token":session.csrfToken,"x-correlation-id":correlationId ?? crypto.randomUUID()};
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(path, options).catch(()=>{
    throw new Error("La connexion a été interrompue. Vérifiez le réseau avant de réessayer.");
  });
  const data = await response.json().catch(()=>({}));
  if (!response.ok) {
    if (response.status === 401) location.replace(base);
    const error = new Error(errorMessage(data.error?.code,response.status));
    error.status = response.status;
    error.code = data.error?.code;
    error.field = data.error?.field;
    throw error;
  }
  return data;
}
function errorMessage(code, httpStatus) {
  if (httpStatus === 429 || /RATE_LIMIT|QUOTA_EXHAUSTED/.test(code ?? "")) return "La limite temporaire d’utilisation est atteinte. Votre travail enregistré est conservé. Réessayez lorsque le service sera de nouveau disponible.";
  if (httpStatus === 401) return "Votre session a expiré. Reconnectez-vous pour continuer.";
  if (httpStatus === 403) return "Votre session ne permet pas cette action. Vérifiez que vous êtes connecté au compte administrateur.";
  if (httpStatus === 404) return "Cet élément est indisponible. Revenez à la liste pour vérifier son état.";
  if (httpStatus === 409) return "Cet élément a changé. Rechargez la page pour voir son nouvel état.";
  if (httpStatus === 422) return "Certaines informations sont manquantes ou ne respectent pas les règles. Vérifiez le formulaire.";
  return "Cette action est momentanément indisponible. Vous pouvez réessayer depuis cette page.";
}
function listFilter(view, current, filters, channelOptions = []) {
  const form = make("form",undefined,"toolbar");
  form.action = base;
  if (view === "videos") form.setAttribute("role","search");
  const hidden = make("input");
  hidden.type = "hidden"; hidden.name = "vue"; hidden.value = view;
  form.append(hidden);
  if (view === "videos") {
    const params = new URLSearchParams(location.search);
    const search = formField(form,"Rechercher par titre",params.get("q"),{type:"search",maxLength:100,placeholder:"Ex. Apollo 11"});
    search.name = "q";
    const channelLabel = make("label","Chaîne");
    const channel = make("select"); channel.name = "chaine";
    channel.append(new Option("Toutes les chaînes",""));
    for (const item of channelOptions) channel.append(new Option(item.name,item.id));
    channel.value = params.get("chaine") ?? "";
    channelLabel.append(channel); form.append(channelLabel);
  }
  const label = make("label", "Statut");
  const select = make("select");
  select.name = "etat";
  for (const id of ["", ...filters]) {
    const option = new Option(id ? getLabel(id) : "Tous les statuts", id);
    option.selected = current === id;
    select.append(option);
  }
  label.append(select);
  const submit = make("button","Filtrer","secondary");
  form.append(label,submit);
  return form;
}
function pagination(view, filter, offset, next) {
  const bar = make("div",undefined,"actions");
  const current = new URLSearchParams(location.search);
  const locationForPage = (page) => {
    const url = new URL(local(view,undefined,filter,page), location.origin);
    for (const key of ["q","chaine"]) if (view === "videos" && current.get(key)) url.searchParams.set(key,current.get(key));
    return url.pathname + url.search;
  };
  if (offset > 0) bar.append(action("Page précédente",locationForPage(Math.max(0,offset-25)),true));
  if (next !== null) bar.append(action("Page suivante",locationForPage(next),true));
  if (bar.childElementCount) content.append(bar);
}
function details(view, id, title) {
  return link(title, local(view, id));
}
function commandForm(label, labelsAndValues, callback, maximumReasonLength = 1024) {
  const form = make("form",undefined,"panel");
  form.append(make("h3",label));
  const field = make("label","Motif");
  const reason = make("textarea");
  reason.required = true;
  reason.maxLength = maximumReasonLength;
  reason.rows = 2;
  field.append(reason);
  const selectLabel = make("label","Action");
  const select = make("select");
  for (const [title,value] of labelsAndValues) select.append(new Option(title,value));
  selectLabel.append(select);
  const button = make("button","Confirmer");
  const feedback = make("p",undefined,"warning");
  feedback.setAttribute("role","status");
  form.append(selectLabel,field,button,feedback);
  form.addEventListener("submit",async (event) => {
    event.preventDefault();
    if (!reason.value.trim()) { feedback.textContent = "Saisissez un motif."; return; }
    button.disabled = true; feedback.textContent = "";
    try {
      await callback(select.value,reason.value.trim());
      location.reload();
    } catch (error) {
      feedback.textContent = error.message;
      button.disabled = false;
    }
  });
  return form;
}
function externalSource(source) {
  try {
    const target = new URL(source.url);
    if (!["https:","http:"].includes(target.protocol) || target.username || target.password) throw new Error();
    const anchor = link(source.title,target.href);
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  } catch { return source.title; }
}
async function launchPanel() {
  const media = await referenceIndex();
  if (media?.provenance !== "LOCAL_PREVIEW_IMPORTED" || !media.launch) return null;
  const {storyId,channelProfileId} = media.launch;
  const [story,channelProfile] = await Promise.all([
    request(api + "/videos/" + encodeURIComponent(storyId)).catch(()=>null),
    request(draftsPath + "/" + encodeURIComponent(channelProfileId)).catch(()=>null),
  ]);
  if (story?.id !== storyId || story.channelProfileId !== channelProfileId || channelProfile?.channelProfileId !== channelProfileId) return null;

  const video = local("videos",story.id);
  const review = video + "&revue=1";
  const channel = draftLocation(story.channelProfileId);
  const section = panel("Lancement d’Apollo 11");
  section.classList.add("feature-panel");
  for (const [title, guidance, href] of [
    ["Approbation du sujet",story.status === "READY_FOR_REVIEW" ? "Sujet prêt pour votre décision." : "Consultez l’état éditorial du sujet.",video+"#approbation-sujet"],
    ["Choix de la voix commerciale","Écoutez les extraits et comparez les licences.",local("videos")+"&apercu=apollo-11&onglet=voix"],
    ["Validation du dossier éditorial","Après approbation du sujet, ouvrez la revue du script et du storyboard.",review],
    ["Identité de la chaîne","Renseignez le nom et le handle définitifs.",channel+"&etape=1"],
    ["Connexion YouTube","Connectez le compte qui possède la chaîne choisie.",channel+"#chain-connection"],
    ["Test technique privé","Une connexion vérifiée et une autorisation distincte sont requises.",channel+"#chain-private-test"],
    ["Activation de la chaîne","Disponible après confirmation du test privé.",channel+"#chain-activation"],
    ["Autorisation de production","Disponible après revue du dossier sur un profil actif et non suspendu.",review+"#production-authorization"],
  ]) {
    const row = make("div",undefined,"action-row");
    row.append(make("p",guidance,"muted"),action(title,href,true));
    section.append(row);
  }
  return section;
}
async function overview() {
  const data = await request(api + "/overview");
  const costs = data.currentMonth?.costs;
  const currentActual = (costs ?? []).filter(row=>row.status === "CONFIRMED" || row.status === "ADJUSTMENT");
  const moneyByCurrency = new Map();
  for (const row of currentActual) moneyByCurrency.set(row.currency,(moneyByCurrency.get(row.currency) ?? 0)+Number(row.minorUnits));
  const metrics = make("div",undefined,"metric-grid");
  for (const [label,value,href,caption] of [
    ["Chaînes actives",data.activeChannels,local("channels",undefined,"ACTIVE"),"Ouvrir les chaînes"],
    ["Vidéos à examiner",data.videosToReview,local("videos",undefined,"REVIEW"),"Ouvrir la revue"],
    ["Productions en cours",data.runningProductions,local("productions",undefined,"RUNNING"),"Suivre les productions"],
    ["Coûts constatés ce mois",moneyByCurrency.size ? [...moneyByCurrency].map(([currency,value])=>money(value,currency)).join(" · ") : null,"#couts","Voir les coûts"],
  ]) {
    const tile = make("article",undefined,"metric-card");
    tile.append(make("p",label,"muted"),make("strong",String(value ?? "Indisponible")),link(caption,href));
    metrics.append(tile);
  }
  content.append(metrics);
  const launch = await launchPanel();
  if (launch) content.append(launch);
  const inbox = make("section",undefined,"panel feature-panel");
  inbox.append(make("h2","Mes actions à effectuer"));
  let total = 0;
  function due(title, reason, href, button) {
    const row = make("div",undefined,"action-row"), text = make("div");
    text.append(make("p",title),make("small",reason,"muted"));
    row.append(text,action(button,href,true)); inbox.append(row); ++total;
  }
  if ((data.awaitingScriptReview ?? 0) > 0) due("Traiter les scripts en attente",data.awaitingScriptReview + " script(s) en attente d’une décision éditoriale.",local("videos",undefined,"REVIEW"),"Examiner");
  for (const row of (data.running ?? []).filter(item=>item.status === "READY_FOR_REVIEW").slice(0,4)) {
    due(row.title,"Le master attend votre décision et le choix d’une miniature.",local("productions",row.id),"Examiner le master");
  }
  for (const row of (data.incidents ?? []).slice(0,3)) {
    due(row.title,phaseLabel(row.step) + " · " + getLabel(row.status),local("productions",row.id),"Voir le blocage");
  }
  const drafts = await request(draftsPath).catch(()=>null);
  for (const row of (drafts?.drafts ?? []).filter(item=>["DRAFT","ONBOARDING"].includes(item.status)).slice(0,3)) {
    due(row.name,"Ce profil attend une étape de configuration.",draftLocation(row.channelProfileId),"Continuer");
  }
  if (!total) inbox.append(make("p",drafts === null ? "Les actions de configuration des chaînes sont indisponibles." : "Aucune action enregistrée sur les éléments suivis.","muted"));
  content.append(inbox);
  const overviewColumns = make("div",undefined,"dashboard-lower");
  const latest = panel("Dernières vidéos");
  for (const row of data.latestVideos ?? []) {
    const item = make("div",undefined,"record-row");
    item.append(details("videos",row.id,row.title),badge(row.displayStatus ?? row.status));
    latest.append(item);
  }
  if (!data.latestVideos?.length) latest.append(make("p",data.latestVideos ? "Aucune vidéo enregistrée." : "Liste des dernières vidéos indisponible.","muted"));
  const running = panel("Suivi des productions");
  for (const row of (data.running ?? []).slice(0,5)) {
    const item = make("div",undefined,"record-row"), text = make("div");
    text.append(details("productions",row.id,row.title),make("p",phaseLabel(row.stage),"muted"));
    item.append(text,badge(row.workflowStatus ?? row.status));
    running.append(item);
  }
  if (!data.running?.length) running.append(make("p","Aucune production en cours enregistrée.","muted"));
  overviewColumns.append(latest,running);
  const finance = panel("Coûts variables"); finance.id = "couts";
  finance.append(make("p", data.currentMonth ? "Mois en cours · estimations et dépenses constatées" : "Mesure mensuelle indisponible · relevé des 30 derniers jours", "muted"));
  table(finance,["Nature","Montant","Dernière mesure"],(costs ?? data.costs ?? []).map(item=>[
    getLabel(item.status),money(item.minorUnits,item.currency),time(item.latestAt),
  ]),"Aucune mesure disponible pour cette période.");
  const publications = panel("Publications confirmées");
  table(publications,["Vidéo","Visibilité","Date"],(data.publications ?? []).map(row=>[
    details("videos",row.storyId,row.title),getLabel(row.visibility),time(row.confirmedAt),
  ]),"Aucune publication confirmée enregistrée.");
  const queues = panel("Événements de traitement");
  table(queues,["État","Événements","Dernière création"],(data.queues ?? []).map((item)=>[
    getLabel(item.status),item.count,time(item.latestAt),
  ]),"Aucun événement enregistré.");
  content.append(overviewColumns,finance,publications,disclosure("Détails techniques",make("p","Dernière lecture : " + time(data.readAt) + " · Dernière activité du moteur : " + time(data.lastWorkerCompletionAt),"muted"),queues));
}
async function video(id) {
  const data = await request(api + "/videos/" + encodeURIComponent(id));
  const storyState = data.status === "READY_FOR_REVIEW" ? "Sujet à approuver" : getLabel(data.status);
  const back = link("← Mes vidéos",local("videos")); back.className = "breadcrumb";
  const milestones = {DRAFT:2,RESEARCHING:2,READY_FOR_REVIEW:3,APPROVED:3,IN_PRODUCTION:4,PUBLISHED:6};
  content.append(back,titleBlock(data.title,data.channelName),make("p",storyState,"badge"),
    progressSteps(videoMilestones,milestones[data.status] ?? 2,false));
  const guide = make("section",undefined,"panel player-panel");
  guide.append(make("h3","Aperçu du documentaire"));
  const runs = data.productions ?? [];
  const reviewRun = runs.find(row=>["READY_FOR_REVIEW","COMPLETED"].includes(row.status));
  if (reviewRun) {
    guide.append(studioPlayer(api + "/productions/" + encodeURIComponent(reviewRun.id) + "/master"),
      action("Examiner la vidéo et les miniatures",local("productions",reviewRun.id)));
  } else {
    guide.append(make("p","Cette fiche ne dispose pas encore d’un master à lire.","muted"));
    if (runs[0]) guide.append(action("Suivre la production",local("productions",runs[0].id),true));
  }
  if (data.summary) guide.append(make("p",data.summary));
  const editorial = make("div");
  const next = {
    DRAFT:["start-research","Commencer la préparation"],
    RESEARCHING:["ready-for-review","Soumettre le sujet à la revue"],
    READY_FOR_REVIEW:["approve","Approuver le sujet"],
  }[data.status];
  if (next) {
    const form = make("form",undefined,"panel feature-panel");
    if (next[0] === "approve") form.id = "approbation-sujet";
    form.append(make("h3","Prochaine action"),make("p",{
      DRAFT:"Enregistrez l’entrée en préparation pour rattacher vos sources et vérifier les faits.",
      RESEARCHING:"Soumettez le sujet une fois les sources et les faits vérifiés.",
      READY_FOR_REVIEW:"Validez le sujet pour pouvoir préparer le dossier éditorial.",
    }[data.status],"muted"));
    formSubmit(form,next[1],async()=>{
      await request(api+"/stories/"+encodeURIComponent(data.id)+"/"+next[0],{
        workspaceId,[next[0] === "approve" ? "expectedVersion" : "expectedStoryVersion"]:data.version,
      });
      location.reload();
    });
    content.append(form);
  }
  const sources = panel("Sources et faits");
  table(sources,["Source","Rôle","Vérifiée le"],data.sources.map((row)=>[externalSource(row),row.role,time(row.verifiedAt)]),"Aucune source enregistrée.");
  table(sources,["Fait","Catégorie","État"],(data.facts ?? []).map(row=>[row.statement,row.factType,getLabel(row.status)]),"Aucun fait enregistré.");
  if (data.status === "RESEARCHING") sources.append(sourceProofForm(data));
  if (data.status === "RESEARCHING" && data.sources.some(row=>row.verifiedAt)) sources.append(factProofForm(data));
  const reviews = panel("Décisions éditoriales");
  table(reviews,["Version","Décision","Motif","Date"],data.decisions.map((row)=>[
    row.scriptVersion,["APPROVE","REJECT"].includes(row.decision) ? (row.decision === "APPROVE" ? "Validé" : "Rejeté") : getLabel(row.decision),row.reason,time(row.createdAt),
  ]),"Aucune décision enregistrée.");
  const publications = panel("Publications");
  table(publications,["Titre","Visibilité","Confirmation","Date"],data.publications.map((row)=>[
    row.title,getLabel(row.visibility),getLabel(row.confirmation),time(row.updatedAt),
  ]),"Aucune publication confirmée.");
  const scripts = panel("Versions du script");
  for (const item of data.scripts) {
    const detailsElement = make("details");
    detailsElement.append(make("summary","Version " + item.version + " · " + getLabel(item.status)),make("p",item.text,"text"));
    scripts.append(detailsElement);
    if (item.status === "REVIEW") scripts.append(commandForm("Décision pour la version " + item.version,
      [["Approuver","APPROVE"],["Rejeter","REJECT"]],(decision,reason)=>request(api+"/scripts/"+encodeURIComponent(item.id)+"/review",{
        workspaceId,decision,reason,
      })));
  }
  if (!data.scripts.length) scripts.append(make("p","Aucun script enregistré.","muted"));
  editorial.append(scripts);
  const history = make("div");
  const productionList = panel("Productions de cette vidéo");
  table(productionList,["Production","État","Mise à jour"],runs.map(row=>[
    details("productions",row.id,"Consulter la production"),getLabel(row.status),time(row.updatedAt),
  ]),"Aucune production enregistrée.");
  history.append(productionList,reviews,publications,disclosure("Détails techniques",make("p","Référence de la fiche · " + data.id,"text")));
  if (data.status === "APPROVED") {
    editorial.append(data.revisions?.length ? correctionForm(data) : initialDossierForm(data));
    if (data.revisions?.length) await editorialReview(data,editorial);
  }
  content.append(detailTabs([["apercu","Aperçu",guide],["preparation","Script et storyboard",editorial],
    ["sources","Sources",sources],["historique","Historique et publication",history]],
    new URLSearchParams(location.search).has("revue") ? "preparation" : "apercu"));
}
function optionField(form,label,options) {
  const box=make("label",label), select=make("select");
  for (const [value,label] of options) select.append(new Option(label,value));
  box.append(select);
  form.append(box);
  return select;
}
function sourceProofForm(data) {
  const form=make("form");
  const name=formField(form,"Éditeur du document","",{required:true,maxLength:300});
  const title=formField(form,"Titre de la source","",{required:true,maxLength:500});
  const url=formField(form,"URL HTTPS","",{required:true,type:"url"});
  const excerpt=formField(form,"Passage vérifié","",{required:true,multiline:true,maxLength:100000});
  const score=formField(form,"Fiabilité, de 0 à 100","",{required:true,type:"number",min:0,max:100,step:1});
  const role=optionField(form,"Rôle",[
    ["PRIMARY","Source primaire"],["CORROBORATING","Corroboration"],["CONTEXT","Contexte"],["CONTRADICTING","Contradiction"],
  ]);
  const confirmation=make("label","J’ai contrôlé la provenance et le contenu du document");
  const verified=make("input");
  verified.type="checkbox";
  verified.required=true;
  confirmation.append(verified);
  form.append(confirmation);
  const sourceId=crypto.randomUUID(), itemId=crypto.randomUUID(), operation=crypto.randomUUID();
  formSubmit(form,"Ajouter la source vérifiée",async()=>{
    const canonical=new URL(url.value);
    const publisher=name.value.trim(), documentTitle=title.value.trim(), contentText=excerpt.value.trim();
    if(canonical.protocol!=="https:" || canonical.username || canonical.password || canonical.hash) throw new Error("Saisissez une URL HTTPS publique.");
    if (!publisher || !documentTitle || !contentText) throw new Error("Renseignez l’éditeur, le titre et le passage vérifié.");
    if(data.sources.some(source=>source.url===canonical.href)) throw new Error("Cette source est déjà rattachée.");
    await request(api+"/sources",{id:sourceId,workspaceId,name:publisher,sourceType:"MANUAL",trustScore:Number(score.value)},"POST",operation);
    await request(api+"/sources/"+sourceId+"/items",{id:itemId,workspaceId,canonicalUrl:canonical.href,title:documentTitle,contentText},"POST",operation);
    await request(api+"/source-items/"+itemId+"/safety",{workspaceId,decision:"SAFE"},"POST",operation);
    await request(api+"/stories/"+encodeURIComponent(data.id)+"/sources/verify",{
      workspaceId,sourceItemId:itemId,role:role.value,expectedStoryVersion:data.version,
    },"POST",operation);
    location.reload();
  });
  const section=make("details");
  section.append(make("summary","Rattacher un document"),form);
  return section;
}
function factProofForm(data) {
  const form=make("form");
  const text=formField(form,"Énoncé exact du fait","",{required:true,multiline:true,maxLength:10000});
  const kind=optionField(form,"Catégorie",[["CLAIM","Fait"],["DATE","Date"],["NUMBER","Nombre"],["QUOTE","Citation"],["CONTEXT","Contexte"]]);
  const source=optionField(form,"Document vérifié",data.sources.filter(row=>row.verifiedAt).map(row=>[row.id,row.title]));
  source.multiple=true;
  source.required=true;
  const confidence=formField(form,"Confiance, de 0 à 100","",{required:true,type:"number",min:0,max:100,step:1});
  const id=crypto.randomUUID();
  formSubmit(form,"Enregistrer le fait vérifié",async()=>{
    await request(api+"/stories/"+encodeURIComponent(data.id)+"/facts/verify",{
      id,workspaceId,statement:text.value.trim(),factType:kind.value,confidence:Number(confidence.value)/100,
      sourceRefs:Array.from(source.selectedOptions,option=>option.value),expectedStoryVersion:data.version,
    },"POST",id);
    location.reload();
  });
  const section=make("details");
  section.append(make("summary","Rattacher un fait"),form);
  return section;
}
function dossierFile(form, title) {
  const field = make("label",title);
  const input = make("input");
  input.type = "file";
  input.accept = "application/json,.json";
  input.required = true;
  field.append(input);
  form.append(field);
  return input;
}
async function readDossier(input, data) {
  const file = input.files[0];
  if (!file || file.size > 240000) throw new Error("Choisissez un fichier JSON de 240 ko maximum.");
  let dossier;
  try { dossier = JSON.parse(await file.text()); } catch { throw new Error("Le fichier ne contient pas un dossier JSON lisible."); }
  const target = dossier?.target;
  if (target?.workspaceId !== workspaceId || target?.channelProfileId !== data.channelProfileId || target?.storyId !== data.id ||
      typeof target.correlationId !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(target.correlationId)) {
    throw new Error("Le dossier doit cibler cette vidéo et contenir un identifiant valide.");
  }
  return dossier;
}
function initialDossierForm(data) {
  const card = panel("Premier dossier éditorial");
  const target = {workspaceId,channelProfileId:data.channelProfileId,storyId:data.id};
  const action = make("button","Préparer le contexte Codex","secondary");
  action.type = "button";
  const feedback = make("p",undefined,"warning");
  feedback.setAttribute("role","status");
  const contextField = make("label","Contexte à transmettre à Codex");
  contextField.hidden = true;
  const context = make("textarea");
  context.readOnly = true;
  context.rows = 10;
  contextField.append(context);
  action.addEventListener("click",async()=>{
    action.disabled = true;
    feedback.textContent = "";
    try {
      context.value = JSON.stringify(await request(api+"/editorial-dossiers/context",{...target,initial:true}),null,2);
      contextField.hidden = false;
      context.focus();
      context.select();
    } catch (error) {
      feedback.textContent = error.code === "EDITORIAL_DOSSIER_TARGET_MISMATCH"
        ? "Le reçu Core exact du sujet approuvé reste à vérifier. Actualisez le sujet avant de réessayer."
        : error.message;
    } finally { action.disabled = false; }
  });
  const form = make("form");
  const input = dossierFile(form,"Dossier JSON vérifié");
  formSubmit(form,"Importer pour revue",async()=>{
    const dossier = await readDossier(input,data);
    if (dossier.revision !== 1) throw new Error("Le premier dossier doit porter la révision 1.");
    await request(api+"/editorial-dossiers/import",{...target,dossier},"POST",dossier.target.correlationId);
    form.replaceChildren(make("p","Dossier enregistré et en attente de revue."));
  });
  card.append(make("p","Préparez le contexte, transmettez-le à Codex sous votre abonnement, puis importez le dossier ici. Le sujet reste disponible si Codex indique une limite temporaire.","muted"),
    action,feedback,contextField,form);
  return card;
}
const editorialReviewsPath=api+"/editorial-review-sets";
function reviewLocation(data,id) { return local("videos",data.id)+"&revue="+encodeURIComponent(id); }
async function storyboardText(input) {
  const file=input.files[0];
  if (!file || file.size>262144) throw new Error("Choisissez le storyboard JSON de 256 Kio maximum.");
  return file.text();
}
async function editorialReview(data, container) {
  const card=panel("Revue du script et du storyboard");
  const start=make("form");
  const dossier=optionField(start,"Dossier",data.revisions.map(item=>[item.contentHash,"Révision "+item.revision+" · "+time(item.importedAt)]));
  const storyboard=dossierFile(start,"Storyboard JSON");
  const reviewSetId=crypto.randomUUID();
  formSubmit(start,"Préparer la revue",async()=>{
    await request(api+"/videos/"+encodeURIComponent(data.id)+"/editorial-review",{
      channelProfileId:data.channelProfileId,dossierHash:dossier.value,reviewSetId,storyboardJson:await storyboardText(storyboard),
    },"POST",reviewSetId);
    location.assign(reviewLocation(data,reviewSetId));
  });
  const available=data.editorialReviews ?? [];
  const selected=new URLSearchParams(location.search).get("revue");
  if (available.length) {
    const choices=make("ul");
    for (const item of available) {
      const row=make("li");
      row.append(link("Révision "+item.revision+" · "+time(item.createdAt),reviewLocation(data,item.id)));
      choices.append(row);
    }
    card.append(choices);
  }
  const prepare=make("details");
  prepare.open=available.length===0;
  prepare.append(make("summary","Préparer une revue depuis un storyboard"),start);
  card.append(prepare);
  container.append(card);
  const review=available.find(item=>item.id===selected) ?? available[0];
  if (!review) return;
  const path=editorialReviewsPath+"/"+encodeURIComponent(review.id);
  const query=new URLSearchParams({workspaceId,channelProfileId:data.channelProfileId});
  const snapshot=await request(path+"?"+query);
  const latest=new Map(snapshot.history.map(item=>[item.proposalId,item]));
  for (const proposal of snapshot.set.proposals) {
    const section=make("details");
    const previous=latest.get(proposal.id);
    section.append(make("summary",proposal.title),make("p",proposal.detail,"text"));
    if(previous) section.append(make("p",getLabel(previous.decision)+" · "+time(previous.decidedAt)+" · "+previous.reason,"muted"));
    const commandId=crypto.randomUUID();
    section.append(commandForm("Décision", [["Accepter","ACCEPT"],["Demander une correction","CORRECT"],["Refuser","REJECT"]],
      (decision,reason)=>request(path+"/decisions",{
        workspaceId,channelProfileId:data.channelProfileId,command:{
          commandId,proposalId:proposal.id,dossierHash:snapshot.set.dossierHash,storyboardHash:snapshot.set.storyboardHash,
          expectedHead:snapshot.head,decision,reason,
        },
      },"POST",commandId)));
    card.append(section);
  }
  if (!snapshot.head || !snapshot.set.proposals.every(item=>latest.get(item.id)?.decision==="ACCEPT")) return;
  card.append(await productionAuthorization(data,review,snapshot));
}
async function productionAuthorization(data,review,snapshot) {
  const card=panel("Lancer la production");
  card.id = "production-authorization";
  if(data.channelStatus!=="ACTIVE" || data.channelPaused) {
    card.append(make("p",data.channelPaused ? "Cette chaîne est en pause. Reprenez-la pour pouvoir lancer la production."
      : "Ce profil doit terminer sa connexion et son test privé avant d’être activé.","muted"),
      action("Vérifier le profil de chaîne",draftLocation(data.channelProfileId),true));
    return card;
  }
  const query=new URLSearchParams({dossier:snapshot.set.dossierHash});
  const inputs=await request(api+"/videos/"+encodeURIComponent(data.id)+"/editorial-inputs?"+query);
  const supertonicSelected = typeof inputs.supertonicRuntimeEnabled === "boolean";
  if (supertonicSelected && (!inputs.supertonicRuntimeEnabled || !inputs.supertonicVoiceQualification)) {
    card.append(make("p","Le moteur Supertonic 3 · F1 est indisponible sur cet environnement.","muted"));
    return card;
  }
  const successor=inputs.piperSuccessor?.storyboardHash===snapshot.set.storyboardHash ? inputs.piperSuccessor : undefined;
  if((review.revision!==1 || data.productions.length) && !successor) {
    card.append(make("p","Aucune nouvelle autorisation disponible pour ce dossier.","muted"));
    return card;
  }
  if (!successor && !inputs.thumbnailProfiles.length) {
    card.append(make("p","Un profil de miniature publié est requis.","muted"));
    return card;
  }
  const form=make("form");
  const storyboard=successor?null:dossierFile(form,"Storyboard JSON revu");
  const voiceQualification=supertonicSelected ? inputs.supertonicVoiceQualification : inputs.voiceQualification;
  if(supertonicSelected) form.append(make("p","Supertonic 3 · F1 · narration française locale à vitesse 1,00×. Aucun coût fournisseur pour cette synthèse.","muted"));
  else if(voiceQualification) form.append(make("p","Piper Siwis · Qualification interne. Cette autorisation couvre la génération de la voix locale.","muted"));
  if(successor) form.append(link("Production Piper interrompue",local("productions",successor.productionRunId)));
  const thumbnail=successor?null:optionField(form,"Profil de miniature publié",inputs.thumbnailProfiles.map((profile,index)=>
    [String(index),"Profil de miniature " + (index+1) + " · version " + profile.profileVersion]));
  form.append(make("p","Documentaire en Full HD, 30 images/seconde · durée cible de 8 à 12 minutes.","muted"));
  const maximum=formField(form,"Plafond autorisé (USD)","0.15",{required:true,type:"number",min:"0.01",max:"0.15",step:"0.01"});
  const justification=formField(form,"Motif de l’autorisation","",{required:true,multiline:true,maxLength:10000});
  const commandId=crypto.randomUUID();
  const startLabel = successor ? "Autoriser une nouvelle qualification Piper"
    : voiceQualification && !supertonicSelected ? "Autoriser la qualification Piper" : "Lancer la production";
  formSubmit(form,startLabel,async()=>{
    const receipt=await request(api+"/stories/"+encodeURIComponent(data.id)+"/start-production",{
      workspaceId,channelProfileId:data.channelProfileId,commandId,expectedStoryVersion:data.version,expectedFactsVersion:data.factsVersion,
      reviewSetId:snapshot.set.id,expectedReviewHead:snapshot.head,expectedSetHash:snapshot.setHash,
      dossierHash:snapshot.set.dossierHash,storyboardHash:snapshot.set.storyboardHash,
      storyboardJson:successor?successor.storyboardJson:await storyboardText(storyboard),
      editorialDossierContentHash:inputs.dossier.contentHash,sourceDossier:inputs.dossier,
      thumbnailPresentationProfile:successor?successor.thumbnailPresentationProfile:inputs.thumbnailProfiles[Number(thumbnail.value)],
      ...(voiceQualification?{voiceQualification}:{}),
      ...(successor?{previousKickoffReceiptId:successor.kickoffReceiptId}:{}),
      maximumMinor:Math.round(Number(maximum.value)*100),currency:"USD",reason:justification.value.trim(),
    },"POST",commandId);
    const feedback=receipt.status==="EXISTING"?"Autorisation déjà enregistrée.":"Autorisation Core enregistrée. La production apparaîtra après création de son exécution.";
    form.replaceChildren(make("p",feedback));
  });
  card.append(form);
  return card;
}
function correctionForm(data) {
  const card = panel("Correction éditoriale");
  const form = make("form");
  const parentLabel = make("label","Version de départ");
  const parent = make("select");
  for (const item of data.revisions) parent.append(new Option("Révision " + item.revision + " · " + time(item.importedAt),item.contentHash));
  parentLabel.append(parent);
  card.append(make("p","Importer un dossier corrigé pour la revue. La remise en production est une étape distincte.","muted"));
  form.append(parentLabel);
  const input = dossierFile(form,"Dossier JSON corrigé");
  formSubmit(form,"Soumettre la correction",async()=>{
    const dossier = await readDossier(input,data);
    await request(api+"/editorial-dossiers/import-revision",{workspaceId,channelProfileId:data.channelProfileId,
      storyId:data.id,parentContentHash:parent.value,dossier},"POST",dossier.target.correlationId);
    form.replaceChildren(make("p","Correction enregistrée et en attente de revue."));
  });
  card.append(form);
  return card;
}
async function production(id) {
  const data = await request(api + "/productions/" + encodeURIComponent(id));
  const back = link("← Productions",local("productions")); back.className = "breadcrumb";
  content.append(back,titleBlock(data.title,data.channelName),badge(data.status));
  const progress = panel("Suivi du documentaire");
  const timeline = make("ol",undefined,"steps"); timeline.setAttribute("aria-label","Chronologie de production");
  const currentPhase = phaseIndex(data.stage);
  const masterAvailable = ["READY_FOR_REVIEW","COMPLETED"].includes(data.status);
  for (const [index,[label]] of phases.entries()) {
    const state = data.steps.filter(step=>phaseIndex(step.key) === index);
    const alert = state.some(step=>["BLOCKED","FAILED"].includes(step.status));
    const done = index === 5 ? masterAvailable : state.length > 0 && state.every(step=>["SUCCEEDED","SKIPPED"].includes(step.status));
    const phase = make("li",label);
    if (index === currentPhase) phase.setAttribute("aria-current","step");
    if (done || alert) phase.dataset.state = done ? "done" : "alert";
    phase.append(make("small",done ? "Terminée" : alert ? "Action nécessaire" : index === currentPhase ? "Étape actuelle" : "En attente"));
    timeline.append(phase);
  }
  const attempt = data.steps.find(step=>step.key === data.stage) ??
    data.steps.find(step=>step.reconciliationAttemptId || ["FAILED","BLOCKED"].includes(step.status));
  const active = masterAvailable ? "Vidéo disponible" : phaseLabel(data.stage ?? attempt?.key);
  const elapsed = data.createdAt ? Date.parse(data.finishedAt ?? new Date().toISOString()) - Date.parse(data.createdAt) : null;
  progress.append(timeline,make("p","Étape actuelle · " + active),make("p","Temps écoulé · " + duration(elapsed),"muted"));
  if (attempt?.reconciliationAttemptId) {
    progress.append(make("p","Le résultat de la narration doit être vérifié.","warning"));
  } else if (attempt && ["FAILED","BLOCKED"].includes(attempt.status)) {
    const problem = errorMessage(attempt.errorCode);
    progress.append(make("p",problem + (attempt.retryAvailable ? " Une reprise ciblée est disponible ci-dessous." : " Consultez les détails avant toute reprise."),"warning"));
  } else {
    progress.append(make("p",masterAvailable ? "Vous pouvez visionner la vidéo." : "La prochaine étape apparaît lorsque le traitement avance.","muted"));
  }
  content.append(progress);
  if (data.audioMasterAvailable) {
    const narration = panel("Narration de la production");
    narration.append(make("p","Cette narration est produite par synthèse vocale.","muted"),
      studioPlayer(api + "/productions/" + encodeURIComponent(id) + "/audio-master",true));
    content.append(narration);
  }
  if (["READY_FOR_REVIEW","COMPLETED","REJECTED"].includes(data.status)) await productionReview(data);
  const storyboard = panel("Storyboard de production");
  table(storyboard,["Scène","Début","Fin","Disposition","Crédits des plans"],(data.storyboard ?? []).map(row=>[
    row.position,(row.startMs / 1000).toFixed(2) + " s",(row.endMs / 1000).toFixed(2) + " s",getLabel(row.layout),
    (row.shots ?? []).map(shot=>shot.attribution).join(" · "),
  ]),"Aucun storyboard gelé pour cette production.");
  content.append(storyboard);
  const costs = panel("Coûts variables de cette production");
  table(costs,["Poste","Nature","Montant"],(data.costs ?? []).map(row=>[
    ({TTS:"Narration",STORAGE:"Stockage",LLM:"Préparation éditoriale"}[row.type] ?? "Autre dépense"),getLabel(row.status),money(row.minorUnits,row.currency),
  ]),"Aucune mesure rattachée à cette production.");
  content.append(costs);
  if (!data.steps.length) content.append(empty("Aucune étape enregistrée","Le suivi s’affichera après le démarrage de cette production."));
  const diagnostics = disclosure("Détails techniques et tentatives");
  for (const step of data.steps) {
    const detail = panel(phaseLabel(step.key));
    detail.append(make("p",[step.key,step.errorCode,"Tentatives " + step.attemptCount + " / " + step.maxAttempts].filter(Boolean).join(" · "),"muted"));
    table(detail,["Tentative","État","Code","Début","Fin"],step.attempts.map((item)=>[
      item.number,getLabel(item.status),item.errorCode,time(item.startedAt),time(item.finishedAt),
    ]),"Aucune tentative enregistrée.");
    diagnostics.append(detail);
    if (step.retryAvailable && data.workflowId && data.workflowCorrelationId) {
      content.append(commandForm("Reprendre · " + phaseLabel(step.key), [["Demander la reprise","RETRY"]],
        (_decision,reason)=>request("/api/v1/workflows/"+encodeURIComponent(data.workflowId)+"/steps/"
          +encodeURIComponent(step.id)+"/retry",{workspaceId,expectedVersion:step.version,reason},"POST",data.workflowCorrelationId)));
    }
    if (step.reconciliationAttemptId && data.workflowId && data.workflowCorrelationId) {
      content.append(commandForm("Vérifier le résultat de la narration",[["Vérifier et autoriser la reprise si possible","RECONCILE"]],
        (_decision,reason)=>request(api+"/workflows/"+encodeURIComponent(data.workflowId)+"/steps/"
          +encodeURIComponent(step.id)+"/attempts/"+encodeURIComponent(step.reconciliationAttemptId)+"/reconcile",{workspaceId,reason},"POST",data.workflowCorrelationId)));
    }
  }
  content.append(diagnostics);
}
async function productionReview(data) {
  const path = "/api/v1/productions/" + encodeURIComponent(data.id);
  const scope = "?" + new URLSearchParams({workspaceId});
  const card = panel("Revue du master et des miniatures");
  content.append(card);
  card.append(studioPlayer(api + "/productions/" + encodeURIComponent(data.id) + "/master"));
  let evidence;
  try { evidence = await request(path + "/review-evidence" + scope); }
  catch (error) {
    card.append(make("p", error.code === "THUMBNAIL_AUTHORITY_ABSENT"
      ? "Le dossier de revue est indisponible pour cette production." : error.message, "warning"));
    return;
  }
  const previews = make("div",undefined,"card-grid");
  const canDecide = !evidence.decision && data.status === "READY_FOR_REVIEW" && data.workflowStatus === "WAITING_REVIEW";
  const canApprove = canDecide && evidence.thumbnail.physicalIntegrity === "VERIFIED";
  const form = make("form");
  for (const [index, item] of evidence.thumbnail.variants.entries()) {
    const name = "Miniature " + String.fromCharCode(65 + index);
    const variant = panel(name);
    if (item.physicalIntegrity.status === "VERIFIED") {
      const image = make("img",undefined,"thumbnail-preview");
      image.alt = name;
      image.src = path + "/thumbnail-candidates/" + encodeURIComponent(item.variantId) + scope;
      variant.append(image);
      if (canApprove) {
        const label = make("label",undefined,"review-choice");
        const option = make("input");
        option.type = "radio";
        option.name = "thumbnail";
        option.value = item.variantId;
        label.append(option,make("span","Sélectionner " + name.toLowerCase()));
        variant.append(label);
      }
    } else variant.append(make("p", "Cet aperçu est indisponible pour la revue.", "warning"));
    if (evidence.decision?.selectedVariantId === item.variantId) variant.append(make("p","Miniature retenue","badge"));
    previews.append(variant);
  }
  form.append(previews);
  card.append(form);
  if (evidence.decision) {
    card.append(make("p",getLabel(evidence.decision.outcome)));
  }
  if (!canDecide) return;
  card.append(commandForm("Rejeter cette production", [["Rejeter", "REJECT"]],
    (decision,reason)=>request(path+"/review",{workspaceId,decision,reason}),512));
  if (!canApprove) return;
  const reason = formField(form,"Motif de la décision","",{required:true});
  const explanation = formField(form,"Justification de la miniature","",{required:true});
  const disclosureLabel = make("label","Déclaration de contenu synthétique");
  const disclosure = make("select");
  disclosure.required = true;
  disclosure.append(new Option("Choisir", ""), new Option("Requise","REQUIRED"), new Option("Non requise","NOT_REQUIRED"));
  disclosureLabel.append(disclosure);
  form.append(disclosureLabel);
  const disclosureReason = formField(form,"Justification de la déclaration","",{required:true});
  const mediaTypes = make("fieldset");
  mediaTypes.append(make("legend","Types de médias examinés"));
  for (const [value,name] of [["AUDIO","Audio"],["IMAGE","Image"],["VIDEO","Vidéo"]]) {
    const label = make("label",undefined,"review-choice");
    const type = make("input");
    type.name = "mediaType";
    type.type = "checkbox";
    type.value = value;
    label.append(type,make("span",name));
    mediaTypes.append(label);
  }
  form.append(mediaTypes);
  formSubmit(form,"Approuver la vidéo et la miniature",async()=>{
    const fields = new FormData(form);
    const selectedVariantId = fields.get("thumbnail");
    const types = fields.getAll("mediaType");
    const texts = [reason,explanation,disclosureReason].map(field=>field.value.trim());
    if (!selectedVariantId || !types.length || texts.some(value=>!value || value.length > 512)) {
      throw new Error("Choisissez une miniature et les médias examinés. Saisissez des motifs de 512 caractères au maximum.");
    }
    await request(path+"/review",{workspaceId,decision:"APPROVE",reason:texts[0],selectedVariantId,
      selectionExplanation:texts[1],syntheticDisclosure:{decision:disclosure.value,reasons:[texts[2]],
        mediaTypes:types,provider:null,model:null,validUntil:null}});
    location.reload();
  });
}
function youtubeConnection(row) {
  if (!row.youtubeStatus) return "À connecter";
  if (row.youtubeStatus !== "ACTIVE") return getLabel(row.youtubeStatus);
  if (!row.youtubeAccessExpiresAt || Date.parse(row.youtubeAccessExpiresAt) <= Date.now()) return "Accès expiré";
  if (row.youtubePublicationScopes !== true) return "Permissions insuffisantes";
  return "Connectée";
}
function pauseButton(row) {
  if (row.status !== "ACTIVE" && row.resumeAllowed !== true) return "—";
  const paused = row.status === "ACTIVE";
  const button = make("button",paused ? "Mettre en pause" : "Reprendre","secondary");
  button.type = "button";
  button.addEventListener("click",async () => {
    button.disabled = true;
    try {
      await request(api + "/channels/" + encodeURIComponent(row.id) + "/pause",{paused,expectedVersion:row.pauseVersion});
      location.reload();
    } catch (error) { status.textContent = error.message; button.disabled = false; }
  });
  return button;
}
async function list(view, filter, offset) {
  const filters = {
    videos:["DRAFT","REVIEW","IN_PRODUCTION","READY","PUBLISHED","FAILED","APPROVED","REJECTED"],
    productions:["PENDING","RUNNING","READY_FOR_REVIEW","COMPLETED","FAILED","BLOCKED","REJECTED"],
    channels:["DRAFT","ONBOARDING","ACTIVE","PAUSED","BLOCKED","ARCHIVED"],
  };
  const query = new URLSearchParams({offset:String(offset)});
  const params = new URLSearchParams(location.search);
  if (filter) query.set("status",filter);
  if (view === "videos") {
    if (params.get("q")?.trim()) query.set("q",params.get("q").trim());
    if (params.get("chaine")) query.set("channelId",params.get("chaine"));
  }
  const [data,channelOptions,draftList] = await Promise.all([
    request(api + "/" + view + "?" + query),
    view === "videos" ? channelChoices().catch(()=>[]) : [],
    view === "channels" ? request(draftsPath).catch(()=>null) : null,
  ]);
  content.append(listFilter(view,filter,filters[view],channelOptions));
  if (view === "videos") await apolloReference();
  if (!data.items.length) {
    content.append(empty("Aucun résultat", "Vérifiez les filtres ou revenez à la liste complète.",action("Effacer les filtres",local(view),true)));
  } else {
    const cards = make("section",undefined,"card-grid");
    cards.setAttribute("aria-label",views.get(view)[0]);
    for (const row of data.items) cards.append(view === "videos" ? videoCard(row)
      : view === "productions" ? productionCard(row) : channelCard(row,draftList?.drafts ?? []));
    content.append(cards);
  }
  pagination(view,filter,offset,data.nextOffset);
}
const apolloReferencePath = api + "/reference-media/apollo-11";
const apolloTitle = "Apollo 11 — L’alarme 1202";
let loadedReference;
function referenceIndex() {
  return loadedReference ??= request(apolloReferencePath).catch(()=>null);
}
async function apolloReference() {
  const params = new URLSearchParams(location.search);
  const query = params.get("q")?.trim().toLocaleLowerCase("fr-FR");
  if (params.get("etat") || params.get("chaine") || (query && !apolloTitle.toLocaleLowerCase("fr-FR").includes(query))) return;
  const media = await referenceIndex();
  if (media?.provenance !== "LOCAL_PREVIEW_IMPORTED" || !media.assets?.includes("film")) return;
  const item = panel(apolloTitle);
  item.classList.add("feature-panel");
  item.append(make("p","Film provisoire · 8 min 17,8 s · Consultation privée","muted"),
    action("Regarder l’aperçu",local("videos") + "&apercu=apollo-11"));
  content.append(item);
}
function voiceSamples(media) {
  const voices = [
    ["voice-1-00","Siwis · réglage 1,00","Référence artistique · qualification interne. Droits commerciaux des poids à établir."],
    ["voice-pocket","Pocket TTS · Estelle", "Modèle sans clonage Kyutai, a7056f5 · CPU local, 26,9 s.",
      "Usage commercial sous CC BY 4.0. Créditer Kyutai, la version des poids et la licence.","https://huggingface.co/kyutai/pocket-tts-without-voice-cloning/tree/a7056f505a4a8ca72d8b5fb1440071d6f1a35739"],
    ["voice-supertonic","Supertonic 3 · F1", "Supertone 3cadd1e, Sherpa INT8 · français à 1,00× · CPU local, 22,1 s.",
      "Usage commercial sous BigScience OpenRAIL-M. Respecter les restrictions d’usage et conserver un crédit de narration synthétique.","https://huggingface.co/Supertone/supertonic-3/blob/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE"],
    ["voice-kokoro","Kokoro · ff_siwis", "Kokoro-82M v1.0, export ONNX INT8 v1.1 · CPU local, 192,0 s.",
      "Usage commercial sous Apache 2.0 pour les poids. Créditer le corpus SIWIS et conserver les attributions publiées, dont Koniwa tnc (CC BY 3.0).","https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md#french"],
    ["voice-1-32","Siwis · réglage 1,32","Calage du film provisoire · qualification interne"],
  ];
  const section = panel("Comparaison des voix"), grid = make("div",undefined,"grid");
  section.append(make("p","Essais locaux sur le même passage · 0 USD facturé par les fournisseurs. Les temps CPU concernent les extraits. Qualifiez le moteur retenu avant production.","muted"));
  for (const [id,label,provenance,rights,source] of voices) {
    if (!media.assets.includes(id)) continue;
    const variant = panel(label);
    variant.append(make("p",provenance,"muted"),studioPlayer(apolloReferencePath + "/" + id,true));
    if (rights) variant.append(make("p",rights),link("Source de la licence et des crédits",source));
    grid.append(variant);
  }
  section.append(grid);
  return section;
}
async function apolloPreview() {
  const back = link("← Mes vidéos",local("videos")); back.className = "breadcrumb";
  content.append(back,titleBlock(apolloTitle,"Film provisoire · Consultation privée"));
  const media = await referenceIndex();
  if (media?.provenance !== "LOCAL_PREVIEW_IMPORTED" || !media.assets?.includes("film")) {
    content.append(empty("Aperçu indisponible","Le dossier de lecture privé n’est pas encore rattaché à cet espace."));
    return;
  }
  const film = panel("Film provisoire"); film.classList.add("player-panel");
  film.append(make("p","Rendu local de qualification · 8 min 17,8 s · 1080p · 30 images/seconde","muted"),
    studioPlayer(apolloReferencePath + "/film",false,media.assets.includes("thumbnail-b") ? apolloReferencePath + "/thumbnail-b" : undefined),
    make("p","Le master de production MediaPilot reste à générer."));
  const thumbs = panel("Miniatures"), grid = make("div",undefined,"card-grid");
  for (const [id,label] of [["thumbnail-a","A · L’alarme 1202"],["thumbnail-b","B · Poursuivre la descente"],["thumbnail-c","C · Deux radars"]]) {
    if (!media.assets.includes(id)) continue;
    const variant = panel(label), image = make("img",undefined,"thumbnail-preview");
    image.alt = label; image.src = apolloReferencePath + "/" + id; variant.append(image);
    if (id === "thumbnail-b") variant.append(make("p","Choix OWNER","badge"));
    grid.append(variant);
  }
  thumbs.append(grid);
  const tab = new URLSearchParams(location.search).get("onglet");
  content.append(detailTabs([["film","Film",film],["voix","Voix",voiceSamples(media)],["miniatures","Miniatures",thumbs]],tab ?? "film"));
}
function videoCard(row) {
  const card = make("article",undefined,"studio-card"), visual = make("div",undefined,"card-visual");
  visual.setAttribute("aria-hidden","true");
  visual.append(make("span",undefined,"play-symbol"));
  const state = row.displayStatus ?? row.status;
  const mainAction = {REVIEW:"Examiner", READY:"Visionner", PUBLISHED:"Voir la vidéo", DRAFT:"Ouvrir le brouillon"}[state] ?? "Ouvrir la fiche";
  card.append(visual,badge(state),make("h3",row.title),make("p",row.channelName ?? "Chaîne indisponible","muted"),
    make("p",[duration(row.durationMs),time(row.date ?? row.updatedAt)].join(" · "),"muted"),action(mainAction,local("videos",row.id),true));
  return card;
}
function productionCard(row) {
  const card = make("article",undefined,"studio-card");
  const state = row.status === "READY_FOR_REVIEW" ? row.status : row.workflowStatus ?? row.status;
  card.append(badge(state),make("h3",row.title),make("p",row.channelName,"muted"),
    make("p",phaseLabel(row.stage)),make("p","Mise à jour · " + time(row.updatedAt),"muted"),
    action(state === "READY_FOR_REVIEW" ? "Examiner le master" : "Suivre la production",local("productions",row.id),true));
  return card;
}
function channelCard(row,draftList) {
  const card = make("article",undefined,"studio-card");
  const monogram = (row.name ?? "").trim().split(/\\s+/).slice(0,2).map(word=>word[0] ?? "").join("").toUpperCase();
  const icon = make("span",monogram || "•","channel-avatar"); icon.setAttribute("aria-hidden","true");
  card.append(icon,badge(row.status),make("h3",row.name),make("p",[row.niche,row.language].filter(Boolean).join(" · ") || "Thème et langue indisponibles","muted"));
  const stats = [row.releasesPerMonth == null ? null : row.releasesPerMonth + " vidéos/mois",
    row.videoCount == null ? null : row.videoCount + " vidéos",row.maximumMinor == null ? null : "Plafond " + money(row.maximumMinor,"USD")].filter(Boolean);
  if (stats.length) card.append(make("p",stats.join(" · "),"muted"));
  card.append(make("p","YouTube · " + youtubeConnection(row)),make("p","Dernière publication · " + time(row.lastPublicationAt),"muted"));
  const draft = draftList.find(item=>item.channelProfileId === row.id);
  const actions = [draft ? action("Ouvrir le profil",draftLocation(row.id))
    : action("Voir les vidéos",local("videos") + "&chaine=" + encodeURIComponent(row.id),true),copyChannelButton(row)];
  const pause = pauseButton(row);
  if (pause instanceof Node) actions.push(pause);
  card.append(actionGroup(actions));
  return card;
}

const draftsPath = api + "/channels/drafts";
const documentaryZones = ${JSON.stringify(officialSubtitleRenderPolicyV1.templateBindings)};
function draftLocation(id) {
  return base + "?" + new URLSearchParams({vue:"channels",brouillon:id});
}
function formField(parent, title, value, options = {}) {
  const box = make("label",title);
  const control = make(options.multiline ? "textarea" : "input");
  if (options.type) control.type = options.type;
  for (const key of ["min","max","step","maxLength","pattern","required","placeholder","rows"]) {
    if (options[key] !== undefined) control[key] = options[key];
  }
  control.value = value ?? "";
  box.append(control);
  parent.append(box);
  return control;
}
function formSubmit(form, label, callback) {
  const button = make("button",label);
  button.type = "submit";
  const notice = make("p",undefined,"warning");
  notice.setAttribute("role","status");
  form.append(button,notice);
  form.addEventListener("submit",async (event) => {
    event.preventDefault();
    button.disabled = true;
    notice.textContent = "";
    try {
      await callback();
    } catch (error) {
      const fieldNames = {description:"la description",releasesPerMonth:"la cadence",targetMinor:"le coût cible",
        maximumMinor:"le plafond",name:"le nom",slug:"le nom court",proposedHandle:"le handle proposé",
        language:"la langue",country:"le pays",timezone:"le fuseau horaire"};
      notice.textContent = fieldNames[error.field] ? "Vérifiez " + fieldNames[error.field] + "." : error.message;
      button.disabled = false;
    }
  });
}
const videoMilestones = ["Chaîne","Sujet","Préparation","Revue","Production","Visionnage","Publication"];
const channelMilestones = ["Identité","Thématique","Format","Direction artistique","Voix","Budget","YouTube","Test privé","Activation"];
function progressSteps(labels, current, previousDone) {
  const steps = make("ol",undefined,"steps");
  steps.setAttribute("aria-label","Progression de l’assistant");
  labels.forEach((label,index)=>{
    const item = make("li",label);
    if (index === current) item.setAttribute("aria-current","step");
    else if (previousDone && index < current) item.dataset.state = "done";
    steps.append(item);
  });
  return steps;
}
function wizard(form, milestones, pages, initial = 0, onMove) {
  const indicator = make("div"), body = make("div",undefined,"wizard-step");
  const controls = make("div",undefined,"actions");
  const previous = make("button","Précédent","secondary"), next = make("button","Continuer");
  previous.type = "button"; next.type = "button"; controls.append(previous,next);
  let current = Math.min(Math.max(initial,0),pages.length-1);
  for (const page of pages) body.append(page);
  form.prepend(indicator,body); form.append(controls); form.noValidate = true;
  function show(index,focus) {
    current = index;
    pages.forEach((page,position)=>{ page.hidden = index !== position; });
    indicator.replaceChildren(progressSteps(milestones,index,true));
    previous.hidden = index === 0;
    next.hidden = index === pages.length-1;
    const submit = form.querySelector("button[type=submit]");
    if (submit) submit.hidden = index !== pages.length-1 && pages.length < milestones.length && body.dataset.finalSubmit === "true";
    if (onMove) onMove(index);
    if (focus) { pages[index].tabIndex = -1; pages[index].focus(); }
  }
  function firstInvalid(page) {
    return [...page.querySelectorAll("input,select,textarea")].find(control=>!control.validity.valid);
  }
  previous.addEventListener("click",()=>show(current-1,true));
  next.addEventListener("click",()=>{
    const invalid = firstInvalid(pages[current]);
    if (invalid) invalid.reportValidity(); else show(current+1,true);
  });
  form.addEventListener("submit",event=>{
    if (body.dataset.finalSubmit === "true" && current < pages.length-1) {
      event.preventDefault(); event.stopImmediatePropagation(); next.click(); return;
    }
    const index = pages.findIndex(page=>firstInvalid(page));
    if (index < 0) return;
    event.preventDefault(); event.stopImmediatePropagation();
    show(index,false); firstInvalid(pages[index]).reportValidity();
  },true);
  show(current,false);
  return {show,body};
}
async function channelChoices() {
  const channels = [];
  let offset = 0;
  while (offset !== null) {
    const page = await request(api + "/channels?" + new URLSearchParams({limit:"50",offset:String(offset)}));
    channels.push(...page.items);
    offset = page.nextOffset;
  }
  return channels;
}
async function newStory() {
  const channels = (await channelChoices()).filter(item=>["DRAFT","ONBOARDING","ACTIVE","PAUSED"].includes(item.status));
  if (!channels.length) {
    return empty("Vous avez besoin d’une chaîne","Créez un brouillon de chaîne pour rattacher votre premier sujet.",action("Créer une chaîne",createRoute("channels")));
  }
  const form = make("form",undefined,"panel");
  const channelStep = make("section"); channelStep.append(make("h3","Choisir la chaîne"));
  const channelLabel = make("label","Chaîne");
  const channel = make("select"); channel.required = true;
  channel.append(new Option("Sélectionner une chaîne",""));
  for (const item of channels) channel.append(new Option(item.name,item.id));
  channelLabel.append(channel);
  const channelInfo = make("p",undefined,"muted");
  channelStep.append(channelLabel,channelInfo);
  const syncChannel = ()=>{
    const item = channels.find(row=>row.id === channel.value);
    if (!item) { channelInfo.textContent = "Le sujet sera enregistré dans le profil que vous choisissez."; return; }
    channelInfo.textContent = [item.niche,item.language,getLabel(item.status),item.status === "ACTIVE" ? null : "Brouillon de sujet possible, production en attente d’activation"].filter(Boolean).join(" · ");
  };
  channel.addEventListener("change",syncChannel);
  syncChannel();
  const topic = make("section"); topic.append(make("h3","Définir le sujet"));
  const fields = [
    ["title","Titre du documentaire"],["angle","Question à laquelle le documentaire répond"],["summary","Idée en quelques phrases"],
    ["audience","À qui s’adresse-t-il ?"],["promise","Ce que la vidéo promet de raconter"],
    ["whyNow","Pourquoi ce sujet maintenant ?"],["viewerValue","Ce que le public en retiendra"],
  ].map(([key,title])=>[key,formField(topic,title,"",{required:true,multiline:key === "summary"})]);
  const optional = make("details"); optional.append(make("summary","Compléments du sujet"));
  const opportunity = formField(optional,"Référence éditoriale (facultative)","");
  const differentiation = formField(optional,"Ce qui distingue cet angle (facultatif)","",{multiline:true});
  topic.append(optional);
  const riskLabel = make("label","Risque éditorial");
  const risk = make("select");
  risk.required = true;
  risk.append(new Option("Sélectionnez un niveau",""),new Option("Faible","LOW"),new Option("Moyen","MEDIUM"),
    new Option("Élevé","HIGH"),new Option("Bloquant","BLOCKED"));
  riskLabel.append(risk);
  topic.append(riskLabel);
  const summary = make("section");
  summary.append(make("h3","Enregistrer pour préparer le documentaire"));
  const selected = make("p");
  summary.append(selected,make("p","Vous retrouverez le brouillon dans Mes vidéos. La recherche et les validations éditoriales précèdent le lancement de la production.","muted"));
  const operationId = crypto.randomUUID();
  formSubmit(form,"Enregistrer le brouillon",async()=>{
    const values = Object.fromEntries(fields.map(([key,field])=>[key,field.value.trim()]));
    const created = await request(api+"/stories",{workspaceId,channelProfileId:channel.value,
      ...values,editorialOpportunityRef:opportunity.value.trim() || null,
      differentiationStatement:differentiation.value.trim() || null,riskLevel:risk.value},"POST",operationId);
    location.assign(local("videos",created.id));
  });
  const submit = form.querySelector("button"); submit.type = "submit";
  const flow = wizard(form,videoMilestones,[channelStep,topic,summary],0,()=>{
    const title = fields.find(([key])=>key === "title")[1].value.trim();
    selected.textContent = [title,channel.selectedOptions[0]?.textContent].filter(Boolean).join(" · ");
  });
  flow.body.dataset.finalSubmit = "true"; flow.show(0,false);
  return form;
}
function copyChannelButton(row) {
  const button = make("button","Copier","secondary");
  button.type = "button";
  button.addEventListener("click",() => {
    document.querySelector("#profile-copy")?.remove();
    const form = newDraft({channelProfileId:row.id,name:row.name,slug:row.slug});
    form.id = "profile-copy";
    content.append(form);
    form.querySelector("input").focus();
  });
  return button;
}
function newDraft(source) {
  const form = make("form",undefined,"panel");
  form.append(progressSteps(channelMilestones,0,false),make("h3",source ? "Cloner le profil" : "Donner un nom à la chaîne"),
    make("p",source ? "Le nouveau brouillon reprend les réglages éditoriaux. La connexion et le test YouTube devront être réalisés pour la nouvelle chaîne."
      : "Le brouillon part du modèle documentaire IA et technologie. Les réglages pourront être modifiés à l’étape suivante.","muted"));
  const name = formField(form,"Nom de la chaîne",source ? source.name.slice(0,90) + " — copie" : "",{maxLength:100,required:true,placeholder:"Nom de travail"});
  const advanced = make("details"); advanced.append(make("summary","Modifier l’adresse courte"));
  const slug = formField(advanced,"Adresse courte",source ? source.slug.slice(0,74).replace(/-+$/u,"") + "-copie" : "",{
    maxLength:80,pattern:"[a-z0-9]+(?:-[a-z0-9]+)*",placeholder:"exemple fixture-channel",
  });
  form.append(advanced);
  const automaticSlug = ()=>name.value.normalize("NFD").replace(/[\\u0300-\\u036f]/g,"").toLowerCase()
    .replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,80).replace(/-+$/g,"");
  if (!source) name.addEventListener("input",()=>{ if (slug.dataset.manual !== "true") slug.value = automaticSlug(); });
  slug.addEventListener("input",()=>{ slug.dataset.manual = "true"; });
  const operationId = crypto.randomUUID();
  formSubmit(form,source ? "Créer une copie" : "Créer le brouillon",async () => {
    const identity = {channelProfileId:operationId,name:name.value.trim(),slug:slug.value || automaticSlug()};
    if (!identity.slug) throw new Error("Choisissez un nom contenant au moins une lettre ou un chiffre pour créer l’adresse courte.");
    const created = source
      ? await request(draftsPath + "/" + encodeURIComponent(source.channelProfileId) + "/copies",identity)
      : await request(draftsPath,{...identity,preset:"ia-tech"});
    location.assign(draftLocation(created.channelProfileId) + "&etape=2");
  });
  return form;
}
async function channelAuthorities(path, draft) {
  const overview = await request(path + "/authorities");
  const card = panel("Stratégie et modèle documentaire");
  const publication = overview.published;
  if (publication) {
    card.append(make("p","Stratégie publiée v" + publication.strategyVersion + " · Modèle publié v" + publication.templateVersion));
  }
  if (overview.version !== draft.version) {
    card.append(make("p","Le brouillon a changé. Rechargez la page pour voir la version actuelle.","muted"));
    return card;
  }
  if (!overview.canPublish) {
    card.append(make("p","Le remplacement des versions est bloqué pour ce profil.","muted"));
    return card;
  }

  const model = publication?.template;
  const form = make("form");
  form.append(make("p","La stratégie publiée reprend le brouillon enregistré. Vérifiez le modèle avant de publier.","muted"));
  const grid = make("div",undefined,"grid");
  form.append(grid);
  const modelVersion = formField(grid,"Nom de version du modèle",model?.templateVersion ?? "1.0.0",{required:true,maxLength:64});
  const target = formField(grid,"Durée cible en secondes",model ? model.targetDurationMs / 1000 : 600,{
    type:"number",min:"480.001",max:"719.999",step:"0.001",required:true,
  });
  const concurrency = formField(grid,"Médias à l’écran simultanément",model?.maximumConcurrentAssets ?? 4,{
    type:"number",min:"1",max:"32",step:"1",required:true,
  });
  const details = make("details");
  details.append(make("summary","Durées des séquences"));
  form.append(details);
  const zoneNames = {INTRO:"Introduction",BODY:"Corps du récit",OUTRO:"Conclusion"};
  const suggestedDurations = {INTRO:[10,60],BODY:[450,660],OUTRO:[10,60]};
  const zoneFields = documentaryZones.map((binding) => {
    const existing = model?.zones.find((item) => item.name === binding.zone);
    const group = make("fieldset",undefined,"toolbar");
    group.append(make("legend",zoneNames[binding.zone]));
    const [suggestedMin,suggestedMax] = suggestedDurations[binding.zone];
    const minimum = formField(group,"Minimum en secondes",existing ? existing.minimumDurationMs / 1000 : suggestedMin,{
      type:"number",min:"0.001",step:"0.001",required:true,
    });
    const maximum = formField(group,"Maximum en secondes",existing ? existing.maximumDurationMs / 1000 : suggestedMax,{
      type:"number",min:"0.001",step:"0.001",required:true,
    });
    details.append(group);
    return {binding,minimum,maximum};
  });

  formSubmit(form,"Publier la stratégie et le modèle",async () => {
    await request(path + "/authorities",{expectedVersion:draft.version,template:{
      templateVersion:modelVersion.value.trim(),
      targetDurationMs:Math.round(Number(target.value) * 1000),
      maximumConcurrentAssets:Number(concurrency.value),
      zones:zoneFields.map(({binding,minimum,maximum}) => ({
        name:binding.zone,layoutId:binding.layoutId,typographyId:binding.typographyId,
        minimumDurationMs:Math.round(Number(minimum.value) * 1000),
        maximumDurationMs:Math.round(Number(maximum.value) * 1000),
      })),
    }});
    location.reload();
  });
  card.append(form);
  return card;
}
async function editDraft(id) {
  const path = draftsPath + "/" + encodeURIComponent(id);
  const data = await request(path);
  const back = link("← Mes chaînes",local("channels")); back.className = "breadcrumb";
  content.append(back,titleBlock(data.name,data.niche),badge(data.status));
  const form = make("form",undefined,"panel");
  const sections = channelMilestones.slice(0,6).map(label=>{
    const section = make("section"); section.append(make("h3",label)); return section;
  });
  const [identity,theme,format,direction,voices,budget] = sections;
  const name = formField(identity,"Nom",data.name,{required:true,maxLength:100});
  const identityAdvanced = make("details"); identityAdvanced.append(make("summary","Adresse et identité YouTube"));
  const slug = formField(identityAdvanced,"Adresse courte",data.slug,{required:true,maxLength:80,pattern:"[a-z0-9]+(?:-[a-z0-9]+)*"});
  const handle = formField(identityAdvanced,"Identifiant public YouTube",data.proposedHandle,{maxLength:31});
  identity.append(identityAdvanced);
  const niche = formField(theme,"Thématique",data.niche,{required:true,maxLength:300});
  const language = formField(format,"Langue",data.language,{required:true,maxLength:16});
  const country = formField(format,"Pays",data.country,{maxLength:2});
  const zone = formField(format,"Fuseau horaire",data.timezone,{required:true,maxLength:80});
  format.append(make("p","Format documentaire · Durée cible de 8 à 12 minutes","muted"));
  const cadence = formField(budget,"Vidéos par mois",data.settings.releasesPerMonth,{type:"number",min:"1",max:"31",required:true});
  const target = formField(budget,"Coût cible par vidéo (USD)",Number(data.settings.budget.targetMinor)/100,{type:"number",min:"0.01",max:"0.10",step:"0.01",required:true});
  const maximum = formField(budget,"Plafond par vidéo (USD)",Number(data.settings.budget.maximumMinor)/100,{type:"number",min:"0.01",max:"0.15",step:"0.01",required:true});
  budget.append(make("p","L’enveloppe inclut les dépenses variables et les reprises facturées. ChatGPT Pro et les serveurs existants en sont exclus.","muted"));
  const voice = optionField(voices,"Voix utilisée par ce profil",[
    ["","Voix par défaut du profil"],[supertonicF1ProfileKey,"Supertonic 3 · F1 · français"],
    ["french-mvp-v1","Google Neural2-F · français"],["piper-siwis-fr-v1","Piper Siwis · qualification interne"],
    ...(!data.settings.voiceProfileKey || [supertonicF1ProfileKey,"french-mvp-v1","piper-siwis-fr-v1"].includes(data.settings.voiceProfileKey)
      ? [] : [[data.settings.voiceProfileKey,"Voix enregistrée sur ce profil"]]),
  ]);
  voice.value = data.settings.voiceProfileKey ?? "";
  const media = await referenceIndex();
  if (media?.provenance === "LOCAL_PREVIEW_IMPORTED" && (media.assets?.includes("voice-1-00") || media.assets?.includes("voice-supertonic"))) voices.append(voiceSamples(media));
  else voices.append(make("p","La comparaison vocale apparaît lorsqu’elle est disponible pour cet espace.","muted"));
  const directionAdvanced = make("details"); directionAdvanced.append(make("summary","Réglages du modèle"));
  const template = formField(directionAdvanced,"Référence du modèle visuel",data.settings.templateKey,{maxLength:128});
  direction.append(directionAdvanced);
  const description = formField(identity,"Description publique",data.description,{multiline:true,maxLength:1000,rows:4});
  const strategy = data.settings.strategy;
  const audience = formField(theme,"Public",strategy.targetAudience,{multiline:true,required:true,maxLength:1000,rows:2});
  const promise = formField(theme,"Promesse éditoriale",strategy.editorialPromise,{multiline:true,required:true,maxLength:1000,rows:2});
  const style = formField(direction,"Style éditorial",strategy.editorialStyle,{multiline:true,required:true,maxLength:1000,rows:2});
  const pillars = formField(theme,"Sujets récurrents, un par ligne",strategy.contentPillars.join("\\n"),{multiline:true,required:true,rows:3});
  const rules = formField(direction,"Consignes éditoriales, une par ligne",strategy.editorialConstraints.join("\\n"),{multiline:true,rows:3});
  const sources = formField(direction,"Sources prioritaires, une par ligne",data.settings.sourcePriorities.join("\\n"),{multiline:true,required:true,rows:3});
  direction.append(make("p","Droits vérifiés avant utilisation · conservation des images retenues pendant 90 jours après leur dernière utilisation.","muted"));
  const value = (input) => input.value.trim() || null;
  const lines = (input) => input.value.split("\\n").map((line)=>line.trim()).filter(Boolean);
  formSubmit(form,"Enregistrer le profil",async () => {
    await request(path,{expectedVersion:data.version,draft:{
      name:name.value,slug:slug.value,niche:niche.value,language:language.value,country:value(country),timezone:zone.value,
      proposedHandle:value(handle),description:value(description),expectedYoutubeChannelId:data.expectedYoutubeChannelId,
      settings:{
        ...data.settings,voiceProfileKey:value(voice),templateKey:value(template),
        sourcePriorities:lines(sources),releasesPerMonth:Number(cadence.value),
        budget:{currency:"USD",targetMinor:Math.round(Number(target.value)*100),maximumMinor:Math.round(Number(maximum.value)*100)},
        strategy:{targetAudience:audience.value,editorialPromise:promise.value,
          editorialStyle:style.value,contentPillars:lines(pillars),editorialConstraints:lines(rules)},
      },
    }},"PUT");
    location.reload();
  });
  const currentStep = Number(new URLSearchParams(location.search).get("etape") ?? "1");
  wizard(form,channelMilestones,sections,Number.isInteger(currentStep) ? currentStep-1 : 0,index=>{
    const current = new URL(location.href); current.searchParams.set("etape",String(index+1));
    history.replaceState(null,"",current.pathname+current.search+current.hash);
  });
  form.append(action("Connexion YouTube et activation","#chain-connection",true));
  const pack = panel("7. Connecter la chaîne YouTube"); pack.id = "chain-connection";
  pack.append(link("Télécharger le dossier de création",path + "/provisioning-pack"),
    make("p","Le dossier indique les champs restants et les étapes officielles de création.","muted"),
    link("Ouvrir la création de chaîne YouTube","https://www.youtube.com/create_channel"));
  if (["DRAFT","ONBOARDING","ACTIVE","PAUSED"].includes(data.status)) {
    if (data.expectedYoutubeChannelId) {
      pack.append(make("p","L’identité de la chaîne a été vérifiée. Le test privé reste distinct.","muted"));
    }
    if (!data.proposedHandle) {
      pack.append(make("p","Enregistrez le handle de la chaîne créée sur YouTube.","muted"));
    } else if (youtubeOrigin) {
      const url = new URL("/cockpit", youtubeOrigin);
      url.search = new URLSearchParams({vue:"channels",brouillon:id});
      pack.append(link("Ouvrir la connexion YouTube",url.href));
    } else {
      const connection = make("form");
      const label = make("label");
      const consent = make("input");
      consent.type = "checkbox";
      consent.required = true;
      label.append(consent," J’autorise la connexion de " + data.proposedHandle + " et j’accepte les ",link("conditions","/terms")," et la ",link("notice de confidentialité","/privacy"),".");
      connection.append(label);
      formSubmit(connection,data.expectedYoutubeChannelId ? "Reconnecter YouTube" : "Connecter YouTube",async () => {
        const notice = await request(path + "/youtube/notice");
        const response = await request(path + "/youtube/start",{accepted:true,privacyVersion:notice.privacyVersion,termsVersion:notice.termsVersion});
        const authorization = new URL(response.authorizationUrl);
        if (authorization.origin !== "https://accounts.google.com") throw new Error("Redirection Google indisponible.");
        location.assign(authorization.toString());
      });
      pack.append(connection);
    }
  }
  content.append(form);
  try {
    content.append(await channelAuthorities(path,data));
  } catch (error) {
    if (error.status !== 404) content.append(make("p","Versions de stratégie et de modèle indisponibles.","muted"));
  }
  content.append(pack);
  try {
    const activation = await request(path + "/private-test");
    const testCard = panel("8. Vérifier la connexion en privé");
    const activationCard = panel("9. Activer la chaîne");
    testCard.id = "chain-private-test";
    activationCard.id = "chain-activation";
    if (activation.receipt) {
      for (const control of form.elements) control.disabled = true;
      form.append(make("p","Le profil est gelé pour conserver la preuve de ce test privé.","muted"));
    }
    const messages = {
      UNCONNECTED:"Connectez YouTube pour ce profil.",
      INSUFFICIENT_PERMISSIONS:"Les permissions YouTube requises ne sont pas accordées. Reconnectez la chaîne.",
      RECONNECT_REQUIRED:"Reconnectez YouTube avant le test.",
      AUTHORITIES_REQUIRED:"Publiez les versions de stratégie et de modèle de ce profil avant le test.",
      AVAILABLE:"Le test envoie un seul média technique en privé.",
      PROOF_REQUIRED:"La preuve disponible ne correspond plus à la version de ce profil.",
      ACTIVATED:"Cette chaîne est déjà activée.",
    };
    testCard.append(make("p",messages[activation.availability] ?? "État du test indisponible."));
    const testStatus = {AUTHORIZED:"Autorisé, en attente du Scheduler",RUNNING:"En cours ou en attente de preuve",
      CONFIRMED:"Vidéo privée confirmée",FAILED:"Test bloqué avant l’envoi",UNKNOWN:"Résultat incertain, activation bloquée"};
    if (activation.receipt) testCard.append(make("p",testStatus[activation.receipt.status] ?? "Reçu indisponible."));
    if (activation.availability === "AVAILABLE" && activation.enabled && !activation.receipt) {
      const qualification = make("form");
      const label = make("label");
      const confirmation = make("input");
      confirmation.type = "checkbox";
      confirmation.required = true;
      label.append(confirmation," J’autorise un seul envoi du média technique avec une visibilité privée.");
      qualification.append(label);
      formSubmit(qualification,"Autoriser le test privé",async () => {
        await request(path + "/private-test",{expectedVersion:data.version,confirmation:"UPLOAD_PRIVATE_CALIBRATION_ONCE"});
        location.reload();
      });
      testCard.append(qualification);
    } else if (activation.availability === "AVAILABLE" && activation.receipt?.status === "CONFIRMED") {
      const create = make("form");
      formSubmit(create,"Activer cette chaîne",async () => {
        await request(path + "/activate",{expectedVersion:data.version});
        location.reload();
      });
      activationCard.append(create);
    } else if (activation.availability === "ACTIVATED") activationCard.append(make("p","Cette chaîne est active."));
    else activationCard.append(make("p","L’activation sera disponible après la confirmation du test privé.","muted"));
    if (!activation.enabled && !activation.receipt) testCard.append(make("p","Le test technique privé est désactivé sur cet environnement.","muted"));
    content.append(testCard,activationCard);
  } catch (error) {
    if (error.status !== 404) content.append(make("p","État du test privé indisponible.","muted"));
  }
  content.append(disclosure("Détails techniques",make("p","Référence du profil · " + id + " · version " + data.version,"text")));
}

async function agents(offset) {
  const params = new URLSearchParams(location.search);
  const channelId = params.get("chaine");
  const query = new URLSearchParams({limit:"25",offset:String(offset)});
  if (channelId) query.set("channelId",channelId);
  const data = await request(api + "/agents?" + query);
  const summary = panel("Équipe de la Factory");
  summary.append(make("p",data.mandates.length + " spécialistes définis · Référentiel " + data.mandateVersion),
    make("p","Les mandats sont mutualisés entre les chaînes. Le registre actuel prouve les étapes du moteur, pas encore l’identité d’un agent qui les exécute. Aucun spécialiste autonome n’est déclaré actif sur cette seule base.","muted"));
  const grid = make("div",undefined,"grid");
  for (const role of data.mandates) {
    const item = make("details",undefined,"panel");
    item.append(make("summary",role.id + " · " + role.title),make("p",role.department,"muted"),
      make("p","Compétences : " + role.skills),
      make("p","Livrable : " + role.deliverable),
      make("p","Contrôle : " + role.reviewer),
      make("p","Limites : " + role.limits,"muted"),
      make("p","Exécution spécialiste : non attestée","muted"));
    grid.append(item);
  }
  summary.append(grid);
  const history = panel("Travail du moteur par chaîne");
  history.append(make("p","Dernière lecture : " + time(data.readAt) + " · Les baux actifs sont des preuves enregistrées, pas des signaux de vie en temps réel.","muted"));
  const form = make("form",undefined,"toolbar");
  form.method = "GET"; form.action = base;
  const hidden = make("input"); hidden.type = "hidden"; hidden.name = "vue"; hidden.value = "agents";
  const label = make("label","Chaîne"); const select = make("select"); select.name = "chaine";
  const all = make("option","Toutes les chaînes"); all.value = ""; select.append(all);
  for (const channel of data.channels) {
    const option = make("option",channel.name); option.value = channel.id; select.append(option);
  }
  if (channelId && !data.channels.some(channel=>channel.id===channelId)) {
    const current = make("option","Chaîne filtrée hors liste"); current.value=channelId; select.append(current);
  }
  select.value = channelId ?? ""; label.append(select);
  const apply = make("button","Filtrer"); apply.type="submit"; form.append(hidden,label,apply);
  form.addEventListener("submit",event=>{
    event.preventDefault();
    const next = new URLSearchParams({vue:"agents"});
    if (select.value) next.set("chaine",select.value);
    location.assign(base + "?" + next);
  });
  history.append(form);
  if (data.channelsTruncated) history.append(make("p","Liste des chaînes limitée aux 100 derniers profils.","muted"));
  const stateLabel = (state) => ({
    ENGINE_LEASE_ACTIVE:"Bail moteur actif",ENGINE_UNCERTAIN:"Exécution à réconcilier",
    PENDING:"En attente",SUCCEEDED:"Étape réussie",FAILED:"Échec",BLOCKED:"Bloquée",
    CANCELED:"Annulée",WAITING_REVIEW:"En attente de revue",SKIPPED:"Ignorée",UNKNOWN:"Inconnu",
  })[state] ?? "État enregistré : " + String(state ?? "inconnu");
  table(history,["Chaîne / vidéo","Étape / rôle prévu","État moteur","Dernière tentative"],data.items.map(row=>{
    const production = make("div"); production.append(make("p",row.channelName ?? "Chaîne inconnue"),
      link(row.title ?? "Production",local("productions",row.productionId)));
    const assignment=make("div"); assignment.append(make("p",phaseLabel(row.stepKey)),
      make("p",row.stepKey ?? "Étape inconnue","muted"),
      make("p",row.proposedRole ? "Rôle prévu : " + row.proposedRole : "Rôle non attribué","muted"));
    const state=make("div"); state.append(make("p",stateLabel(row.engineState)),
      make("p","Début : " + time(row.stepStartedAt) + " · Fin : " + time(row.stepFinishedAt),"muted"));
    if (row.errorCode) state.append(make("p","Code : " + row.errorCode,"warning"));
    const proof=make("div");
    proof.append(make("p",row.attemptId ? "Tentative " + row.attemptNumber + " · " + row.attemptStatus : "Aucune tentative attestée"),
      make("p","Début : " + time(row.attemptStartedAt) + " · Fin : " + time(row.attemptFinishedAt),"muted"));
    if (row.leaseExpiresAt) proof.append(make("p","Bail : " + time(row.leaseExpiresAt),"muted"));
    if (row.attemptId) proof.append(make("p","Référence : " + row.attemptId,"muted"));
    return [production,assignment,state,proof];
  }),"Aucune étape enregistrée pour ce filtre. Cela ne prouve pas qu’un agent est disponible.");
  const pager=make("div",undefined,"actions");
  const pageLink=(label,position)=>{
    const next=new URLSearchParams({vue:"agents",page:String(position)});
    if(channelId) next.set("chaine",channelId);
    return action(label,base + "?" + next,true);
  };
  if(offset>0) pager.append(pageLink("Précédent",Math.max(0,offset-25)));
  if(data.nextOffset!==null) pager.append(pageLink("Suivant",data.nextOffset));
  history.append(pager);
  content.append(history,summary);
}

async function openSession() {
  const marker = document.querySelector("#login-status");
  try {
    const response = await fetch("/cockpit/auth/session",{credentials:"same-origin",cache:"no-store"});
    if (response.status === 401) { marker.textContent = ""; login.hidden = false; return; }
    if (!response.ok) throw new Error("La connexion propriétaire est indisponible.");
    session = await response.json();
    if (session.authenticated !== true || typeof session.workspaceId !== "string") throw new Error("La connexion propriétaire est indisponible.");
    workspaceId = session.workspaceId;
    login.hidden = true;
    workspace.hidden = false;
    const logout = document.querySelector("#logout");
    logout.addEventListener("click",async ()=>{
      logout.disabled = true;
      try { await request("/cockpit/auth/logout",{}); location.replace(base); }
      catch (error) { status.textContent = error.message; logout.disabled = false; }
    });
    const params = new URLSearchParams(location.search);
    const candidate = params.get("vue");
    const view = views.has(candidate) ? candidate : "overview";
    for (const [key,[label,icon]] of views) {
      const anchor = link("",local(key));
      const symbol = make("span",icon,"nav-mark"); symbol.setAttribute("aria-hidden","true");
      anchor.append(symbol,make("span",label));
      if (key === view) anchor.setAttribute("aria-current","page");
      document.querySelector("#views").append(anchor);
    }
    const id = params.get("detail");
    const filter = params.get("etat");
    const offset = Number(params.get("page") ?? 0);
    const creating = params.get("nouveau") === "1";
    const draftId = params.get("brouillon");
    const [pageTitle,,subtitle] = views.get(view);
    const loading = make("p","Chargement de votre espace…","loading");
    loading.setAttribute("role","status"); content.append(loading);
    content.setAttribute("aria-busy","true");
    const newVideo = action("Créer une vidéo",createRoute("videos"));
    const newChannel = action("Créer une chaîne",createRoute("channels"),true);
    try {
      if (view === "videos" && id) await video(id);
      else if (view === "videos" && params.get("apercu") === "apollo-11") await apolloPreview();
      else if (view === "productions" && id) await production(id);
      else if (view === "channels" && draftId) await editDraft(draftId);
      else if (creating && (view === "videos" || view === "channels")) {
        const back = link("← " + pageTitle,local(view)); back.className = "breadcrumb";
        content.append(back,titleBlock(view === "videos" ? "Créer une vidéo" : "Créer une chaîne"),
          view === "videos" ? await newStory() : newDraft());
      } else {
        const pageActions = {overview:[newVideo,newChannel],videos:[newVideo],channels:[newChannel],productions:[],agents:[action("Actualiser",location.pathname + location.search,true)]}[view];
        content.append(titleBlock(pageTitle,subtitle,pageActions));
        if (view === "overview") await overview();
        else if (view === "agents") await agents(Number.isSafeInteger(offset) && offset >= 0 ? offset : 0);
        else await list(view,filter,Number.isSafeInteger(offset) && offset >= 0 ? offset : 0);
      }
    } finally {
      loading.remove(); content.setAttribute("aria-busy","false");
    }
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  } catch (error) {
    if (workspace.hidden) {
      marker.textContent = "La connexion sécurisée est momentanément indisponible. Réessayez dans quelques instants.";
      login.hidden = false;
    } else status.textContent = error.message || "Le contenu est momentanément indisponible.";
  }
}
openSession();
`;

export function cockpitPage(authEnabled: boolean, youtubeOrigin?: string): { html: string; csp: string } {
  const digest = (value: string) => createHash("sha256").update(value).digest("base64");
  const csp = `default-src 'none'; script-src 'sha256-${digest(script)}'; style-src 'sha256-${digest(style)}'; connect-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
  const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cockpit · MediaPilot Factory</title><style>${style}</style></head>
<body><a class="action skip" href="#content">Aller au contenu</a>
<div id="login" class="public-shell"><header class="public-top">${studioBrand}<a href="/">Retour à l’accueil</a></header>
<main class="login-frame"><div class="login-grid"><section class="login-card"><h1>Accès administrateur sécurisé</h1>
<p>Connectez-vous avec le compte GitHub autorisé pour accéder à votre studio.</p>
<p id="login-status" class="muted" role="status">${authEnabled ? "Vérification de la session…" : "La connexion propriétaire est indisponible."}</p>
${authEnabled ? `<a class="action" href="/cockpit/auth/github/start">Se connecter avec GitHub</a>` : ""}
</section>${studioEditingVisual}</div></main></div>
<div id="workspace" class="workspace"${youtubeOrigin ? ` data-youtube-origin="${new URL(youtubeOrigin).origin}"` : ""} hidden>
<aside class="sidebar"><div>${studioBrand}<nav id="views" class="side-nav" aria-label="Navigation principale"></nav></div>
<details class="profile"><summary>Compte administrateur</summary><a href="?vue=channels">Paramètres des chaînes</a><details><summary>Aide</summary><p class="muted">Retrouvez vos décisions en attente dans Accueil. La fiche de chaque vidéo indique son état et la prochaine action.</p></details><a href="/privacy">Confidentialité</a><a href="/terms">Conditions d’utilisation</a><button type="button" id="logout" class="secondary">Se déconnecter</button></details></aside>
<main class="view-content" id="content" tabindex="-1"><p id="status" role="status" class="warning"></p></main></div>
${authEnabled ? `<script>${script}</script>` : ""}</body></html>`;
  return { html, csp };
}
