import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const expectedNames = [
  "get_current_team",
  "get_logs",
  "get_application",
  "get_database",
  "get_deployment",
  "get_infrastructure_overview",
  "list_applications",
  "list_databases",
  "list_deployments",
  "list_resources",
  "list_servers",
  "list_services",
  "list_unhealthy_resources",
  "search_resources",
];

function randomPort() {
  return 20_000 + Math.floor(Math.random() * 20_000);
}

async function waitForStart(child) {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("proxy did not start")),
      5_000,
    );

    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("mcp_proxy_started")) {
        clearTimeout(timeout);
        resolve();
      }
    });

    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`proxy exited before start: ${code}`));
    });
  });
}

test("injects only the server-side Coolify token and preserves MCP headers", async () => {
  const upstreamPort = randomPort();
  const proxyPort = randomPort();

  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);

    assert.equal(request.headers.authorization, "Bearer read-token");
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers["x-forwarded-for"], undefined);
    assert.equal(request.headers["mcp-session-id"], "client-session");

    response.setHeader("content-type", "application/json");
    response.setHeader("mcp-session-id", "server-session");
    response.end(Buffer.concat(chunks));
  });

  await new Promise((resolve) =>
    upstream.listen(upstreamPort, "127.0.0.1", resolve),
  );

  const child = spawn(process.execPath, [fileURLToPath(new URL("./proxy.mjs", import.meta.url))], {
    env: {
      ...process.env,
      COOLIFY_MCP_URL: `http://127.0.0.1:${upstreamPort}/mcp`,
      COOLIFY_API_TOKEN: "read-token",
      ALLOW_INSECURE_UPSTREAM: "1",
      LISTEN_PORT: String(proxyPort),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForStart(child);

    const health = await fetch(`http://127.0.0.1:${proxyPort}/healthz`);
    assert.equal(health.status, 200);

    const expected = { jsonrpc: "2.0", id: 1, method: "initialize" };
    const response = await fetch(`http://127.0.0.1:${proxyPort}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer must-not-forward",
        cookie: "session=must-not-forward",
        "x-forwarded-for": "203.0.113.42",
        "mcp-session-id": "client-session",
      },
      body: JSON.stringify(expected),
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("mcp-session-id"), "server-session");
    assert.deepEqual(await response.json(), expected);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("publishes only allowlisted Coolify read tools", async () => {
  const upstreamPort = randomPort();
  const proxyPort = randomPort();

  const upstream = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);

    assert.equal(request.headers.authorization, "Bearer read-sensitive-token");
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString("utf8")), {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      result: {
        tools: [
          ...expectedNames.map((name) => ({ name, description: `${name} read tool` })),
          { name: "deploy", description: "deploy an application" },
          { name: "control", description: "control an application" },
          { name: "cancel_deployment", description: "cancel a deployment" },
        ],
      },
    }));
  });

  await new Promise((resolve) =>
    upstream.listen(upstreamPort, "127.0.0.1", resolve),
  );

  const child = spawn(process.execPath, [fileURLToPath(new URL("./proxy.mjs", import.meta.url))], {
    env: {
      ...process.env,
      COOLIFY_MCP_URL: `http://127.0.0.1:${upstreamPort}/mcp`,
      COOLIFY_API_TOKEN: "read-sensitive-token",
      ALLOW_INSECURE_UPSTREAM: "1",
      LISTEN_PORT: String(proxyPort),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForStart(child);

    const response = await fetch(`http://127.0.0.1:${proxyPort}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.result.tools.map((tool) => tool.name), expectedNames);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test("filters destructive tools from streamed tools/list responses", async () => {
  const upstreamPort = randomPort();
  const proxyPort = randomPort();
  const upstream = http.createServer((request, response) => {
    response.setHeader("content-type", "text/event-stream");
    response.setHeader("etag", "unfiltered-catalogue");
    response.setHeader("content-md5", "unfiltered-catalogue");
    response.setHeader("digest", "sha-256=unfiltered-catalogue");
    response.setHeader("content-digest", "sha-256=:unfiltered-catalogue:");
    response.setHeader("repr-digest", "sha-256=:unfiltered-catalogue:");
    response.end(`event: message\ndata: ${JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      result: {
        tools: [
          ...expectedNames.map((name) => ({ name, description: `${name} read tool` })),
          { name: "deploy", description: "deploy an application" },
          { name: "control", description: "control an application" },
          { name: "cancel_deployment", description: "cancel a deployment" },
        ],
      },
    })}\n\n`);
  });

  await new Promise((resolve) =>
    upstream.listen(upstreamPort, "127.0.0.1", resolve),
  );

  const child = spawn(process.execPath, [fileURLToPath(new URL("./proxy.mjs", import.meta.url))], {
    env: {
      ...process.env,
      COOLIFY_MCP_URL: `http://127.0.0.1:${upstreamPort}/mcp`,
      COOLIFY_API_TOKEN: "read-sensitive-token",
      ALLOW_INSECURE_UPSTREAM: "1",
      LISTEN_PORT: String(proxyPort),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForStart(child);

    const response = await fetch(`http://127.0.0.1:${proxyPort}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("etag"), null);
    assert.equal(response.headers.get("content-md5"), null);
    assert.equal(response.headers.get("digest"), null);
    assert.equal(response.headers.get("content-digest"), null);
    assert.equal(response.headers.get("repr-digest"), null);
    const data = (await response.text()).split(/\r?\n/).find((line) => line.startsWith("data: "));
    assert.ok(data);
    const payload = JSON.parse(data.slice("data: ".length));
    assert.deepEqual(payload.result.tools.map((tool) => tool.name), expectedNames);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => upstream.close(resolve));
  }
});
