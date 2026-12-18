import { randomUUID } from "node:crypto";
import { createEditorialReviewDecision, editorialReviewFailure, editorialReviewHash, parseEditorialReviewSet,
  type VarietyEditorialReviewV1, type EditorialReviewSet, type EditorialReviewCommand, type EditorialReviewDecision } from "@mediapilot/domain";
import { validateEditorialReviewScope, verifyEditorialReviewSnapshot,
  type EditorialReviewRepository, type EditorialReviewScope, type EditorialReviewActor, type EditorialReviewSnapshot } from "@mediapilot/application";
import type { Pool, PoolClient } from "pg";

export class PostgresEditorialReviewRepository implements EditorialReviewRepository {
  public constructor(private readonly pool: Pool) {}
  private async transaction<T>(work: (client: PoolClient)=>Promise<T>): Promise<T> {
    const client=await this.pool.connect();
    try {await client.query("BEGIN");const result=await work(client);await client.query("COMMIT");return result;}
    catch(error){await client.query("ROLLBACK");if(error && typeof error==="object" && "code" in error && error.code==="23505") return editorialReviewFailure("EDITORIAL_REVIEW_CONFLICT");throw error;} finally {client.release();}
  }
  private async authorize(client: PoolClient, scope: Pick<EditorialReviewScope,"workspaceId"|"channelProfileId">, actor: EditorialReviewActor): Promise<void> {
    const result=await client.query(`SELECT channel.id FROM channel_profiles channel
      JOIN workspaces workspace ON workspace.id=channel.workspace_id
      JOIN workspace_memberships membership ON membership.workspace_id=workspace.id
      JOIN users actor ON actor.id=membership.user_id
      WHERE workspace.id=$1 AND channel.id=$2 AND actor.id=$3 AND membership.role='OWNER'
      AND actor.status='ACTIVE' AND workspace.status='ACTIVE' AND channel.status NOT IN ('BLOCKED','ARCHIVED')
      FOR UPDATE OF channel FOR SHARE OF membership,workspace,actor`,[scope.workspaceId,scope.channelProfileId,actor.actorId]);
    if(result.rowCount!==1) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
  }
  private async audit(client: PoolClient, set: EditorialReviewSet, actor: EditorialReviewActor, action: string, summary: object): Promise<void> {
    await client.query(`INSERT INTO audit_logs(id,workspace_id,actor_type,actor_id,action,resource_type,resource_id,correlation_id,after_summary)
      VALUES($1,$2,'USER',$3,$4,'EDITORIAL_REVIEW_SET',$5,$6,$7::jsonb)`,[randomUUID(),set.workspaceId,actor.actorId,action,set.id,actor.correlationId,JSON.stringify(summary)]);
  }
  public async prepare(input: EditorialReviewSet, actor: EditorialReviewActor): Promise<"CREATED"|"EXISTING"> {
    const set=parseEditorialReviewSet(input),setHash=editorialReviewHash(set);
    return this.transaction(async client=>{
      await this.authorize(client,set,actor);
      const previous=(await client.query<{content_hash:string;prepared_by:string}>("SELECT content_hash,prepared_by FROM editorial_review_sets WHERE id=$1",[set.id])).rows[0];
      if(previous){
        if(previous.content_hash!==setHash || previous.prepared_by!==actor.actorId) return editorialReviewFailure("EDITORIAL_REVIEW_CONFLICT");
        const snapshot=await this.readWithClient(client,{workspaceId:set.workspaceId,channelProfileId:set.channelProfileId,reviewSetId:set.id});
        if(!snapshot) return editorialReviewFailure("EDITORIAL_REVIEW_INTEGRITY_FAILED");
        return "EXISTING";
      }
      await client.query(`INSERT INTO editorial_review_sets(id,workspace_id,channel_profile_id,review_set,content_hash,prepared_by) VALUES($1,$2,$3,$4::jsonb,$5,$6)`,[set.id,set.workspaceId,set.channelProfileId,JSON.stringify(set),setHash,actor.actorId]);
      await client.query("INSERT INTO editorial_review_heads(review_set_id) VALUES($1)",[set.id]);
      await this.audit(client,set,actor,"EDITORIAL_REVIEW_PREPARED",{setHash,validationStatus:"PENDING_REVIEW",executionStarted:false});
      return "CREATED";
    });
  }
  public async readWithClient(client: Pick<PoolClient,"query">, scope: EditorialReviewScope): Promise<EditorialReviewSnapshot|null> {
    validateEditorialReviewScope(scope);
    const row=(await client.query<{review_set:EditorialReviewSet;content_hash:string;head_hash:string|null;decision_count:number;history:EditorialReviewDecision[];metadata_valid:boolean}>(`SELECT s.review_set,s.content_hash,h.head_hash,h.decision_count,
      COALESCE((SELECT jsonb_agg(d.decision ORDER BY d.sequence) FROM editorial_review_decisions d WHERE d.review_set_id=s.id),'[]'::jsonb) AS history,
      NOT EXISTS(SELECT 1 FROM editorial_review_decisions d WHERE d.review_set_id=s.id AND
        (d.workspace_id<>s.workspace_id OR d.command_id::text IS DISTINCT FROM d.decision->>'commandId'
        OR d.sequence IS DISTINCT FROM (d.decision->>'sequence')::integer OR d.hash IS DISTINCT FROM d.decision->>'hash'
        OR d.actor_id::text IS DISTINCT FROM d.decision->>'actorId' OR d.decided_at IS DISTINCT FROM (d.decision->>'decidedAt')::timestamptz)) AS metadata_valid
      FROM editorial_review_sets s LEFT JOIN editorial_review_heads h ON h.review_set_id=s.id
      WHERE s.id=$1 AND s.workspace_id=$2 AND s.channel_profile_id=$3`,[scope.reviewSetId,scope.workspaceId,scope.channelProfileId])).rows[0];
    if(!row) return null;
    if(row.metadata_valid!==true) return editorialReviewFailure("EDITORIAL_REVIEW_INTEGRITY_FAILED");
    return verifyEditorialReviewSnapshot(scope,{set:row.review_set,setHash:row.content_hash,history:row.history,head:row.head_hash,count:row.decision_count});
  }
  public read(scope: EditorialReviewScope): Promise<EditorialReviewSnapshot|null> {return this.readWithClient(this.pool,scope);}
  public async decide(scope: EditorialReviewScope, command: EditorialReviewCommand, actor: EditorialReviewActor): Promise<EditorialReviewDecision> {
    return this.transaction(async client=>{
      await this.authorize(client,scope,actor);
      const snapshot=await this.readWithClient(client,scope);
      if(!snapshot) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
      const replay=snapshot.history.find(d=>d.commandId===command.commandId);
      if(replay){
        const {reviewSetId:_id,setHash:_setHash,sequence:_sequence,actorId,decidedAt:_date,hash:_hash,...original}=replay;
        if(actorId!==actor.actorId || JSON.stringify(Object.entries(original).sort())!==JSON.stringify(Object.entries(command).sort())) return editorialReviewFailure("EDITORIAL_REVIEW_CONFLICT");
        return replay;
      }
      // Command UUIDs are global; reuse on another set must fail without another audit.
      if((await client.query("SELECT command_id FROM editorial_review_decisions WHERE command_id=$1",[command.commandId])).rowCount!==0) return editorialReviewFailure("EDITORIAL_REVIEW_CONFLICT");
      const now=(await client.query<{now:Date}>("SELECT clock_timestamp() AS now")).rows[0]!.now;
      const decision=createEditorialReviewDecision(snapshot.set,snapshot.history,command,actor.actorId,now.toISOString());
      await client.query(`INSERT INTO editorial_review_decisions(command_id,review_set_id,workspace_id,sequence,decision,hash,actor_id,decided_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8)`,[decision.commandId,scope.reviewSetId,scope.workspaceId,decision.sequence,JSON.stringify(decision),decision.hash,actor.actorId,decision.decidedAt]);
      await client.query("UPDATE editorial_review_heads SET head_hash=$2,decision_count=$3 WHERE review_set_id=$1",[scope.reviewSetId,decision.hash,decision.sequence]);
      await this.audit(client,snapshot.set,actor,"EDITORIAL_REVIEW_DECIDED",{commandId:decision.commandId,proposalId:decision.proposalId,decision:decision.decision,hash:decision.hash,previousHash:decision.expectedHead});
      return decision;
    });
  }
}

/** A current durable head anchors the full individually hashed review chain. */
export async function assertDurableVarietyReview(client:PoolClient,review:VarietyEditorialReviewV1):Promise<void> {
 const result=await client.query(`SELECT s.content_hash,h.head_hash,h.decision_count
   FROM editorial_review_sets s JOIN editorial_review_heads h ON h.review_set_id=s.id
   WHERE s.id=$1 AND s.workspace_id=$2 AND s.channel_profile_id=$3 FOR SHARE OF h`,[review.set.id,review.set.workspaceId,review.set.channelProfileId]);
 const row=result.rows[0];
 if(result.rowCount!==1 || row.content_hash!==editorialReviewHash(review.set) || row.head_hash!==review.history.at(-1)?.hash || row.decision_count!==review.history.length) return editorialReviewFailure("EDITORIAL_REVIEW_CONFLICT");
}
