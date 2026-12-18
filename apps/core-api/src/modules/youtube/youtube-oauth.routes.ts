import { type GoogleLegalGate, type GoogleLegalAcceptance, sameYoutubeScopes, YOUTUBE_DATA_SCOPES, type ChannelProvisioningAuthority, type ChannelProvisioningRepository } from "@mediapilot/application";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";
import { requestedYoutubeOAuthScopes, type YoutubeOAuthConfig } from "../../youtube-oauth-config.js";
import {
  buildGoogleYoutubeAuthorizationUrl,
  createYoutubePkceChallenge,
  YoutubeOAuthError,
  type YoutubeOAuthErrorCode,
  type YoutubeOAuthStateCodec,
  type YoutubeOAuthStateContext,
} from "./youtube-oauth.js";
import { YoutubeCockpitReturn, youtubeCallbackPath, youtubeCockpitResumePath } from "./youtube-cockpit-return.js";
import {
  YoutubeConnectionError,
  type YoutubeConnectionErrorCode,
  type YoutubeOAuthConnectionCompletion,
  type YoutubeConnectionRenewal,
} from "./youtube-connection.js";
import {
  YoutubeChannelVerificationError,
  type YoutubeChannelVerificationErrorCode,
} from "./youtube-channel-verifier.js";

export interface YoutubeOAuthRouteDependencies {
  readonly legal?: GoogleLegalGate;
  readonly access: ApiAccess;
  readonly config: YoutubeOAuthConfig;
  readonly stateCodec: Pick<YoutubeOAuthStateCodec, "issue" | "verify">;
  readonly completion: YoutubeOAuthConnectionCompletion;
  readonly renewal?: Pick<YoutubeConnectionRenewal,"execute">;
  readonly cockpit?: Readonly<{
    authenticate(request: FastifyRequest, write: boolean): Promise<ChannelProvisioningAuthority>;
    repository: Pick<ChannelProvisioningRepository, "get">;
  }>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_CALLBACK_VALUE_LENGTH = 4096;
const CORRELATION_COOKIE_NAME = "__Secure-mediapilot_youtube_oauth";
const CORRELATION_COOKIE_PATH = youtubeCallbackPath;
const CORRELATION_COOKIE_MAX_AGE_SECONDS = 600;
const CORRELATION_NONCE_BYTES = 32;
const BASE64URL_SHA256_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

function invalidState(): YoutubeOAuthError {
  return new YoutubeOAuthError("YOUTUBE_OAUTH_STATE_INVALID", "YouTube OAuth state is invalid.");
}

function requestInvalid(): YoutubeOAuthError {
  return new YoutubeOAuthError("YOUTUBE_OAUTH_REQUEST_INVALID", "YouTube OAuth request is invalid.");
}

function parseUrl(rawUrl: string): URL {
  return new URL(rawUrl, "http://localhost");
}

function exactSingleParameters(url: URL, names: readonly string[]): Record<string, string> {
  const actualNames = [...url.searchParams.keys()].sort();
  const expectedNames = [...names].sort();
  if (actualNames.length !== expectedNames.length || actualNames.some((name, index) => name !== expectedNames[index])) {
    throw requestInvalid();
  }
  const values: Record<string, string> = {};
  for (const name of names) {
    const entries = url.searchParams.getAll(name);
    if (entries.length !== 1 || entries[0] === undefined) throw requestInvalid();
    values[name] = entries[0];
  }
  return values;
}

function isCanonicalBoundedValue(value: string): boolean {
  return value.length > 0 && value.length <= MAX_CALLBACK_VALUE_LENGTH && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}

function hashBrowserNonce(nonce: string): string {
  return createHash("sha256").update(nonce, "utf8").digest("base64url");
}

function correlationCookie(value: string, maxAge: number): string {
  return `${CORRELATION_COOKIE_NAME}=${value}; Path=${CORRELATION_COOKIE_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCorrelationCookie(reply: FastifyReply): void {
  reply.header("set-cookie", correlationCookie("", 0));
}

function readCorrelationNonce(cookieHeader: string | undefined): string | undefined {
  if (cookieHeader === undefined) return undefined;
  const values = cookieHeader
    .split(";")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith(`${CORRELATION_COOKIE_NAME}=`))
    .map((entry) => entry.slice(CORRELATION_COOKIE_NAME.length + 1));
  if (values.length !== 1) return undefined;
  const nonce = values[0]!;
  if (!BASE64URL_SHA256_PATTERN.test(nonce)) return undefined;
  const decoded = Buffer.from(nonce, "base64url");
  if (decoded.length !== CORRELATION_NONCE_BYTES || decoded.toString("base64url") !== nonce) return undefined;
  return nonce;
}

function correlationMatches(expectedHash: string, cookieHeader: string | undefined): boolean {
  const nonce = readCorrelationNonce(cookieHeader);
  if (nonce === undefined || !BASE64URL_SHA256_PATTERN.test(expectedHash)) return false;
  const actual = Buffer.from(hashBrowserNonce(nonce), "base64url");
  const expected = Buffer.from(expectedHash, "base64url");
  return expected.length === 32 &&
    expected.toString("base64url") === expectedHash &&
    timingSafeEqual(actual, expected);
}

type YoutubeCallbackErrorCode = YoutubeOAuthErrorCode |
  YoutubeConnectionErrorCode |
  YoutubeChannelVerificationErrorCode;

function statusFor(code: YoutubeCallbackErrorCode): number {
  if (code === "YOUTUBE_OAUTH_STATE_EXPIRED") return 410;
  if (code === "YOUTUBE_OAUTH_REAUTH_REQUIRED") return 401;
  if (code === "YOUTUBE_CHANNEL_MISMATCH") return 409;
  if (code === "YOUTUBE_CONNECTION_PERSISTENCE_FAILED") return 503;
  if (code === "YOUTUBE_CHANNEL_VERIFICATION_FAILED") return 502;
  if (code === "YOUTUBE_OAUTH_PROVIDER_ERROR" || code === "YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED") return 502;
  if (code === "YOUTUBE_OAUTH_REQUEST_INVALID") return 422;
  return 400;
}

function publicMessage(code: YoutubeCallbackErrorCode): string {
  const messages: Record<YoutubeCallbackErrorCode, string> = {
    YOUTUBE_OAUTH_REQUEST_INVALID: "YouTube OAuth request is invalid.",
    YOUTUBE_OAUTH_STATE_INVALID: "YouTube OAuth state is invalid.",
    YOUTUBE_OAUTH_STATE_EXPIRED: "YouTube OAuth state has expired.",
    YOUTUBE_OAUTH_CONSENT_DENIED: "YouTube OAuth consent was denied.",
    YOUTUBE_OAUTH_PROVIDER_ERROR: "YouTube OAuth provider returned an error.",
    YOUTUBE_OAUTH_TOKEN_EXCHANGE_FAILED: "YouTube OAuth token exchange failed.",
    YOUTUBE_OAUTH_REAUTH_REQUIRED: "YouTube OAuth reauthentication is required.",
    YOUTUBE_CHANNEL_VERIFICATION_FAILED: "YouTube channel verification failed.",
    YOUTUBE_CHANNEL_MISMATCH: "The connected YouTube channel does not match the expected channel.",
    YOUTUBE_CONNECTION_PERSISTENCE_FAILED: "YouTube connection persistence failed.",
  };
  return messages[code];
}

function sendYoutubeOAuthError(reply: FastifyReply, code: YoutubeCallbackErrorCode): FastifyReply {
  return reply.status(statusFor(code)).send({ error: { code, message: publicMessage(code) } });
}

function sendCallbackFailure(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof Error && error.message.startsWith("GOOGLE_LEGAL_")) {
    return reply.status(403).send({ error: { code: error.message, message: "Approved notice and durable acceptance are required." } });
  }
  if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
  if (error instanceof YoutubeOAuthError || error instanceof YoutubeChannelVerificationError || error instanceof YoutubeConnectionError) {
    return sendYoutubeOAuthError(reply, error.code);
  }
  return sendYoutubeOAuthError(reply, "YOUTUBE_CONNECTION_PERSISTENCE_FAILED");
}

function protectOAuthReturn(reply: FastifyReply): void {
  reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").header("x-content-type-options", "nosniff");
}


const BROWSER_CONNECT_PATH = "/api/v1/connections/youtube/connect";
const BROWSER_START_PATH = "/api/v1/connections/youtube/start-browser";
const COCKPIT_YOUTUBE_PATH = "/api/v1/cockpit/channels/drafts/:channelProfileId/youtube";

const BROWSER_SCRIPT = [
  '"use strict";',
  '(function () {',
  '  const form = document.getElementById("youtube-connect");',
  '  const credential = document.getElementById("credential");',
  '  const status = document.getElementById("status");',
  '  const submit = document.getElementById("submit");',
  '  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;',
  '  const parameters = new URLSearchParams(location.search);',
  '  for (const name of ["workspaceId", "channelProfileId"]) {',
  '    const values = parameters.getAll(name);',
  '    if (values.length === 1 && uuid.test(values[0])) document.getElementById(name).value = values[0];',
  '  }',
  '  form.addEventListener("submit", async (event) => {',
  '    event.preventDefault();',
  '    if (submit.disabled) return;',
  '    submit.disabled = true;',
  '    status.textContent = "Préparation de Google...";',
  '    const consent = document.getElementById("legal-consent");',
  '    let bearer = credential.value;',
  '    credential.value = "";',
  '    try {',
  '      const response = await fetch("/api/v1/connections/youtube/start-browser", {',
  '        method: "POST",',
  '        headers: { "content-type": "application/json" },',
  '        credentials: "same-origin",',
  '        cache: "no-store",',
  '        redirect: "error",',
  '        body: JSON.stringify({',
  '          workspaceId: document.getElementById("workspaceId").value,',
  '          channelProfileId: document.getElementById("channelProfileId").value, bearer,',
  '          acceptance: consent ? { accepted: consent.checked, privacyVersion: consent.dataset.privacyVersion, termsVersion: consent.dataset.termsVersion } : undefined',
  '        }),',
  '      });',
  '      bearer = "";',
  '      if (!response.ok) throw new Error("START_REJECTED");',
  '      const result = await response.json();',
  '      const destination = new URL(result.authorizationUrl);',
  '      if (destination.origin + destination.pathname !== "https://accounts.google.com/o/oauth2/v2/auth" ||',
  '          !destination.searchParams.has("state")) throw new Error("UNEXPECTED_DESTINATION");',
  '      status.textContent = "Redirection vers Google...";',
  '      window.location.assign(destination.href);',
  '    } catch {',
  '      status.textContent = "Connexion non démarrée. Vérifiez le credential avant une nouvelle tentative.";',
  '      submit.disabled = false;',
  '    } finally { bearer = ""; }',
  '  });',
  '})();',
].join("\n");
const BROWSER_STYLE = "body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#172536}label{display:block;margin:1rem 0}input{box-sizing:border-box;display:block;width:100%;padding:.65rem;border:1px solid #8191a1;border-radius:.3rem}button{padding:.8rem 1.5rem;background:#234d7d;color:#fff;border:0;border-radius:.3rem;cursor:pointer}button:disabled{opacity:.6}#status{min-height:2rem}small{color:#475569}";
const BROWSER_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "connect-src 'self'",
  "script-src 'sha256-" + createHash("sha256").update(BROWSER_SCRIPT).digest("base64") + "'",
  "style-src 'sha256-" + createHash("sha256").update(BROWSER_STYLE).digest("base64") + "'",
].join("; ");
const BROWSER_HTML = [
  '<!doctype html><html lang="fr"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>MediaPilot — Connecter YouTube</title><style>' + BROWSER_STYLE + '</style></head>',
  '<body><main><h1>Connecter YouTube</h1>',
  '<p>Connectez la chaîne depuis ce navigateur. Aucun upload ne sera lancé.</p>',
  '<p>Consultez la <a href="/privacy">confidentialit&eacute;</a> et les <a href="/terms">conditions</a>. YouTube fournit les autorisations sur la page Google suivante. Aucune publication ni analyse ne sera lanc&eacute;e par cette connexion.</p>',
  '<p>Les <a href="/privacy">modalit&eacute;s de retrait et d’effacement</a> indiquent les acc&egrave;s Google, Core et le contact disponibles. <a href="/google-withdrawal">Demander un retrait dans Core</a>.</p>',
  '<form id="youtube-connect" autocomplete="off">',
  '<label><input id="legal-consent" type="checkbox" required data-privacy-version="__PRIVACY_VERSION__" data-terms-version="__TERMS_VERSION__">J&#39;autorise MediaPilot &agrave; utiliser les donn&eacute;es YouTube pour les fonctions d&eacute;crites dans l’information de confidentialit&eacute;. Je peux retirer cette autorisation.</label>',
  '<label>Workspace ID<input id="workspaceId" type="text" maxlength="36" required autocomplete="off"></label>',
  '<label>ChannelProfile ID<input id="channelProfileId" type="text" maxlength="36" required autocomplete="off"></label>',
  '<label>Credential OWNER temporaire<input id="credential" type="password" minlength="32" maxlength="512" required autocomplete="off" spellcheck="false"></label>',
  '<button id="submit" type="submit">Connecter Google</button></form>',
  '<p id="status" role="status" aria-live="polite"></p>',
  '<small>Le credential ne sera pas enregistré ou ajouté à une URL. Autorisez Google dans les 10 minutes.</small>',
  '</main><script>' + BROWSER_SCRIPT + '</script></body></html>',
].join("\n");

type BrowserStartBody = Readonly<{ workspaceId: string; channelProfileId: string; bearer: string; acceptance?: GoogleLegalAcceptance }>;

function parseBrowserStartBody(body: unknown): BrowserStartBody {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw requestInvalid();
  const values = body as Record<string, unknown>;
  if (!["bearer,channelProfileId,workspaceId","acceptance,bearer,channelProfileId,workspaceId"].includes(Object.keys(values).sort().join(",")) ||
      typeof values.workspaceId !== "string" || typeof values.channelProfileId !== "string" ||
      typeof values.bearer !== "string" || !UUID_PATTERN.test(values.workspaceId) ||
      !UUID_PATTERN.test(values.channelProfileId) || values.bearer.length < 32 ||
      values.bearer.length > 512 || values.bearer.trim() !== values.bearer ||
      /\s/u.test(values.bearer)) throw requestInvalid();
  const acceptance=values.acceptance;
  if(acceptance!==undefined && (acceptance===null || typeof acceptance!=="object" || Array.isArray(acceptance) ||
    Object.keys(acceptance).sort().join(",")!=="accepted,privacyVersion,termsVersion" ||
    (acceptance as GoogleLegalAcceptance).accepted!==true || typeof (acceptance as GoogleLegalAcceptance).privacyVersion!=="string" ||
    typeof (acceptance as GoogleLegalAcceptance).termsVersion!=="string")) throw requestInvalid();
  return { workspaceId: values.workspaceId, channelProfileId: values.channelProfileId, bearer: values.bearer,
    ...(acceptance===undefined?{}:{acceptance:acceptance as GoogleLegalAcceptance}) };
}

async function issueYoutubeAuthorizationUrl(
  dependencies: YoutubeOAuthRouteDependencies,
  reply: FastifyReply,
  authorization: string | undefined,
  workspaceId: string,
  channelProfileId: string,
  acceptance?: GoogleLegalAcceptance,
): Promise<string> {
  const actor = await dependencies.access.authenticate(authorization);
  if (!UUID_PATTERN.test(workspaceId) || !UUID_PATTERN.test(channelProfileId)) throw requestInvalid();
  await dependencies.access.requireChannelRole({
    actor,
    workspaceId: workspaceId.toLowerCase(),
    channelProfileId: channelProfileId.toLowerCase(),
    allowedRoles: ["OWNER"],
  });
  if(!dependencies.legal) throw new Error("GOOGLE_LEGAL_NOT_APPROVED");
  const legalScope={actorId:actor.userId,workspaceId:workspaceId.toLowerCase(),channelProfileId:channelProfileId.toLowerCase(),scopes:requestedYoutubeOAuthScopes(dependencies.config)};
  if(acceptance!==undefined) await dependencies.legal.accept(legalScope,acceptance);
  await dependencies.legal.require(legalScope);
  const nonce = randomBytes(CORRELATION_NONCE_BYTES).toString("base64url");
  const state = dependencies.stateCodec.issue({
    actorId: actor.userId,
    workspaceId: workspaceId.toLowerCase(),
    channelProfileId: channelProfileId.toLowerCase(),
  }, hashBrowserNonce(nonce), requestedYoutubeOAuthScopes(dependencies.config));
  reply.header("set-cookie", correlationCookie(nonce, CORRELATION_COOKIE_MAX_AGE_SECONDS));
  const transaction = dependencies.stateCodec.verify(state);
  return buildGoogleYoutubeAuthorizationUrl(dependencies.config, state,
    createYoutubePkceChallenge(transaction.codeVerifier)).toString();
}

export function registerYoutubeOAuthRoutes(
  app: FastifyInstance,
  dependencies: YoutubeOAuthRouteDependencies,
): void {

  app.post("/api/v1/connections/youtube/withdraw",{logLevel:"silent",bodyLimit:1024},async(request,reply)=>{
    reply.header("cache-control","no-store");
    try {
      const actor=await dependencies.access.authenticate(request.headers.authorization);
      const body=request.body as Record<string,unknown>|null;
      if(!body || Object.keys(body).sort().join(",")!=="channelProfileId,platformConnectionId,workspaceId" ||
        [body.workspaceId,body.channelProfileId,body.platformConnectionId].some(value=>typeof value!=="string"||!UUID_PATTERN.test(value)))throw requestInvalid();
      const workspaceId=body.workspaceId as string,channelProfileId=body.channelProfileId as string;
      await dependencies.access.requireChannelRole({actor,workspaceId,channelProfileId,allowedRoles:["OWNER"]});
      if(!dependencies.legal)throw new Error("GOOGLE_LEGAL_WITHDRAWAL_UNAVAILABLE");
      await dependencies.legal.withdraw({actorId:actor.userId,workspaceId,channelProfileId,platformConnectionId:body.platformConnectionId as string});
      return reply.status(202).send({status:"WITHDRAWAL_RECORDED",remoteDeletionVerified:false});
    }catch(error){
      if(error instanceof ApiAccessError)return sendApiAccessError(reply,error);
      return reply.status(503).send({error:{code:"GOOGLE_LEGAL_WITHDRAWAL_UNAVAILABLE",message:"Contact contact@example.invalid for withdrawal."}});
    }
  });

  if(dependencies.renewal) app.post("/api/v1/connections/youtube/refresh",{logLevel:"silent",bodyLimit:1024},async(request,reply)=>{
    reply.header("cache-control","no-store").header("referrer-policy","no-referrer");
    try {
      if(parseUrl(request.raw.url??"").search!=="")throw requestInvalid();
      const body=request.body;
      if(body===null||typeof body!=="object"||Array.isArray(body))throw requestInvalid();
      const values=body as Record<string,unknown>;
      if(Object.keys(values).sort().join(",")!=="channelProfileId,platformConnectionId,workspaceId"
        || [values.workspaceId,values.channelProfileId,values.platformConnectionId].some(v=>typeof v!=="string"||!UUID_PATTERN.test(v)))
        throw requestInvalid();
      const actor=await dependencies.access.authenticate(request.headers.authorization);
      const workspaceId=(values.workspaceId as string).toLowerCase(),channelProfileId=(values.channelProfileId as string).toLowerCase();
      await dependencies.access.requireChannelRole({actor,workspaceId,channelProfileId,allowedRoles:["OWNER"]});
      if(!dependencies.legal) throw new Error("GOOGLE_LEGAL_NOT_APPROVED");
      await dependencies.legal.require({actorId:actor.userId,workspaceId,channelProfileId,scopes:requestedYoutubeOAuthScopes(dependencies.config)});
      const result=await dependencies.renewal!.execute({workspaceId,channelProfileId,
        platformConnectionId:(values.platformConnectionId as string).toLowerCase(),actorId:actor.userId});
      if(result.oauthState==="NEEDS_REAUTH")return reply.status(401).send({
        error:{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",message:"YouTube OAuth reauthentication is required."},
        connectionStatus:result.status,oauthState:"NEEDS_REAUTH"});
      if(result.oauthState==="RETRY_LATER"||result.oauthState==="REFRESH_UNCERTAIN")return reply.status(503).send({
        error:{code:"YOUTUBE_OAUTH_PROVIDER_ERROR",message:"YouTube credential renewal is deferred; business operations remain blocked."},
        connectionStatus:result.status,oauthState:result.oauthState,refreshed:false});
      return reply.send({status:result.status,oauthState:result.oauthState,refreshed:result.refreshed});
    } catch(error) {
      if(error instanceof Error && error.message.startsWith("GOOGLE_LEGAL_"))return reply.status(403).send({error:{code:error.message,message:"Approved notice and durable acceptance are required."}});
      if(error instanceof ApiAccessError)return sendApiAccessError(reply,error);
      if(error instanceof YoutubeOAuthError||error instanceof YoutubeConnectionError)return sendYoutubeOAuthError(reply,error.code);
      return sendYoutubeOAuthError(reply,"YOUTUBE_CONNECTION_PERSISTENCE_FAILED");
    }
  });

  app.get(BROWSER_CONNECT_PATH, { logLevel: "silent" }, async (_request, reply) => {
    return reply
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", BROWSER_CSP)
      .type("text/html; charset=utf-8")
      .send(BROWSER_HTML.replace("__PRIVACY_VERSION__",dependencies.legal?.notice?.privacyVersion.replace(/[^a-zA-Z0-9._-]/g,"")??"").replace("__TERMS_VERSION__",dependencies.legal?.notice?.termsVersion.replace(/[^a-zA-Z0-9._-]/g,"")??""));
  });

  app.post(BROWSER_START_PATH, { logLevel: "silent", bodyLimit: 1024 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    reply.header("referrer-policy", "no-referrer");
    try {
      const expectedOrigin = new URL(dependencies.config.redirectUri).origin;
      if (request.headers.origin !== expectedOrigin ||
          (request.headers["sec-fetch-site"] !== undefined && request.headers["sec-fetch-site"] !== "same-origin")) {
        throw requestInvalid();
      }
      const body = parseBrowserStartBody(request.body);
      const authorizationUrl = await issueYoutubeAuthorizationUrl(
        dependencies, reply, "Bearer " + body.bearer, body.workspaceId, body.channelProfileId, body.acceptance,
      );
      return reply.status(200).send({ authorizationUrl });
    } catch (error: unknown) {
      if(error instanceof Error && error.message.startsWith("GOOGLE_LEGAL_"))return reply.status(403).send({error:{code:error.message,message:"Approved notice and durable acceptance are required."}});
      if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
      if (error instanceof YoutubeOAuthError) return sendYoutubeOAuthError(reply, error.code);
      return sendYoutubeOAuthError(reply, "YOUTUBE_OAUTH_REQUEST_INVALID");
    }
  });

  const cockpit = dependencies.cockpit;
  const cockpitReturn = cockpit ? new YoutubeCockpitReturn(dependencies.config.clientSecret) : undefined;

  async function complete(state: YoutubeOAuthStateContext, code: string, scopes: readonly string[]): Promise<void> {
    if (!dependencies.legal) throw new Error("GOOGLE_LEGAL_NOT_APPROVED");
    await dependencies.legal.require({
      actorId: state.actorId, workspaceId: state.workspaceId, channelProfileId: state.channelProfileId, scopes,
    });
    await dependencies.completion.complete(state, code);
  }

  if (cockpit && cockpitReturn) {
    app.post(youtubeCockpitResumePath, { logLevel: "silent", bodyLimit: 256 }, async (request, reply) => {
      protectOAuthReturn(reply);
      try {
        const body = request.body;
        if (request.headers.origin !== new URL(dependencies.config.redirectUri).origin ||
          request.headers["sec-fetch-site"] !== "same-origin" || parseUrl(request.raw.url ?? "").search !== "" ||
          body === null || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
          throw requestInvalid();
        }
        const authority = await cockpit.authenticate(request, true);
        cockpitReturn.clear(reply);
        clearCorrelationCookie(reply);
        const returned = cockpitReturn.read(request.headers.cookie);
        const state = dependencies.stateCodec.verify(returned.state);
        if (!state.cockpit || !sameYoutubeScopes(state.scopes, YOUTUBE_DATA_SCOPES) ||
          !correlationMatches(state.browserNonceHash, request.headers.cookie) ||
          authority.actorId !== state.actorId || authority.workspaceId !== state.workspaceId) throw invalidState();
        const draft = await cockpit.repository.get({ ...authority, channelProfileId: state.channelProfileId });
        if (!draft || draft.version !== state.cockpit.profileVersion || draft.proposedHandle !== state.cockpit.proposedHandle
          || draft.expectedYoutubeChannelId !== state.cockpit.expectedYoutubeChannelId) throw invalidState();

        await complete(state, returned.code, YOUTUBE_DATA_SCOPES);
        return reply.send({ returnTo: "/cockpit?" + new URLSearchParams({ vue: "channels", brouillon: state.channelProfileId }) });
      } catch (error) {
        return sendCallbackFailure(reply, error);
      }
    });
  }

  if (cockpit) {
    app.get(COCKPIT_YOUTUBE_PATH + "/notice", { logLevel: "silent" }, async (request, reply) => {
      reply.header("cache-control", "no-store");
      try {
        await cockpit.authenticate(request, false);
        const notice = dependencies.legal?.notice;
        return notice
          ? reply.send({ privacyVersion: notice.privacyVersion, termsVersion: notice.termsVersion })
          : reply.status(403).send({ error: { code: "GOOGLE_LEGAL_NOT_APPROVED", message: "Notice Google indisponible." } });
      } catch (error) {
        if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
        return sendYoutubeOAuthError(reply, "YOUTUBE_OAUTH_REQUEST_INVALID");
      }
    });
    app.post<{ Params: { channelProfileId: string } }>(
      COCKPIT_YOUTUBE_PATH + "/start", { logLevel: "silent", bodyLimit: 1024 }, async (request, reply) => {
        reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
        try {
          const authority = await cockpit.authenticate(request, true);
          if (request.headers.origin !== new URL(dependencies.config.redirectUri).origin) {
            return reply.status(409).send({ error: {
              code: "YOUTUBE_OAUTH_REQUEST_INVALID", message: "Ouvrez la connexion YouTube sur son origine de retour.",
            } });
          }
          const channelProfileId = request.params.channelProfileId.toLowerCase();
          if (!UUID_PATTERN.test(channelProfileId)) throw requestInvalid();
          const body = request.body as Record<string, unknown> | null;
          if (!body || Array.isArray(body) || Object.keys(body).sort().join(",") !== "accepted,privacyVersion,termsVersion"
            || body.accepted !== true || typeof body.privacyVersion !== "string" || typeof body.termsVersion !== "string") {
            throw requestInvalid();
          }
          const draft = await cockpit.repository.get({ ...authority, channelProfileId });
          if (!draft || draft.proposedHandle === null || !["DRAFT", "ONBOARDING", "ACTIVE", "PAUSED"].includes(draft.status)) {
            return reply.status(409).send({ error: { code: "YOUTUBE_CHANNEL_MISMATCH", message: "Enregistrez le handle de la chaîne créée avant de connecter YouTube." } });
          }
          const legal = dependencies.legal;
          if (!legal) throw new Error("GOOGLE_LEGAL_NOT_APPROVED");
          const scopes = YOUTUBE_DATA_SCOPES;
          const scope = { ...authority, channelProfileId, scopes };
          await legal.accept(scope, { accepted: true, privacyVersion: body.privacyVersion, termsVersion: body.termsVersion });
          await legal.require(scope);
          const nonce = randomBytes(CORRELATION_NONCE_BYTES).toString("base64url");
          const state = dependencies.stateCodec.issue({
            ...authority, channelProfileId,
            cockpit: { profileVersion: draft.version, proposedHandle: draft.proposedHandle, expectedYoutubeChannelId: draft.expectedYoutubeChannelId },
          }, hashBrowserNonce(nonce), scopes);
          reply.header("set-cookie", correlationCookie(nonce, CORRELATION_COOKIE_MAX_AGE_SECONDS));
          const transaction = dependencies.stateCodec.verify(state);
          const authorizationUrl = buildGoogleYoutubeAuthorizationUrl(
            dependencies.config, state, createYoutubePkceChallenge(transaction.codeVerifier), scopes,
          ).toString();
          return reply.send({ authorizationUrl });
        } catch (error) {
          if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
          if (error instanceof Error && error.message.startsWith("GOOGLE_LEGAL_")) {
            return reply.status(403).send({ error: { code: error.message, message: "Confirmez la notice Google en vigueur." } });
          }
          if (error instanceof YoutubeOAuthError) return sendYoutubeOAuthError(reply, error.code);
          return sendYoutubeOAuthError(reply, "YOUTUBE_OAUTH_REQUEST_INVALID");
        }
      },
    );
  }

  app.get("/api/v1/connections/youtube/start", { exposeHeadRoute: false }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const parameters = exactSingleParameters(parseUrl(request.raw.url ?? ""), ["workspaceId", "channelProfileId"]);
      const authorizationUrl = await issueYoutubeAuthorizationUrl(
        dependencies, reply, request.headers.authorization, parameters.workspaceId!, parameters.channelProfileId!,
      );
      return reply.redirect(authorizationUrl);
    } catch (error: unknown) {
      if(error instanceof Error && error.message.startsWith("GOOGLE_LEGAL_"))return reply.status(403).send({error:{code:error.message,message:"Approved notice and durable acceptance are required."}});
      if (error instanceof ApiAccessError) return sendApiAccessError(reply, error);
      if (error instanceof YoutubeOAuthError) return sendYoutubeOAuthError(reply, error.code);
      return sendYoutubeOAuthError(reply, "YOUTUBE_OAUTH_REQUEST_INVALID");
    }
  });

  app.get(youtubeCallbackPath, { logLevel: "silent", exposeHeadRoute: false }, async (request, reply) => {
    protectOAuthReturn(reply);
    let clearNonce = false;
    try {
      const url = parseUrl(request.raw.url ?? "");
      const states = url.searchParams.getAll("state");
      if (states.length !== 1 || states[0] === undefined || !isCanonicalBoundedValue(states[0])) {
        throw invalidState();
      }
      const state = dependencies.stateCodec.verify(states[0]);
      clearNonce = true;
      if (!correlationMatches(state.browserNonceHash, request.headers.cookie)) throw invalidState();
      const expectedScopes = state.cockpit === undefined ? requestedYoutubeOAuthScopes(dependencies.config) : YOUTUBE_DATA_SCOPES;
      if (!sameYoutubeScopes(state.scopes, expectedScopes)) throw invalidState();

      const issuerParameters = url.searchParams.has("iss") ? ["iss"] : [];
      if (issuerParameters.length > 0 && url.searchParams.get("iss") !== "https://accounts.google.com") {
        throw requestInvalid();
      }

      const errors = url.searchParams.getAll("error");
      if (errors.length > 0) {
        const parameters = exactSingleParameters(url, ["state", "error", ...issuerParameters]);
        const providerError = parameters.error!;
        if (!isCanonicalBoundedValue(providerError)) throw requestInvalid();
        throw new YoutubeOAuthError(
          providerError === "access_denied" ? "YOUTUBE_OAUTH_CONSENT_DENIED" : "YOUTUBE_OAUTH_PROVIDER_ERROR",
          "YouTube OAuth provider returned an error.",
        );
      }

      const scopeParameters = url.searchParams.has("scope") ? ["scope"] : [];
      const parameters = exactSingleParameters(url, ["state", "code", ...issuerParameters, ...scopeParameters]);
      const code = parameters.code!;
      if (!isCanonicalBoundedValue(code)) throw requestInvalid();
      if (parameters.scope !== undefined) {
        const scopes = parameters.scope.split(" ");
        if (!isCanonicalBoundedValue(parameters.scope) ||
          scopes.length !== expectedScopes.length ||
          !expectedScopes.every((expected) => scopes.includes(expected))) {
          throw requestInvalid();
        }
      }
      if (state.cockpit !== undefined) {
        if (!cockpitReturn ||
          (request.headers["sec-fetch-dest"] !== undefined && request.headers["sec-fetch-dest"] !== "document")) {
          throw requestInvalid();
        }
        // The returning top-level request omits the Strict cockpit session cookie.
        return cockpitReturn.stage(reply, states[0], code);
      }
      await complete(state, code, expectedScopes);
      clearCorrelationCookie(reply);
      return reply.status(200).send({ status: "YOUTUBE_OAUTH_CHANNEL_VERIFIED" });
    } catch (error) {
      if (clearNonce) clearCorrelationCookie(reply);
      return sendCallbackFailure(reply, error);
    }
  });
}
