export const workspaceRoles = Object.freeze([
  "OWNER",
  "EDITOR",
  "REVIEWER",
  "OPERATOR",
  "VIEWER",
] as const);

export type WorkspaceRole = (typeof workspaceRoles)[number];

export interface AuthenticatedApiActor {
  readonly credentialId: string;
  readonly userId: string;
}

export interface ApiActorRepository {
  authenticateTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<AuthenticatedApiActor | null>;

  findWorkspaceRole(input: Readonly<{
    readonly actorId: string;
    readonly workspaceId: string;
  }>): Promise<WorkspaceRole | null>;

  findChannelRole(input: Readonly<{
    readonly actorId: string;
    readonly workspaceId: string;
    readonly channelProfileId: string;
  }>): Promise<WorkspaceRole | null>;
}
