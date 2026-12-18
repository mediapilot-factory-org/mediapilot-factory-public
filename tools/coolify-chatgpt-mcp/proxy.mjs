import http from "node:http";
import { Readable } from "node:stream";

const targetRaw = process.env.COOLIFY_MCP_URL;
const token = process.env.COOLIFY_API_TOKEN;
const host = process.env.LISTEN_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.LISTEN_PORT ?? "8787", 10);
const maxBodyBytes = Number.parseInt(
  process.env.MAX_BODY_BYTES ?? "1048576",
  10,
);

if (!targetRaw) throw new Error("COOLIFY_MCP_URL is required");
if (!token) throw new Error("COOLIFY_API_TOKEN is required");
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  throw new Error("LISTEN_PORT must be 1..65535");
}
if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
  throw new Error("MAX_BODY_BYTES must be a positive integer");
}

const target = new URL(targetRaw);
if (
  target.protocol !== "https:" &&
  process.env.ALLOW_INSECURE_UPSTREAM !== "1"
) {
  throw new Error("COOLIFY_MCP_URL must use https");
}

const blockedRequestHeaders = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
]);

const blockedResponseHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "set-cookie",
]);

const filteredResponseHeaders = new Set([
  "accept-ranges",
  "content-encoding",
  "content-digest",
  "content-length",
  "content-md5",
  "content-range",
  "digest",
  "etag",
  "last-modified",
  "repr-digest",
]);

const readOnlyToolNames = new Set([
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
]);

function upstreamHeaders(rawHeaders) {
  const headers = new Headers();

  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index];
    const value = rawHeaders[index + 1];
    if (!name || value === undefined) continue;
    if (blockedRequestHeaders.has(name.toLowerCase())) continue;
    headers.append(name, value);
  }

  // Never accept caller-provided Coolify credentials. The only credential sent
  // upstream is the server-side, read-only token owned by this proxy.
  headers.set("authorization", `Bearer ${token}`);
  headers.set("accept-encoding", "identity");
  return headers;
}

async function readBody(request) {
  const chunks = [];
  let total = 0;

  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBodyBytes) {
      const error = new Error("request body too large");
      error.code = "BODY_TOO_LARGE";
      throw error;
    }
    chunks.push(chunk);
  }

  return chunks.length === 0 ? undefined : Buffer.concat(chunks);
}

function sendJson(response, statusCode, body) {
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(payload.length),
    "cache-control": "no-store",
  });
  response.end(payload);
}

function isToolsListRequest(body) {
  if (!body) return false;

  try {
    const payload = JSON.parse(body.toString("utf8"));
    return payload !== null && typeof payload === "object" && payload.method === "tools/list";
  } catch {
    return false;
  }
}

function filterToolsListPayload(payload) {
  if (
    payload === null ||
    typeof payload !== "object" ||
    payload.result === null ||
    typeof payload.result !== "object" ||
    !Array.isArray(payload.result.tools)
  ) {
    return false;
  }

  payload.result.tools = payload.result.tools.filter(
    (tool) => tool !== null && typeof tool === "object" && readOnlyToolNames.has(tool.name),
  );
  return true;
}

function filterSseToolsListResponse(body) {
  const parts = body.toString("utf8").split(/(\r?\n\r?\n)/);
  let filtered = false;

  for (let index = 0; index < parts.length; index += 2) {
    const frame = parts[index];
    const lineBreak = frame.includes("\r\n") ? "\r\n" : "\n";
    const lines = frame.split(/\r?\n/);
    const dataLineIndexes = lines
      .map((line, lineIndex) => line.startsWith("data:") ? lineIndex : -1)
      .filter((lineIndex) => lineIndex !== -1);
    if (dataLineIndexes.length === 0) continue;

    try {
      const payload = JSON.parse(dataLineIndexes
        .map((lineIndex) => lines[lineIndex].slice(5).trimStart())
        .join("\n"));
      if (!filterToolsListPayload(payload)) continue;

      lines.splice(
        dataLineIndexes[0],
        dataLineIndexes.length,
        `data: ${JSON.stringify(payload)}`,
      );
      parts[index] = lines.join(lineBreak);
      filtered = true;
    } catch {
      // An unrelated non-JSON SSE event cannot publish an MCP tool catalogue.
    }
  }

  if (!filtered) {
    const error = new Error("unrecognized tools/list SSE response");
    error.code = "TOOL_CATALOG_UNRECOGNIZED";
    throw error;
  }

  return Buffer.from(parts.join(""));
}

async function filterToolsListResponse(upstream) {
  const body = Buffer.from(await upstream.arrayBuffer());
  const contentType = upstream.headers.get("content-type")?.split(";", 1)[0].toLowerCase();

  if (contentType === "text/event-stream") {
    return filterSseToolsListResponse(body);
  }

  if (contentType === "application/json") {
    try {
      const payload = JSON.parse(body.toString("utf8"));
      if (filterToolsListPayload(payload)) return Buffer.from(JSON.stringify(payload));
    } catch {
      // Fall through to the fail-closed catalogue error below.
    }
  }

  const error = new Error("unrecognized tools/list response");
  error.code = "TOOL_CATALOG_UNRECOGNIZED";
  throw error;
}

const server = http.createServer(async (request, response) => {
  const started = performance.now();
  const method = request.method ?? "GET";
  const path = new URL(request.url ?? "/", "http://localhost").pathname;

  if (path === "/healthz") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (path !== "/mcp") {
    sendJson(response, 404, { error: "not_found" });
    return;
  }

  if (!["GET", "POST", "DELETE"].includes(method)) {
    response.setHeader("allow", "GET, POST, DELETE");
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }

  const abortController = new AbortController();
  response.on("close", () => {
    if (!response.writableEnded) abortController.abort();
  });

  try {
    const body = method === "GET" ? undefined : await readBody(request);
    const upstream = await fetch(target, {
      method,
      headers: upstreamHeaders(request.rawHeaders),
      body,
      redirect: "manual",
      signal: abortController.signal,
    });

    response.statusCode = upstream.status;
    for (const [name, value] of upstream.headers.entries()) {
      if (blockedResponseHeaders.has(name.toLowerCase())) continue;
      response.setHeader(name, value);
    }

    if (method === "POST" && isToolsListRequest(body)) {
      const filteredBody = await filterToolsListResponse(upstream);
      for (const name of filteredResponseHeaders) response.removeHeader(name);
      response.setHeader("cache-control", "no-store");
      response.setHeader("content-length", String(filteredBody.length));
      response.end(filteredBody);
    } else if (!upstream.body) {
      response.end();
    } else {
      Readable.fromWeb(upstream.body).pipe(response);
    }

    console.log(
      JSON.stringify({
        event: "mcp_proxy_request",
        method,
        status: upstream.status,
        duration_ms: Math.round(performance.now() - started),
      }),
    );
  } catch (error) {
    if (error?.code === "BODY_TOO_LARGE") {
      sendJson(response, 413, { error: "payload_too_large" });
    } else if (error?.name === "AbortError") {
      if (!response.headersSent) {
        sendJson(response, 499, { error: "client_closed_request" });
      }
    } else {
      // Deliberately do not log URLs, headers, bodies, tokens, or raw errors.
      console.error(
        JSON.stringify({
          event: "mcp_proxy_error",
          method,
          message: "upstream_request_failed",
        }),
      );
      if (!response.headersSent) {
        sendJson(response, 502, { error: "upstream_unavailable" });
      } else {
        response.destroy();
      }
    }
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      event: "mcp_proxy_started",
      host,
      port,
      upstream_origin: target.origin,
    }),
  );
});

function shutdown(signal) {
  console.log(JSON.stringify({ event: "mcp_proxy_shutdown", signal }));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
