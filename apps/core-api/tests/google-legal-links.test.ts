import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { legalTextHash, parseApprovedGoogleLegalNotice, type GoogleLegalGate } from "@mediapilot/application";
import { registerGoogleLegalPages } from "../src/modules/youtube/google-legal.routes.js";

async function page(text: string): Promise<string> {
  const notice = parseApprovedGoogleLegalNotice({
    privacyVersion: "privacy-links-test", privacyText: text, privacyHash: legalTextHash(text),
    termsVersion: "terms-links-test", termsText: text, termsHash: legalTextHash(text),
    ownerApprovalReference: "SYNTHETIC-RENDERING-TEST-ONLY",
  });
  const gate: GoogleLegalGate = { notice, async accept() {}, async require() {}, async withdraw() {} };
  const app = Fastify();
  registerGoogleLegalPages(app, gate);
  try {
    const response = await app.inject({ method: "GET", url: "/privacy" });
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers["content-security-policy"]), /default-src 'none'/);
    return response.body;
  } finally { await app.close(); }
}

test("approved notice exposes its explicit HTTPS document link to a reader", async () => {
  const html = await page("Consultez [Documentation officielle](https://www.cnil.fr/fr/les-bases-legales).\nAutre paragraphe.");
  assert.match(html, /<a href="https:\/\/www\.cnil\.fr\/fr\/les-bases-legales" rel="noreferrer">Documentation officielle<\/a>/);
  assert.match(html, /Autre paragraphe\./);
});

test("a bare official HTTPS URL remains visible and becomes navigable", async () => {
  const html = await page("Accès Google : https://myaccount.google.com/permissions\nFin.");
  assert.match(html, /<a href="https:\/\/myaccount\.google\.com\/permissions" rel="noreferrer">https:\/\/myaccount\.google\.com\/permissions<\/a>/);
  assert.match(html, /\nFin\./);
});

test("notice links never turn markup or executable destinations into active content", async () => {
  const html = await page('[Piège](javascript:alert(1)) <img src=x onerror=alert(1)> [Texte <b>](https://example.com/?a=1&b=2)');
  assert.doesNotMatch(html, /href="javascript:|<img|<b>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /<a href="https:\/\/example\.com\/\?a=1&amp;b=2" rel="noreferrer">Texte &lt;b&gt;<\/a>/);
});
