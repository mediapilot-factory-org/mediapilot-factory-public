import { randomUUID } from "node:crypto";
import { canonicalizeJsonValue, legalTextHash, type ApprovedGoogleLegalNotice, type GoogleLegalAcceptance, type GoogleLegalGate, type GoogleLegalScope } from "@mediapilot/application";
import type { Pool } from "pg";

export class PostgresGoogleLegalGate implements GoogleLegalGate {
  public constructor(private readonly pool: Pool, public readonly notice: ApprovedGoogleLegalNotice | null) {}
  private proof(scope: GoogleLegalScope): string {
    if (!this.notice) throw new Error("GOOGLE_LEGAL_NOT_APPROVED");
    return legalTextHash(canonicalizeJsonValue({ channelProfileId: scope.channelProfileId,
      privacyVersion:this.notice.privacyVersion, privacyHash:this.notice.privacyHash,
      termsVersion:this.notice.termsVersion, termsHash:this.notice.termsHash,
      ownerApprovalReference:this.notice.ownerApprovalReference, scopes:[...scope.scopes].sort() }));
  }
  public async accept(scope:GoogleLegalScope,acceptance:GoogleLegalAcceptance):Promise<void>{
    const proof=this.proof(scope);
    if(acceptance.accepted!==true || acceptance.privacyVersion!==this.notice!.privacyVersion || acceptance.termsVersion!==this.notice!.termsVersion) throw new Error("GOOGLE_LEGAL_ACCEPTANCE_REQUIRED");
    await this.pool.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
      VALUES($1,$2,'USER',$3,'GOOGLE_LEGAL_ACCEPTED','CHANNEL_PROFILE',$4,$5::jsonb)`,
      [randomUUID(),scope.workspaceId,scope.actorId,scope.channelProfileId,JSON.stringify({proof,privacyVersion:this.notice!.privacyVersion,
        privacyHash:this.notice!.privacyHash,termsVersion:this.notice!.termsVersion,termsHash:this.notice!.termsHash,
        scopes:[...scope.scopes].sort(),ownerApprovalReference:this.notice!.ownerApprovalReference,accepted:true})]);
  }
  public async require(scope:GoogleLegalScope):Promise<void>{
    const proof=this.proof(scope);
    // G03 and its legal audit commit atomically. Their durable timestamps fence
    // old consent; only a later explicit acceptance permits new OAuth.
    const result=await this.pool.query(`SELECT id FROM audit_logs accepted WHERE workspace_id=$1 AND actor_id=$2
      AND resource_type='CHANNEL_PROFILE' AND resource_id=$3 AND action='GOOGLE_LEGAL_ACCEPTED' AND after_summary->>'proof'=$4
      AND NOT EXISTS(SELECT 1 FROM audit_logs withdrawn WHERE withdrawn.workspace_id=accepted.workspace_id
        AND withdrawn.resource_id=accepted.resource_id AND withdrawn.action='GOOGLE_LEGAL_WITHDRAWN' AND withdrawn.created_at>=accepted.created_at)
      AND NOT EXISTS(SELECT 1 FROM youtube_data_erasure_requests withdrawal
        WHERE withdrawal.workspace_id=accepted.workspace_id
          AND withdrawal.channel_profile_id::text=accepted.resource_id
          AND withdrawal.reason='USER_WITHDRAWAL' AND withdrawal.requested_at>=accepted.created_at)
      ORDER BY created_at DESC LIMIT 1`,[scope.workspaceId,scope.actorId,scope.channelProfileId,proof]);
    if(result.rowCount!==1) throw new Error("GOOGLE_LEGAL_ACCEPTANCE_REQUIRED");
  }
  public async withdraw(scope:Omit<GoogleLegalScope,"scopes">&{platformConnectionId:string}):Promise<void>{
    // G03 and legal withdrawal must commit together, including repeated withdrawals.
    // requested_at on the immutable G03 receipt records only the first request.
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT request_youtube_data_erasure($1,$2,$3,$4,'USER_WITHDRAWAL',$5)",
        [scope.workspaceId,scope.channelProfileId,scope.platformConnectionId,scope.actorId,new Date()]);
      await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,after_summary)
        VALUES($1,$2,'USER',$3,'GOOGLE_LEGAL_WITHDRAWN','CHANNEL_PROFILE',$4,$5::jsonb)`,
        [randomUUID(),scope.workspaceId,scope.actorId,scope.channelProfileId,JSON.stringify({platformConnectionId:scope.platformConnectionId,remoteDeletionVerified:false})]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
}
