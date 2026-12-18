import type { WorkspaceBrowserScope } from "@mediapilot/application";
import type { FastifyRequest } from "fastify";
import { browserRequest } from "../modules/review/editorial-browser-auth.routes.js";
import { ApiAccessError, type ApiAccess } from "./api-access.js";
import type { EditorialBrowserAuth } from "./editorial-browser-auth.js";

export async function authenticateCockpitAction(
  request: FastifyRequest, access: ApiAccess, auth: EditorialBrowserAuth<WorkspaceBrowserScope> | undefined,
  write = true,
) {
  const isCockpit = auth?.hasSessionCookie(request.headers.cookie) === true;
  if (!isCockpit && request.routeOptions.url?.startsWith("/api/v1/cockpit/")) {
    throw new ApiAccessError("API_AUTHENTICATION_REQUIRED", "OWNER cockpit sign-in is required.");
  }
  if (!isCockpit || !auth) return { actor: await access.authenticate(request.headers.authorization) };
  const actor = await auth.authenticate({ ...browserRequest(request), scope: auth.scope, write });
  return { actor, cockpitWorkspaceId: auth.scope.workspaceId };
}

export function assertCockpitActionWorkspace(cockpitWorkspaceId: string | undefined, workspaceId: string): void {
  if (cockpitWorkspaceId !== undefined && cockpitWorkspaceId !== workspaceId.toLowerCase()) {
    throw new ApiAccessError("API_AUTHORIZATION_DENIED", "The browser session belongs to another workspace.");
  }
}
