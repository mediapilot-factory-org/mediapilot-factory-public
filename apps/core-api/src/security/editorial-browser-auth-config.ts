import type { EditorialBrowserAuthBinding, EditorialBrowserScope, WorkspaceBrowserScope } from "@mediapilot/application";

export interface EditorialBrowserAuthConfig<Scope extends WorkspaceBrowserScope = EditorialBrowserScope> extends EditorialBrowserAuthBinding<Scope> {
  readonly origin: URL;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly surface?: "cockpit";
  readonly adminOrigin?: URL;
}

export const editorialGithubCallbackPath = "/editorial-review/auth/github/callback";
export const cockpitGithubCallbackPath = "/cockpit/auth/github/callback";

export function githubOwnerCallbackUri(config: EditorialBrowserAuthConfig<WorkspaceBrowserScope>, admin = false): string {
  const origin = admin ? config.adminOrigin : config.origin;
  if (!origin) throw new Error("Admin browser origin is not configured.");
  return new URL(config.surface === "cockpit" ? cockpitGithubCallbackPath : editorialGithubCallbackPath, origin).href;
}

function exactHttpsOrigin(value: string): URL {
  const origin = new URL(value);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("Editorial browser authentication requires an exact HTTPS origin.");
  }
  return origin;
}
function loadBrowserAuthSettings(env: Readonly<Record<string,string|undefined>>, enabled: string | undefined) {
  if(enabled===undefined||enabled==="false")return undefined;
  if(enabled!=="true")throw new Error("Invalid editorial browser authentication flag.");
  const read=(key:string)=>{const v=env[key];if(!v||v!==v.trim()||/[\r\n]/u.test(v))throw new Error("Editorial browser authentication configuration is incomplete.");return v;};
  const uuid=(key:string)=>{const v=read(key);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(v))throw new Error("Invalid editorial browser identity scope.");return v;};
  const origin = exactHttpsOrigin(read("MEDIAPILOT_EDITORIAL_BROWSER_ORIGIN"));
  const githubUserId=read("MEDIAPILOT_EDITORIAL_BROWSER_GITHUB_ID");
  if(!/^[1-9][0-9]{0,19}$/u.test(githubUserId))throw new Error("Invalid GitHub OWNER identity.");
  const approvalReference=read("MEDIAPILOT_EDITORIAL_BROWSER_APPROVAL_REFERENCE");
  if(approvalReference.length<8||approvalReference.length>200||!/^[A-Za-z0-9:._/-]+$/u.test(approvalReference))throw new Error("Invalid OWNER binding reference.");
  return Object.freeze({origin,clientId:read("MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_ID"),clientSecret:read("MEDIAPILOT_EDITORIAL_GITHUB_CLIENT_SECRET"),githubUserId,approvalReference,
    ownerId:uuid("MEDIAPILOT_EDITORIAL_BROWSER_OWNER_ID"), workspaceId:uuid("MEDIAPILOT_EDITORIAL_BROWSER_WORKSPACE_ID"), uuid});
}

export function loadEditorialBrowserAuthConfig(env: Readonly<Record<string, string | undefined>>): EditorialBrowserAuthConfig | undefined {
  const settings = loadBrowserAuthSettings(env, env.MEDIAPILOT_EDITORIAL_BROWSER_AUTH_ENABLED);
  if (!settings) return undefined;
  const { workspaceId, uuid, ...identity } = settings;
  return Object.freeze({ ...identity, scope: Object.freeze({
    workspaceId,
    channelProfileId: uuid("MEDIAPILOT_EDITORIAL_BROWSER_CHANNEL_ID"),
    reviewSetId: uuid("MEDIAPILOT_EDITORIAL_BROWSER_REVIEW_SET_ID"),
  }) });
}

export function loadCockpitBrowserAuthConfig(env: Readonly<Record<string, string | undefined>>): EditorialBrowserAuthConfig<WorkspaceBrowserScope> | undefined {
  const settings = loadBrowserAuthSettings(env, env.MEDIAPILOT_COCKPIT_BROWSER_AUTH_ENABLED);
  if (!settings) return undefined;
  const { workspaceId, uuid: _uuid, ...identity } = settings;
  const adminOriginValue = env.MEDIAPILOT_COCKPIT_ADMIN_ORIGIN;
  const adminOrigin = adminOriginValue === undefined ? undefined : exactHttpsOrigin(adminOriginValue);
  if (adminOrigin && adminOrigin.host === identity.origin.host) {
    throw new Error("The admin browser origin must have a distinct host.");
  }
  return Object.freeze({ ...identity, surface: "cockpit", scope: Object.freeze({ workspaceId }),
    ...(adminOrigin ? { adminOrigin } : {}) });
}
