import assert from "node:assert/strict";
import test from "node:test";
import { GoogleReadinessCheck } from "../src/operations/google-readiness-check.js";

function fixture() {
  const events: string[] = [];
  let cached = false;
  let blocked = false;
  const store = {
    async begin(_fingerprint: string) {
      if (blocked) return { kind: "BLOCKED" as const, reason: "GOOGLE_READINESS_BACKOFF" };
      if (cached) return { kind: "CACHED" as const };
      return { kind: "PROBE" as const, probeId: "probe" };
    },
    async reserve(_probe: string, operation: "TOKEN" | "VOICES") {
      events.push("reserve:" + operation); return "attempt";
    },
    async finishAttempt(_id: string, outcome: "HTTP_RESPONSE" | "UNKNOWN", _status: number | null) { events.push(outcome); },
    async complete(_probe: string, success: boolean) { events.push("complete:" + success); cached = success; blocked = !success; },
  };
  return { events, store, setBlocked() { blocked = true; } };
}
const fingerprint = async () => "a".repeat(64);
const token = "https://oauth2.googleapis.com/token";
const voices = "https://texttospeech.googleapis.com/v1beta1/voices?languageCode=fr-FR";

test("credential rotation while reading cached authority fails closed without HTTP", async () => {
  const f = fixture(); let identity = "a".repeat(64); let calls = 0;
  f.store.begin = async () => { identity = "b".repeat(64); return { kind: "CACHED" }; };
  const check = new GoogleReadinessCheck(f.store, async () => identity, async () => { calls++; });
  await assert.rejects(check.check(), /GOOGLE_READINESS_NOT_READY/);
  assert.equal(calls, 0);
});

test("late reservation acknowledgment cannot send after probe deadline or refund its reservation", async () => {
  const f = fixture(); let calls = 0;
  f.store.reserve = async () => {
    f.events.push("reserve:TOKEN");
    await new Promise(resolve => setTimeout(resolve, 40)); return "spent";
  };
  const check = new GoogleReadinessCheck(f.store, fingerprint, async t => { await t(token, { method: "POST" }); },
    async () => { calls++; return new Response("{}"); }, 5_000, 20);
  await assert.rejects(check.check()); assert.equal(calls, 0);
  assert.deepEqual(f.events, ["reserve:TOKEN", "UNKNOWN", "complete:false"]);
});

test("startup and burst ready share one flight; reserve committed before each HTTP dispatch", async () => {
  const f = fixture(); let probes = 0;
  const check = new GoogleReadinessCheck(f.store, fingerprint, async (transport) => {
    probes++;
    await transport(token, { method: "POST" });
    await transport(voices, { method: "GET" });
  }, async (input, init) => {
    const operation = String(input) === token ? "TOKEN" : "VOICES";
    assert.equal(f.events.at(-1), "reserve:" + operation);
    assert.equal(init?.redirect, "error");
    f.events.push("send:" + operation);
    return new Response("{}");
  });
  await Promise.all(Array.from({ length: 30 }, () => check.check()));
  assert.equal(probes, 1);
  await check.check();
  assert.equal(probes, 1);
  assert.deepEqual(f.events, ["reserve:TOKEN", "send:TOKEN", "HTTP_RESPONSE", "reserve:VOICES", "send:VOICES", "HTTP_RESPONSE", "complete:true"]);
});

test("unknown HTTP result remains spent and failure blocks later probes", async () => {
  const f = fixture(); let calls = 0;
  const check = new GoogleReadinessCheck(f.store, fingerprint, async t => { await t(token, { method: "POST" }); },
    async () => { calls++; throw Error("secret provider error"); });
  await assert.rejects(check.check(), /GOOGLE_READINESS_NOT_READY/);
  await assert.rejects(check.check(), /GOOGLE_READINESS_BACKOFF/);
  assert.equal(calls, 1);
  assert.deepEqual(f.events, ["reserve:TOKEN", "UNKNOWN", "complete:false"]);
});

test("persistence failure never dispatches and errors expose no secret", async () => {
  const f = fixture(); let calls = 0;
  f.store.reserve = async () => { throw Error("postgres://secret"); };
  const check = new GoogleReadinessCheck(f.store, fingerprint, async t => { await t(token, { method: "POST" }); },
    async () => { calls++; return new Response("{}"); });
  await assert.rejects(check.check(), error => error instanceof Error && error.message === "GOOGLE_READINESS_NOT_READY");
  assert.equal(calls, 0);
});

test("only approved readiness methods and endpoints can dispatch; never synthesis", async () => {
  for (const [url, method] of [[token, "GET"], [voices, "POST"], ["https://texttospeech.googleapis.com/v1beta1/text:synthesize", "POST"]]) {
    const f = fixture(); let calls = 0;
    const check = new GoogleReadinessCheck(f.store, fingerprint, async t => { await t(url!, { method: method! }); },
      async () => { calls++; return new Response("{}"); });
    await assert.rejects(check.check()); assert.equal(calls, 0);
    assert.equal(f.events.some(x => x.startsWith("reserve:")), false);
  }
});

test("abort after slow reservation prevents physical HTTP, without refund", async () => {
  const f = fixture(); const abort = new AbortController(); let calls = 0;
  f.store.reserve = async () => { f.events.push("reserve:TOKEN"); abort.abort(); return "attempt"; };
  const check = new GoogleReadinessCheck(f.store, fingerprint, async t => { await t(token, { method: "POST", signal: abort.signal }); },
    async () => { calls++; return new Response("{}"); });
  await assert.rejects(check.check()); assert.equal(calls, 0);
  assert.ok(f.events.includes("UNKNOWN"));
});

test("stalled response body is bounded, fails closed and remains counted", async () => {
  const f = fixture();
  const check = new GoogleReadinessCheck(f.store, fingerprint, async t => { await t(token, { method: "POST" }); },
    async () => new Response(new ReadableStream({ start() {} })), 20);
  await assert.rejects(check.check(), /GOOGLE_READINESS_NOT_READY/);
  assert.deepEqual(f.events, ["reserve:TOKEN", "UNKNOWN", "complete:false"]);
});

test("lost successful-completion persistence does not report ready", async () => {
  const f = fixture();
  f.store.complete = async () => { throw Error("secret storage error"); };
  const check = new GoogleReadinessCheck(f.store, fingerprint, async t => { await t(voices, { method: "GET" }); },
    async () => new Response("{}"));
  await assert.rejects(check.check(), /GOOGLE_READINESS_NOT_READY/);
});

// Real readiness HTTP/gate behavior, with only synthetic transport.
test("budget refusal blocks new activation, but does not claim to stop already-active workers", async () => {
  const { RuntimeReadiness } = await import("../src/operations/runtime-readiness-server.js");
  const { RuntimeActivationGate, RuntimeActivationState } = await import("../src/operations/runtime-activation-gate.js");
  const f = fixture(); let activations = 0;
  const check = new GoogleReadinessCheck(f.store, fingerprint, async () => {});
  const readiness = new RuntimeReadiness([{ name: "google-tts", check: () => check.check() }]);
  const state = new RuntimeActivationState();
  const gate = new RuntimeActivationGate(readiness, {
    async activate() { activations++; }, async deactivateAfterFailedActivation() {},
  }, state);
  await gate.attempt(); assert.equal(activations, 1); assert.equal(state.isActive(), true);
  f.setBlocked(); assert.equal((await readiness.inspect()).ready, false);
  assert.equal(state.isActive(), true); assert.equal(activations, 1);
  const freshState = new RuntimeActivationState();
  const fresh = new RuntimeActivationGate(readiness, {
    async activate() { activations++; }, async deactivateAfterFailedActivation() {},
  }, freshState);
  await fresh.attempt(); assert.equal(freshState.isActive(), false); assert.equal(activations, 1);
});

test("/health stays local while burst /ready returns503 on shared budget refusal", async () => {
  const { createServer } = await import("node:net");
  const { RuntimeReadiness, RuntimeReadinessServer } = await import("../src/operations/runtime-readiness-server.js");
  const { RuntimeMetrics } = await import("../src/operations/runtime-metrics.js");
  const portFinder = createServer();
  await new Promise<void>(resolve => portFinder.listen(0, "127.0.0.1", resolve));
  const port = (portFinder.address() as { port: number }).port;
  await new Promise<void>(resolve => portFinder.close(() => resolve()));
  const f = fixture(); f.setBlocked(); let calls = 0;
  const check = new GoogleReadinessCheck(f.store, fingerprint, async () => { calls++; });
  const server = new RuntimeReadinessServer(new RuntimeReadiness([{ name: "google-tts", check: () => check.check() }]), new RuntimeMetrics(), port);
  await server.listen();
  try {
    const responses = await Promise.all(Array.from({ length: 20 }, () => fetch("http://127.0.0.1:" + port + "/ready")));
    assert.ok(responses.every(r => r.status === 503));
    assert.equal((await fetch("http://127.0.0.1:" + port + "/health")).status, 200);
    assert.equal(calls, 0);
  } finally { await server.close(); }
});

test("actual provider uses counted synthetic HTTP; credential rotation cannot reuse cache or publish success", async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createGoogleReadinessProviders } = await import("../src/operations/google-readiness-provider.js");
  const { officialGoogleVoiceNameByProfileKey } = await import("@mediapilot/voice-google");
  const directory = mkdtempSync(join(tmpdir(), "mpf-readiness-test-"));
  const path = join(directory, "synthetic.json");
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const credentials = { type: "service_account", project_id: "test-project", private_key_id: "test-key",
    private_key: key, client_email: "readiness@test-project.iam.gserviceaccount.com", token_uri: token };
  const original = JSON.stringify(credentials);
  const rotated = JSON.stringify({ ...credentials, client_email: "rotated@test-project.iam.gserviceaccount.com" });
  try {
    for (const duringProbe of [false, true]) {
      writeFileSync(path, original);
      const f = fixture(); let calls = 0;
      if (duringProbe) f.store.begin = async () => { writeFileSync(path, rotated); return { kind: "PROBE", probeId: "probe" }; };
      const providers = createGoogleReadinessProviders(f.store, { credentialsFilePath: path }, async (input, init) => {
        calls++;
        if (String(input) === token) {
          const jwt = new URLSearchParams(String(init?.body)).get("assertion")!;
          const claims = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());
          assert.equal(claims.iss, credentials.client_email);
          return new Response(JSON.stringify({ access_token: "synthetic-token-for-test", token_type: "Bearer", expires_in: 3600 }));
        }
        assert.equal(String(input), voices);
        return new Response(JSON.stringify({ voices: Object.values(officialGoogleVoiceNameByProfileKey).map(name => ({ name })) }));
      });
      if (duringProbe) {
        await assert.rejects(providers.readiness.check(), /GOOGLE_READINESS_NOT_READY/);
        assert.equal(f.events.at(-1), "complete:false");
      } else {
        await providers.readiness.check(); writeFileSync(path, rotated);
        await assert.rejects(providers.readiness.check(), /GOOGLE_READINESS_NOT_READY/);
      }
      assert.equal(calls, 2); // No real Google fetch, no second authorization.
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
