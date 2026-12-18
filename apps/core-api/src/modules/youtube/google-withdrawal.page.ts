import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";

const script = String.raw`"use strict";
(function () {
  const ids = ["workspaceId", "channelProfileId", "platformConnectionId"];
  const field = id => document.getElementById(id);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const parameters = new URLSearchParams(location.search);
  for (const id of ids) {
    const values = parameters.getAll(id);
    if (values.length === 1 && uuid.test(values[0])) field(id).value = values[0];
  }
  field("withdrawal").addEventListener("submit", async event => {
    event.preventDefault();
    if (field("submit").disabled) return;
    if (!field("confirm").checked) {
      field("status").textContent = "Confirmez votre demande de retrait avant de l’envoyer.";
      return;
    }
    if (ids.some(id => !uuid.test(field(id).value)) || !field("credential").value.trim()) {
      field("status").textContent = "Vérifiez le contexte de la connexion et votre credential OWNER.";
      return;
    }
    field("submit").disabled = true;
    let bearer = field("credential").value;
    field("credential").value = "";
    try {
      const body = Object.fromEntries(ids.map(id => [id, field(id).value]));
      const response = await fetch("/api/v1/connections/youtube/withdraw", {
        method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
        credentials: "same-origin", redirect: "error", cache: "no-store", body: JSON.stringify(body)
      });
      bearer = "";
      if (!response.ok) throw new Error("Withdrawal not confirmed");
      const result = await response.json();
      if (result.status !== "WITHDRAWAL_RECORDED" || result.remoteDeletionVerified !== false) throw new Error("Unexpected receipt");
      field("status").textContent = "Demande enregistrée. Révocation distante et effacement des copies non vérifiés ; le traitement reste à suivre.";
    } catch {
      field("status").textContent = "Demande non confirmée. Faites vérifier son état avant une nouvelle tentative.";
      field("submit").disabled = false;
    } finally { bearer = ""; }
  });
})();`;
const style = "body{font:1rem/1.6 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;color:#172536}label{display:block;margin:1rem 0}input{display:block;box-sizing:border-box;width:100%;padding:.6rem}.confirmation input{display:inline;width:auto}button{padding:.8rem 1.2rem;background:#234d7d;color:white;border:0;border-radius:.3rem}button:disabled{opacity:.6}small{color:#475569}";
const digest = (value: string): string => createHash("sha256").update(value).digest("base64");
const csp = `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'; script-src 'sha256-${digest(script)}'; style-src 'sha256-${digest(style)}'`;
const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MediaPilot — Retirer l’accès YouTube</title><style>${style}</style></head><body><main>
<h1>Retirer l’accès YouTube</h1><p>Cette demande arrête les accès métier de la connexion concernée et engage le traitement du retrait et de l’effacement. Son accusé ne signifie pas que les copies ont déjà été effacées. Aucune acceptation actuelle des textes n’est requise.</p>
<p>L’opérateur peut vous fournir un lien prérempli pour votre connexion. Vous pouvez aussi <a href="https://myaccount.google.com/permissions">retirer l’accès dans Google</a> ou écrire à <a href="mailto:contact@example.invalid">contact@example.invalid</a>.</p>
<form id="withdrawal" autocomplete="off">
<label>Espace<input id="workspaceId" required maxlength="36" autocomplete="off"></label>
<label>Profil de chaîne<input id="channelProfileId" required maxlength="36" autocomplete="off"></label>
<label>Connexion YouTube<input id="platformConnectionId" required maxlength="36" autocomplete="off"></label>
<label>Credential OWNER temporaire<input id="credential" type="password" required maxlength="512" autocomplete="off" spellcheck="false"></label>
<label class="confirmation"><input id="confirm" type="checkbox" required>Je demande le retrait de cette connexion et le traitement de l’effacement de ses données.</label>
<button id="submit" type="submit">Envoyer ma demande de retrait</button></form><p id="status" role="status" aria-live="polite"></p>
<small>Le credential reste uniquement en mémoire pendant la requête ; il n’est pas ajouté à une URL ou conservé dans le navigateur.</small><p><a href="/privacy">Confidentialité</a> · <a href="/terms">Conditions</a></p>
</main><script>${script}</script></body></html>`;

export function registerGoogleWithdrawalPage(app: FastifyInstance): void {
  app.get("/google-withdrawal", async (_request, reply) => reply
    .header("cache-control", "no-store").header("referrer-policy", "no-referrer")
    .header("x-content-type-options", "nosniff").header("content-security-policy", csp)
    .type("text/html; charset=utf-8").send(html));
}
