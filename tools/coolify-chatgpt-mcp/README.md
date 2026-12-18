# Coolify → ChatGPT MCP bridge (read-only)

This directory connects ChatGPT to Coolify without exposing the Coolify API token to ChatGPT.

## Why a bridge exists

Coolify has a built-in Streamable HTTP MCP server at `https://<coolify-domain>/mcp` and authenticates it with a static API token in the `Authorization: Bearer ...` header.

ChatGPT custom MCP connections do not accept customer-provided static API keys. Secure MCP Tunnel solves the transport side, while this tiny proxy solves the credential boundary:

```text
ChatGPT
  ↓
OpenAI Secure MCP Tunnel
  ↓ outbound-only tunnel
openai/tunnel-client
  ↓ private Docker network
mcp-auth-proxy
  ↓ Authorization: Bearer <COOLIFY_API_TOKEN>
Coolify built-in /mcp
```

The proxy injects one server-side Coolify token and filters only the MCP `tools/list` response. It publishes an explicit allowlist of Coolify read tools; all other MCP traffic, including allowed tool calls, is forwarded unchanged.

## Security invariants

- The Coolify token MUST have only `read` and `read:sensitive` permissions.
- Never grant `write`, `deploy`, or `root` to this token.
- The public tool catalogue is restricted to `get_current_team`, `get_logs`, `get_application`, `get_database`, `get_deployment`, `get_infrastructure_overview`, `list_applications`, `list_databases`, `list_deployments`, `list_resources`, `list_servers`, `list_services`, `list_unhealthy_resources`, and `search_resources`.
- No proxy or tunnel port is published by `compose.yaml`.
- Caller `Authorization`, `Proxy-Authorization`, cookies, and `X-Forwarded-*` headers are stripped before forwarding.
- The proxy never logs headers, request bodies, response bodies, tokens, or raw upstream errors.
- MCP session headers are preserved.
- Requests larger than 1 MiB are rejected.
- The Coolify upstream must use HTTPS in production.
- Revoking the Coolify token cuts off Coolify access immediately.

## Prerequisites

### Coolify

1. In **Settings → Advanced**, enable **API Access**.
2. In the same area, enable **MCP Server**.
3. In **Security → API Tokens**, use the dedicated token for this integration with **`read` and `read:sensitive` only**.
4. Keep the token private. Do not paste it into chat, issues, commits, or logs.

Coolify's MCP URL is:

```text
https://<your-coolify-domain>/mcp
```

### OpenAI

1. Open `https://platform.openai.com/settings/organization/tunnels` and create a Secure MCP Tunnel.
2. Create a runtime API key for `tunnel-client` in the same Platform organization.
3. Keep both the runtime key and tunnel ID private until they are entered as deployment secrets.
4. ChatGPT developer-mode access is separate from Platform tunnel permissions. The account/workspace must expose developer mode and allow the tunnel to be selected.

## Deploy in Coolify

Deploy this directory as a Docker Compose resource from branch:

```text
agent/coolify-chatgpt-mcp-readonly
```

Compose file:

```text
tools/coolify-chatgpt-mcp/compose.yaml
```

Set exactly these deployment variables in Coolify:

```text
COOLIFY_MCP_URL=https://<your-coolify-domain>/mcp
COOLIFY_API_TOKEN=<dedicated-read-only-token>
CONTROL_PLANE_API_KEY=<openai-platform-runtime-key>
CONTROL_PLANE_TUNNEL_ID=<tunnel_id>
```

Do not expose either service with a public domain. Both services only need outbound connectivity. The proxy is reachable by `tunnel-client` on the private Compose network.

The OpenAI tunnel client is pinned to `v0.0.13` and the corresponding container digest in `compose.yaml` rather than following `latest`.

## Connect in ChatGPT

After the Compose resource is healthy:

1. Enable ChatGPT **Developer mode** for the account/workspace if it is not already enabled.
2. Create a developer-mode MCP app/connection.
3. Choose **Tunnel** as the connection method.
4. Select the tunnel created above, or enter its `tunnel_id` when the UI offers that option.
5. Review the discovered Coolify tools before enabling the connection.

Use a new conversation for the first validation.

Suggested smoke tests:

```text
Give me the Coolify infrastructure overview.
List unhealthy Coolify resources.
List applications and their current status.
Show the most recent deployments.
```

The proxy does not publish lifecycle, deployment, or destructive tools, even if Coolify advertises them upstream.

## Local proxy test

The proxy has no package dependencies. With Node 24:

```bash
node --test proxy.test.mjs
```

The test verifies that:

- the caller's Authorization header is not forwarded;
- the dedicated server-side Coolify token is injected;
- cookies and forwarding headers are stripped;
- MCP session headers survive the proxy;
- non-catalogue MCP JSON payloads round-trip unchanged;
- `tools/list` publishes only the explicit read-only allowlist.

## Sources

- Coolify MCP: https://coolify.io/docs/integrations/mcp
- Coolify API authorization: https://coolify.io/docs/api-reference/authorization
- OpenAI Secure MCP Tunnel: https://developers.openai.com/api/docs/guides/secure-mcp-tunnels
- OpenAI MCP authentication: https://developers.openai.com/plugins/build/auth
- OpenAI tunnel-client: https://github.com/openai/tunnel-client
