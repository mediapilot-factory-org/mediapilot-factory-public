import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

import type { FastifyReply } from "fastify";

import { YoutubeOAuthError } from "./youtube-oauth.js";

export const youtubeCallbackPath = "/api/v1/connections/youtube/callback";
export const youtubeCockpitResumePath = youtubeCallbackPath + "/resume";

const lifetimeSeconds = 120;
const stateCookie = "__Secure-mediapilot_youtube_resume_state";
const codeCookies = ["__Secure-mediapilot_youtube_resume_code_a", "__Secure-mediapilot_youtube_resume_code_b"] as const;
const returnFormat = "youtube-cockpit-return.v1";
const codePattern = /^[\x21-\x7e]{1,4096}$/u;
const cookieValuePattern = /^[A-Za-z0-9._-]{1,3800}$/u;

function invalid(): YoutubeOAuthError {
  return new YoutubeOAuthError("YOUTUBE_OAUTH_STATE_INVALID", "YouTube OAuth state is invalid.");
}

function cookie(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=${youtubeCockpitResumePath}; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`;
}

function readCookie(header: string | undefined, name: string): string {
  const values = header?.split(";").map((part) => part.trim())
    .filter((part) => part.startsWith(name + "=")).map((part) => part.slice(name.length + 1));
  if (values?.length !== 1 || !cookieValuePattern.test(values[0]!)) throw invalid();
  return values[0]!;
}

function decode(value: string): Buffer {
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length === 0 || bytes.toString("base64url") !== value) throw invalid();
  return bytes;
}

function aad(state: string, issuedAt: string): Buffer {
  return Buffer.from(returnFormat + "\0" + issuedAt + "\0" + state, "ascii");
}

const browserScript = [
  'async function finishYouTubeConnection() {',
  '  const status = document.getElementById("status");',
  '  try {',
  '    history.replaceState(null, "", ' + JSON.stringify(youtubeCallbackPath) + ');',
  '    const session = await fetch("/cockpit/auth/session", { credentials: "same-origin", cache: "no-store", redirect: "error" });',
  '    if (!session.ok) throw new Error();',
  '    const { csrfToken } = await session.json();',
  '    if (typeof csrfToken !== "string") throw new Error();',
  '    const response = await fetch(' + JSON.stringify(youtubeCockpitResumePath) + ', {',
  '      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",',
  '      headers: { "content-type": "application/json", "x-csrf-token": csrfToken }, body: "{}",',
  '    });',
  '    if (!response.ok) throw new Error();',
  '    const { returnTo } = await response.json();',
  '    const page = new URL(returnTo, location.origin);',
  '    if (page.origin !== location.origin || page.pathname !== "/cockpit") throw new Error();',
  '    location.replace(page.href);',
  '  } catch {',
  '    status.textContent = "Connexion YouTube non finalisée. Revenez au cockpit pour réessayer.";',
  '  }',
  '}',
  'finishYouTubeConnection();',
].join("\n");

const pageCsp = [
  "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "connect-src 'self'",
  "script-src 'sha256-" + createHash("sha256").update(browserScript).digest("base64") + "'",
].join("; ");

const page = '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Connexion YouTube</title></head>' +
  '<body><main><h1>Connexion YouTube</h1><p id="status" role="status">Vérification de la connexion…</p>' +
  '<a href="/cockpit?vue=channels">Retour au cockpit</a></main><script>' + browserScript + '</script></body></html>';

export class YoutubeCockpitReturn {
  private readonly key: Buffer;

  public constructor(secret: string, private readonly now: () => number = Date.now) {
    this.key = Buffer.from(hkdfSync("sha256", secret, "mediapilot", returnFormat, 32));
  }

  public stage(reply: FastifyReply, state: string, code: string): FastifyReply {
    if (!cookieValuePattern.test(state) || !codePattern.test(code)) throw invalid();
    const issuedAt = String(this.now());
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(aad(state, issuedAt));
    const ciphertext = Buffer.concat([cipher.update(code, "ascii"), cipher.final()]);
    const sealed = [issuedAt, iv.toString("base64url"), ciphertext.toString("base64url"),
      cipher.getAuthTag().toString("base64url")].join(".");
    // Keep each cookie below the browser limit, including a 4096-byte provider code.
    const middle = Math.ceil(sealed.length / 2);
    return reply
      .header("set-cookie", [
        cookie(stateCookie, state, lifetimeSeconds),
        cookie(codeCookies[0], sealed.slice(0, middle), lifetimeSeconds),
        cookie(codeCookies[1], sealed.slice(middle), lifetimeSeconds),
      ])
      .header("content-security-policy", pageCsp)
      .type("text/html; charset=utf-8")
      .send(page);
  }

  public read(header: string | undefined): { state: string; code: string } {
    try {
      const state = readCookie(header, stateCookie);
      const sealed = readCookie(header, codeCookies[0]) + readCookie(header, codeCookies[1]);
      const pieces = sealed.split(".");
      if (pieces.length !== 4 || !/^\d{13}$/u.test(pieces[0]!)) throw invalid();
      const [issuedAt, rawIv, rawCiphertext, rawTag] = pieces as [string, string, string, string];
      const iv = decode(rawIv);
      const tag = decode(rawTag);
      const ciphertext = decode(rawCiphertext);
      if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > 4096) throw invalid();
      const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
      decipher.setAAD(aad(state, issuedAt));
      decipher.setAuthTag(tag);
      const code = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("latin1");
      if (!codePattern.test(code)) throw invalid();
      const age = this.now() - Number(issuedAt);
      if (!Number.isSafeInteger(age) || age < 0) throw invalid();
      if (age >= lifetimeSeconds * 1000) {
        throw new YoutubeOAuthError("YOUTUBE_OAUTH_STATE_EXPIRED", "YouTube OAuth state has expired.");
      }
      return { state, code };
    } catch (error) {
      if (error instanceof YoutubeOAuthError) throw error;
      throw invalid();
    }
  }

  public clear(reply: FastifyReply): void {
    reply.header("set-cookie", [stateCookie, ...codeCookies].map((name) => cookie(name, "", 0)));
  }
}
