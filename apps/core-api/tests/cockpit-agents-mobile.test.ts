import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { agentMandates } from "../src/modules/cockpit/agent-mandates.js";
import { cockpitPage } from "../src/modules/cockpit/cockpit.page.js";

type CdpReply = { id?: number; result?: Record<string, unknown>; error?: { message?: string } };

async function eventually<T>(probe: () => Promise<T | undefined>, label: string): Promise<T> {
  const end = Date.now() + 10_000;
  do {
    const value = await probe();
    if (value !== undefined) return value;
    await delay(100);
  } while (Date.now() < end);
  throw new Error("Timed out: " + label);
}

test("actual Chrome at 390 CSS pixels: all five cockpit views and Agents evidence are reachable without page overflow", { timeout: 60_000 }, async t => {
  const chrome = process.env.MEDIAPILOT_TEST_CHROME ?? "google-chrome";
  const version = spawnSync(chrome, ["--version"], { timeout: 20_000, encoding: "utf8" });
  if (version.status !== 0) {
    // The existing GitHub-hosted CI image supplies Chrome for Remotion.
    // CI must never silently omit this acceptance criterion.
    assert.notEqual(process.env.GITHUB_ACTIONS, "true", `Chrome is required for the mobile CI qualification (status=${version.status}, error=${version.error?.name ?? "none"})`);
    t.skip("Local Chrome not available; run on the existing CI runner");
    return;
  }
  const fixtureChannel = "10000000-0000-4000-8000-000000000003";
  const calls: string[] = [];
  const page = cockpitPage(true);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    if (url.pathname === "/admin/cockpit") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": page.csp });
      res.end(page.html);
      return;
    }
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/cockpit/auth/session") {
      res.end(JSON.stringify({ authenticated: true, workspaceId: "fixture-workspace", csrfToken: "fixture" }));
      return;
    }
    if (url.pathname === "/api/v1/cockpit/agents") {
      calls.push(url.search);
      res.end(JSON.stringify({
        mandates: agentMandates, mandateVersion: "mp-agent-mandates-v1",
        readAt: "2026-12-14T06:00:00Z", evidenceType: "ENGINE_ONLY", specialistExecution: "UNATTESTED",
        channels: [{ id: fixtureChannel, name: "Chaîne de qualification" }], channelsTruncated: false,
        nextOffset: url.searchParams.get("offset") === "25" ? null : 25,
        items: [{ productionId: "fixture-production", channelId: fixtureChannel, channelName: "Chaîne de qualification",
          title: "Extrait pédagogique", stepKey: "render.video", proposedRole: "HEPHAISTOS",
          engineState: "SUCCEEDED", stepStatus: "SUCCEEDED", specialistExecution: "UNATTESTED",
          attemptId: "10000000-0000-4000-8000-000000000004", attemptNumber: 1, attemptStatus: "COMPLETED" }],
      }));
      return;
    }
    res.writeHead(404).end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const origin = "http://127.0.0.1:" + addr.port;
  const dir = await mkdtemp(join(tmpdir(), "mp-cockpit-mobile-"));
  const child = spawn(chrome, ["--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking",
    "--no-first-run", "--no-default-browser-check", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + dir, "about:blank"], { stdio: "ignore" });
  let spawnError: Error | undefined;
  child.once("error", err => { spawnError = err; });
  let socket: WebSocket | undefined;
  t.after(async () => {
    socket?.close();
    if (child.exitCode === null && child.signalCode === null && !spawnError) {
      const exited = once(child, "exit").catch(() => undefined);
      child.kill("SIGTERM");
      await Promise.race([exited, delay(2_000)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await Promise.race([exited, delay(2_000)]);
      }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  const port = await eventually(async () => {
    if (spawnError) throw spawnError;
    assert.equal(child.exitCode, null, "Chrome stopped before opening CDP");
    try {
      const first = (await readFile(join(dir, "DevToolsActivePort"), "utf8")).split("\n")[0];
      return first && /^\d+$/u.test(first) ? first : undefined;
    } catch { return undefined; }
  }, "Chrome DevTools port");
  const target = await eventually(async () => {
    try {
      const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(2_000) })).json() as
        { type: string; webSocketDebuggerUrl?: string }[];
      return targets.find(x => x.type === "page" && x.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
    } catch { return undefined; }
  }, "Chrome page target");
  const ws = new WebSocket(target);
  socket = ws;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("CDP connection timeout")), 5_000);
    ws.addEventListener("open", () => { clearTimeout(timeout); resolve(); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("CDP connection failed")); }, { once: true });
  });
  let sequence = 0;
  function cdp(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { ws.removeEventListener("message", receive); reject(new Error("CDP timeout: " + method)); }, 5_000);
      function receive(event: { data: unknown }): void {
        const reply = JSON.parse(String(event.data)) as CdpReply;
        if (reply.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener("message", receive);
        if (reply.error) reject(new Error(reply.error.message ?? "CDP failure"));
        else resolve(reply.result ?? {});
      }
      ws.addEventListener("message", receive);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate<T>(expression: string): Promise<T> {
    const value = await cdp("Runtime.evaluate", { expression, returnByValue: true });
    assert.equal(value.exceptionDetails, undefined, "browser exception: " + JSON.stringify(value.exceptionDetails));
    return (value.result as { value: T }).value;
  }
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp("Page.navigate", { url: origin + "/admin/cockpit?vue=agents" });
  const ready = async (): Promise<true> => eventually(async () => {
    const complete = await evaluate<boolean>('document.querySelector("#content .grid") !== null && document.querySelector("#content")?.getAttribute("aria-busy") !== "true"');
    return complete ? true : undefined;
  }, "Agents data rendered");
  await ready();
  const geometry = await evaluate<{ width: number; scrollWidth: number; nav: { left: number; right: number; top: number; bottom: number; label: string; height: number }[]; roles: number; active: string; table: string; bottomPadding: number; navHeight: number }>(
    '({ width:innerWidth, scrollWidth:document.documentElement.scrollWidth, nav:[...document.querySelectorAll("#views a")].map(a=>{const r=a.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,label:a.lastElementChild.textContent,height:r.height}}), roles:document.querySelectorAll("#content .grid details").length, active:document.querySelector("#views [aria-current=page]").lastElementChild.textContent, table:document.querySelector("#content table").textContent, bottomPadding:parseFloat(getComputedStyle(document.querySelector("#workspace")).paddingBottom),navHeight:document.querySelector("#views").getBoundingClientRect().height })');
  assert.equal(geometry.width, 390);
  assert.ok(geometry.scrollWidth <= 391, "horizontal page overflow at 390px");
  assert.deepEqual(geometry.nav.map(a => a.label), ["Accueil", "Mes vidéos", "Productions", "Mes chaînes", "Agents"]);
  assert.ok(geometry.nav.every(a => Math.abs(a.top - geometry.nav[0]!.top) < 1 && a.left >= 0 && a.right <= 390 && a.height >= 44 && a.bottom <= 844));
  assert.ok(geometry.bottomPadding >= geometry.navHeight, "bottom navigation must not obscure content");
  assert.equal(geometry.active, "Agents");
  assert.equal(geometry.roles, 13);
  assert.match(geometry.table, /Rôle prévu : HEPHAISTOS/u);
  assert.match(geometry.table, /Étape réussie/u);
  assert.match(await evaluate<string>('document.querySelector("#content").textContent'), /Aucun spécialiste autonome n’est déclaré actif/u);
  await evaluate('document.querySelector("#content .grid details summary").click(); true');
  assert.equal(await evaluate('document.querySelector("#content .grid details").open'), true);
  await evaluate('document.querySelector("select[name=chaine]").value=' + JSON.stringify(fixtureChannel) + ';document.querySelector("select[name=chaine]").form.requestSubmit();true');
  await eventually(async () => calls.some(s => new URLSearchParams(s).get("channelId") === fixtureChannel) ? true : undefined, "channel filter request");
  await ready();
  assert.equal(await evaluate('document.querySelector("select[name=chaine]").value'), fixtureChannel);
  await evaluate('[...document.querySelectorAll("#content a")].find(a=>a.textContent==="Suivant").click();true');
  await eventually(async () => calls.some(s => new URLSearchParams(s).get("offset") === "25" && new URLSearchParams(s).get("channelId") === fixtureChannel) ? true : undefined, "filtered pagination request");
  await ready();
  assert.equal(await evaluate('document.querySelector("#content .grid").querySelectorAll("details").length'), 13);
});
