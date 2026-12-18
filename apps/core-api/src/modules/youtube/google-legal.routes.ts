import type { GoogleLegalGate } from "@mediapilot/application";
import type { FastifyInstance } from "fastify";
import { registerGoogleWithdrawalPage } from "./google-withdrawal.page.js";

function escape(value:string):string { return value.replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]!)); }
// Preserve the approved text while making its HTTPS references usable. All
// other markup remains text; this is deliberately not a general HTML renderer.
function noticeHtml(value:string):string {
  const references=/\[([^\]\r\n]{1,200})\]\((https:\/\/[^\s<>"')]{1,2048})\)|(https:\/\/[^\s<>"'\])]{1,2048})/g;
  let html="",cursor=0;
  for(const match of value.matchAll(references)) {
    html+=escape(value.slice(cursor,match.index));
    const raw=match[2]??match[3]!;
    const href=match[2]?raw:raw.replace(/[.,;:!?]+$/u,"");
    try {
      const url=new URL(href);
      if(url.protocol!=="https:"||url.username||url.password)throw new Error("Invalid reference");
      html+=`<a href="${escape(href)}" rel="noreferrer">${escape(match[1]??href)}</a>${escape(raw.slice(href.length))}`;
    } catch { html+=escape(match[0]); }
    cursor=match.index+match[0].length;
  }
  return html+escape(value.slice(cursor));
}
export function registerGoogleLegalPages(app:FastifyInstance,gate:GoogleLegalGate|undefined):void{
  registerGoogleWithdrawalPage(app);
  for(const path of ["/privacy","/terms"] as const) app.get(path,async(_request,reply)=>{
    reply.header("cache-control","no-store").header("referrer-policy","no-referrer").header("x-content-type-options","nosniff")
      .header("content-security-policy","default-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'").type("text/html; charset=utf-8");
    const notice=gate?.notice;
    if(!notice)return reply.status(503).send('<!doctype html><html lang="fr"><meta charset="utf-8"><title>MediaPilot</title><p>Les documents approuvés ne sont pas encore disponibles. La connexion Google est fermée.</p><p>Contact : contact@example.invalid</p><p><a href="/google-withdrawal">Demander un retrait</a></p></html>');
    const privacy=path==="/privacy",title=privacy?"Confidentialité":"Conditions d’utilisation";
    return reply.send(`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — MediaPilot</title><style>body{font:1rem/1.6 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}a{overflow-wrap:anywhere}</style><main><h1>${title}</h1><p>Version ${escape(privacy?notice.privacyVersion:notice.termsVersion)}</p><pre>${noticeHtml(privacy?notice.privacyText:notice.termsText)}</pre><p><a href="https://myaccount.google.com/permissions">Retirer l’accès Google</a> · <a href="mailto:contact@example.invalid">Demander le retrait et l’effacement à MediaPilot</a></p><p>Le retrait dans Google ne prouve pas l’effacement des copies locales. <a href="/google-withdrawal">Demander le retrait dans Core</a> reste accessible sans acceptation actuelle des textes.</p><a href="/api/v1/connections/youtube/connect">Connexion YouTube</a></main></html>`);
  });
}
