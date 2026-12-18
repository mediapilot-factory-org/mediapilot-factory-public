import type {
  ApiActorRepository,
  AuthenticatedApiActor,
  WorkspaceRole,
} from "@mediapilot/application";
import type { Pool, QueryResultRow } from "pg";

interface ActorRow extends QueryResultRow {
  credential_id: string;
  user_id: string;
}

interface RoleRow extends QueryResultRow {
  role: WorkspaceRole;
}

const sha256Pattern = /^[0-9a-f]{64}$/u;

export class PostgresApiActorRepository
  implements ApiActorRepository {
  public constructor(private readonly pool: Pool) {}

  public async authenticateTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<AuthenticatedApiActor | null> {
    if (
      !sha256Pattern.test(tokenHash) ||
      !(now instanceof Date) ||
      Number.isNaN(now.getTime())
    ) {
      return null;
    }

    const result = await this.pool.query<ActorRow>(
      `
        SELECT credential.id AS credential_id, credential.user_id
        FROM api_credentials AS credential
        JOIN users AS actor ON actor.id = credential.user_id
        WHERE credential.token_hash = $1
          AND credential.status = 'ACTIVE'
          AND actor.status = 'ACTIVE'
          AND (credential.expires_at IS NULL OR credential.expires_at > $2)
      `,
      [tokenHash, now],
    );

    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("API credential identity is ambiguous.");
    }

    return Object.freeze({
      credentialId: result.rows[0].credential_id,
      userId: result.rows[0].user_id,
    });
  }

  public async findWorkspaceRole(input: Readonly<{
    actorId: string;
    workspaceId: string;
  }>): Promise<WorkspaceRole | null> {
    return this.role(
      `
        SELECT membership.role
        FROM workspace_memberships AS membership
        JOIN users AS actor ON actor.id = membership.user_id
        JOIN workspaces AS workspace ON workspace.id = membership.workspace_id
        WHERE membership.user_id = $1
          AND membership.workspace_id = $2
          AND actor.status = 'ACTIVE'
          AND workspace.status = 'ACTIVE'
      `,
      [input.actorId, input.workspaceId],
    );
  }

  public async findChannelRole(input: Readonly<{
    actorId: string;
    workspaceId: string;
    channelProfileId: string;
  }>): Promise<WorkspaceRole | null> {
    return this.role(
      `
        SELECT membership.role
        FROM channel_profiles AS channel
        JOIN workspaces AS workspace ON workspace.id = channel.workspace_id
        JOIN workspace_memberships AS membership
          ON membership.workspace_id = workspace.id
        JOIN users AS actor ON actor.id = membership.user_id
        WHERE membership.user_id = $1
          AND workspace.id = $2
          AND channel.id = $3
          AND actor.status = 'ACTIVE'
          AND workspace.status = 'ACTIVE'
          AND channel.status NOT IN ('BLOCKED', 'ARCHIVED')
      `,
      [input.actorId, input.workspaceId, input.channelProfileId],
    );
  }

  private async role(
    sql: string,
    values: string[],
  ): Promise<WorkspaceRole | null> {
    const result = await this.pool.query<RoleRow>(sql, values);
    if (result.rowCount === 0) return null;
    if (result.rowCount !== 1 || result.rows[0] === undefined) {
      throw new Error("Workspace authorization authority is ambiguous.");
    }
    return result.rows[0].role;
  }
}
