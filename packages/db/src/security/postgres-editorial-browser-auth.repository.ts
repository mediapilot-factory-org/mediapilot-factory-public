import { randomUUID } from "node:crypto";
import type { Pool,PoolClient } from "pg";
import type { EditorialBrowserAuthBinding,EditorialBrowserAuthRepository,EditorialBrowserLoginAttempt,EditorialBrowserScope,EditorialBrowserSession,WorkspaceBrowserScope } from "@mediapilot/application";

// These authorities never create users, roles, API credentials or decisions.
export class PostgresEditorialBrowserAuthRepository<Scope extends WorkspaceBrowserScope = EditorialBrowserScope> implements EditorialBrowserAuthRepository<Scope> {
  public constructor(private readonly pool: Pool, private readonly workspaceScope?: Scope) {}
  private async transaction<T>(work:(client:PoolClient)=>Promise<T>):Promise<T>{
    const c=await this.pool.connect();try{await c.query("BEGIN");const result=await work(c);await c.query("COMMIT");return result;}catch(error){await c.query("ROLLBACK");throw error;}finally{c.release();}
  }
  private scopeValues(scope: Scope): [string, string | null, string | null] {
    if (this.workspaceScope) {
      if (scope.workspaceId !== this.workspaceScope.workspaceId) throw new Error("Browser workspace binding mismatch.");
      return [scope.workspaceId, null, null];
    }
    const editorial = scope as Scope & EditorialBrowserScope;
    if (!editorial.channelProfileId || !editorial.reviewSetId) throw new Error("Editorial scope required.");
    return [scope.workspaceId, editorial.channelProfileId, editorial.reviewSetId];
  }
  private values(binding: EditorialBrowserAuthBinding<Scope>): (string | null)[] {
    return [...this.scopeValues(binding.scope), binding.ownerId, binding.githubUserId, binding.approvalReference];
  }
  private readonly ownerSql=`SELECT r.id FROM editorial_review_sets r
    JOIN channel_profiles c ON c.id=r.channel_profile_id AND c.workspace_id=r.workspace_id
    JOIN workspaces w ON w.id=r.workspace_id
    JOIN workspace_memberships m ON m.workspace_id=w.id AND m.user_id=$4
    JOIN users u ON u.id=m.user_id
    WHERE r.workspace_id=$1 AND r.channel_profile_id=$2 AND r.id=$3 AND r.prepared_by=$4
    AND u.status='ACTIVE' AND m.role='OWNER' AND w.status='ACTIVE' AND c.status NOT IN ('BLOCKED','ARCHIVED')`;

  private readonly workspaceOwnerSql = `SELECT w.id FROM workspaces w
    JOIN workspace_memberships m ON m.workspace_id=w.id AND m.user_id=$4
    JOIN users u ON u.id=m.user_id
    WHERE w.id=$1 AND w.status='ACTIVE' AND u.status='ACTIVE' AND m.role='OWNER'
      AND $2::uuid IS NULL AND $3::uuid IS NULL`;

  public createLoginAttempt(a: EditorialBrowserLoginAttempt<Scope>): Promise<boolean> {
    return this.transaction(async c=>{

      const [workspaceId, channelProfileId, reviewSetId] = this.scopeValues(a.scope);
      const lockKey = reviewSetId ? "editorial-browser-login:" + reviewSetId : "cockpit-browser-login:" + workspaceId;
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
      const recent = await c.query<{count: string}>(`
        SELECT count(*) FROM editorial_browser_login_attempts
        WHERE workspace_id=$1 AND review_set_id IS NOT DISTINCT FROM $2::uuid
          AND created_at > $3::timestamptz - interval '5 minutes'
      `, [workspaceId, reviewSetId, a.createdAt]);
      if (Number(recent.rows[0]!.count) >= 20) return false;
      await c.query(`INSERT INTO editorial_browser_login_attempts(state_hash,browser_hash,workspace_id,channel_profile_id,review_set_id,created_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7)`, [a.stateHash, a.browserHash, workspaceId, channelProfileId, reviewSetId, a.createdAt, a.expiresAt]);
      return true;
    });
  }
  public async consumeLoginAttempt(stateHash: string, browserHash: string, now: Date): Promise<WorkspaceBrowserScope | null> {
    const row = (await this.pool.query<{workspace_id: string; channel_profile_id: string | null; review_set_id: string | null}>(`
      UPDATE editorial_browser_login_attempts SET consumed_at=$3
      WHERE state_hash=$1 AND browser_hash=$2 AND consumed_at IS NULL AND expires_at>$3 AND created_at<=$3
        AND (CASE WHEN $4::uuid IS NULL THEN review_set_id IS NOT NULL
                  ELSE review_set_id IS NULL AND workspace_id=$4 END)
      RETURNING workspace_id, channel_profile_id, review_set_id
    `, [stateHash, browserHash, now, this.workspaceScope?.workspaceId ?? null])).rows[0];
    if (!row) return null;
    if (this.workspaceScope) return this.workspaceScope;
    if (!row.channel_profile_id || !row.review_set_id) return null;
    const editorialScope: EditorialBrowserScope = {
      workspaceId: row.workspace_id,
      channelProfileId: row.channel_profile_id,
      reviewSetId: row.review_set_id,
    };
    return editorialScope;
  }
  private async audit(c:Pick<PoolClient,"query">,binding:EditorialBrowserAuthBinding<Scope>,action:string,session?:EditorialBrowserSession<Scope>):Promise<void>{
    if (this.workspaceScope) {
      const denied = action === "EDITORIAL_BROWSER_LOGIN_DENIED";
      await c.query(`
        INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
        SELECT $1,id,$2,$3,$4,'COCKPIT_BROWSER_AUTH',$5,$6,$7::jsonb FROM workspaces WHERE id=$8
      `, [randomUUID(), denied ? "SYSTEM" : "USER", denied ? "cockpit-browser-auth" : binding.ownerId,
        action.replace("EDITORIAL_", "COCKPIT_"), session?.id ?? binding.scope.workspaceId, randomUUID(),
        JSON.stringify({ownerApprovalReference: binding.approvalReference, expiresAt: session?.expiresAt.toISOString()}),
        binding.scope.workspaceId]);
      return;
    }
    const [workspaceId, channelProfileId, reviewSetId] = this.scopeValues(binding.scope);
    await c.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
      SELECT $1,r.workspace_id,$2,$3,$4,'EDITORIAL_BROWSER_AUTH',$5,$6,$7::jsonb FROM editorial_review_sets r WHERE r.id=$8 AND r.workspace_id=$9 AND r.channel_profile_id=$10`,
      [randomUUID(),action==="EDITORIAL_BROWSER_LOGIN_DENIED"?"SYSTEM":"USER",action==="EDITORIAL_BROWSER_LOGIN_DENIED"?"editorial-browser-auth":binding.ownerId,action,session?.id??reviewSetId,randomUUID(),JSON.stringify({githubUserId:binding.githubUserId,coreOwnerId:binding.ownerId,ownerApprovalReference:binding.approvalReference,reviewSetId:reviewSetId,...(session?{sessionId:session.id,expiresAt:session.expiresAt.toISOString()}:{})}),reviewSetId,workspaceId,channelProfileId]);
  }
  public createSession(s:EditorialBrowserSession<Scope>):Promise<boolean>{
    return this.transaction(async c=>{
      const ownerCheck = this.workspaceScope ? this.workspaceOwnerSql + " FOR SHARE OF w,m,u" : this.ownerSql + " FOR SHARE OF r,c,w,m,u";
      if ((await c.query(ownerCheck, this.values(s.binding).slice(0, 4))).rowCount !== 1) return false;
      await c.query(`INSERT INTO editorial_browser_sessions(id,token_hash,csrf_hash,workspace_id,channel_profile_id,review_set_id,owner_id,github_user_id,approval_reference,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[s.id,s.tokenHash,s.csrfHash,...this.values(s.binding),s.createdAt,s.expiresAt]);
      await this.audit(c,s.binding,"EDITORIAL_BROWSER_LOGIN",s);return true;
    });
  }
  public async findSession(tokenHash:string,binding:EditorialBrowserAuthBinding<Scope>,now:Date):Promise<EditorialBrowserSession<Scope>|null>{
    const row=(await this.pool.query<{id:string;csrf_hash:string;created_at:Date;expires_at:Date}>(`SELECT s.id,s.csrf_hash,s.created_at,s.expires_at FROM editorial_browser_sessions s WHERE s.token_hash=$7 AND s.workspace_id=$1 AND s.channel_profile_id IS NOT DISTINCT FROM $2::uuid AND s.review_set_id IS NOT DISTINCT FROM $3::uuid AND s.owner_id=$4 AND s.github_user_id=$5 AND s.approval_reference=$6 AND s.revoked_at IS NULL AND s.created_at<=$8 AND s.expires_at>$8 AND EXISTS(${this.workspaceScope ? this.workspaceOwnerSql : this.ownerSql})`,[...this.values(binding),tokenHash,now])).rows[0];
    return row?{id:row.id,tokenHash,csrfHash:row.csrf_hash,binding,createdAt:row.created_at,expiresAt:row.expires_at}:null;
  }
  public async revokeSession(tokenHash:string,binding:EditorialBrowserAuthBinding<Scope>,now:Date):Promise<void>{
    await this.transaction(async c=>{
      const result=await c.query<{id:string;csrf_hash:string;created_at:Date;expires_at:Date}>(`UPDATE editorial_browser_sessions SET revoked_at=$8 WHERE token_hash=$7 AND workspace_id=$1 AND channel_profile_id IS NOT DISTINCT FROM $2::uuid AND review_set_id IS NOT DISTINCT FROM $3::uuid AND owner_id=$4 AND github_user_id=$5 AND approval_reference=$6 AND revoked_at IS NULL RETURNING id,csrf_hash,created_at,expires_at`,[...this.values(binding),tokenHash,now]);
      const row=result.rows[0];if(row)await this.audit(c,binding,"EDITORIAL_BROWSER_LOGOUT",{id:row.id,tokenHash,csrfHash:row.csrf_hash,binding,createdAt:row.created_at,expiresAt:row.expires_at});
    });
  }
  public auditDenied(binding:EditorialBrowserAuthBinding<Scope>):Promise<void>{
    // Public callbacks cannot produce unbounded anonymous audit rows. Keep the
    // first 20 sanitized refusals per review/window; no raw request is retained.
    return this.transaction(async c=>{

      const [workspaceId, , reviewSetId] = this.scopeValues(binding.scope);
      const resource = this.workspaceScope ? "COCKPIT_BROWSER_AUTH" : "EDITORIAL_BROWSER_AUTH";
      const deniedAction = this.workspaceScope ? "COCKPIT_BROWSER_LOGIN_DENIED" : "EDITORIAL_BROWSER_LOGIN_DENIED";
      const resourceId = reviewSetId ?? workspaceId;
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [resource + ":denial:" + resourceId]);
      const recent = await c.query<{count: string}>(`
        SELECT count(*) FROM audit_logs
        WHERE resource_type=$1 AND resource_id=$2 AND action=$3 AND created_at > now() - interval '5 minutes'
      `, [resource, resourceId, deniedAction]);
      if(Number(recent.rows[0]!.count)<20)await this.audit(c,binding,"EDITORIAL_BROWSER_LOGIN_DENIED");
    });
  }
}
