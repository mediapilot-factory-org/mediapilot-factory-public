import { createHash } from "node:crypto";

import type {
  ApiActorRepository,
  AuthenticatedApiActor,
  WorkspaceRole,
} from "@mediapilot/application";

export const apiAccessErrorCodes = Object.freeze([
  "API_AUTHENTICATION_REQUIRED",
  "API_AUTHORIZATION_DENIED",
  "API_CORRELATION_ID_REQUIRED",
] as const);

export type ApiAccessErrorCode =
  (typeof apiAccessErrorCodes)[number];

export class ApiAccessError extends Error {
  public constructor(
    public readonly code: ApiAccessErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ApiAccessError";
  }
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export class ApiAccess {
  public constructor(
    private readonly repository: ApiActorRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async authenticate(
    authorization: string | undefined,
  ): Promise<AuthenticatedApiActor> {
    if (
      authorization === undefined ||
      !authorization.startsWith("Bearer ")
    ) {
      throw new ApiAccessError(
        "API_AUTHENTICATION_REQUIRED",
        "A valid Bearer credential is required.",
      );
    }

    const token = authorization.slice("Bearer ".length);
    if (
      token.length < 32 ||
      token.length > 512 ||
      token !== token.trim() ||
      /\s/u.test(token)
    ) {
      throw new ApiAccessError(
        "API_AUTHENTICATION_REQUIRED",
        "A valid Bearer credential is required.",
      );
    }

    const actor = await this.repository.authenticateTokenHash(
      createHash("sha256").update(token, "utf8").digest("hex"),
      this.now(),
    );
    if (actor === null) {
      throw new ApiAccessError(
        "API_AUTHENTICATION_REQUIRED",
        "A valid Bearer credential is required.",
      );
    }
    return actor;
  }

  public async requireWorkspaceRole(input: Readonly<{
    actor: AuthenticatedApiActor;
    workspaceId: string;
    allowedRoles: readonly WorkspaceRole[];
  }>): Promise<WorkspaceRole> {
    const role = await this.repository.findWorkspaceRole({
      actorId: input.actor.userId,
      workspaceId: input.workspaceId,
    });
    if (role === null || !input.allowedRoles.includes(role)) {
      throw new ApiAccessError(
        "API_AUTHORIZATION_DENIED",
        "The authenticated actor is not authorized for this Workspace operation.",
      );
    }
    return role;
  }

  public async requireChannelRole(input: Readonly<{
    actor: AuthenticatedApiActor;
    workspaceId: string;
    channelProfileId: string;
    allowedRoles: readonly WorkspaceRole[];
  }>): Promise<WorkspaceRole> {
    const role = await this.repository.findChannelRole({
      actorId: input.actor.userId,
      workspaceId: input.workspaceId,
      channelProfileId: input.channelProfileId,
    });
    if (role === null || !input.allowedRoles.includes(role)) {
      throw new ApiAccessError(
        "API_AUTHORIZATION_DENIED",
        "The authenticated actor is not authorized for this Channel operation.",
      );
    }
    return role;
  }

  public requireCorrelationId(value: string | string[] | undefined): string {
    if (typeof value !== "string" || !uuidPattern.test(value)) {
      throw new ApiAccessError(
        "API_CORRELATION_ID_REQUIRED",
        "X-Correlation-Id must be one canonical UUID.",
      );
    }
    return value.toLowerCase();
  }
}
