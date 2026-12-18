import { editorialReviewFailure, editorialReviewHash, editorialReviewUuid, parseEditorialReviewCommand, parseEditorialReviewSet, verifyEditorialReviewHistory,
  type EditorialReviewSet, type EditorialReviewCommand, type EditorialReviewDecision } from "@mediapilot/domain";
export interface EditorialReviewScope { readonly workspaceId: string; readonly channelProfileId: string; readonly reviewSetId: string }
export interface EditorialReviewActor { readonly actorId: string; readonly correlationId: string }
export interface EditorialReviewSnapshot { readonly set: EditorialReviewSet; readonly setHash: string; readonly history: readonly EditorialReviewDecision[]; readonly head: string | null; readonly count: number }
export interface EditorialReviewRepository {
  prepare(set: EditorialReviewSet, actor: EditorialReviewActor): Promise<"CREATED" | "EXISTING">;
  read(scope: EditorialReviewScope): Promise<EditorialReviewSnapshot | null>;
  decide(scope: EditorialReviewScope, command: EditorialReviewCommand, actor: EditorialReviewActor): Promise<EditorialReviewDecision>;
}
export function validateEditorialReviewScope(scope: EditorialReviewScope): void {
  editorialReviewUuid(scope.workspaceId); editorialReviewUuid(scope.channelProfileId); editorialReviewUuid(scope.reviewSetId);
}
export function verifyEditorialReviewSnapshot(scope: EditorialReviewScope, snapshot: EditorialReviewSnapshot): EditorialReviewSnapshot {
  validateEditorialReviewScope(scope);
  const set=parseEditorialReviewSet(snapshot.set);
  if(set.id!==scope.reviewSetId || set.workspaceId!==scope.workspaceId || set.channelProfileId!==scope.channelProfileId) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
  const history=verifyEditorialReviewHistory(set,snapshot.history);
  if(editorialReviewHash(set)!==snapshot.setHash || history.length!==snapshot.count || (history.at(-1)?.hash??null)!==snapshot.head) return editorialReviewFailure("EDITORIAL_REVIEW_INTEGRITY_FAILED");
  return {set,setHash:snapshot.setHash,history,head:snapshot.head,count:snapshot.count};
}
export class EditorialReviewAuthority {
  public constructor(private readonly repository: EditorialReviewRepository) {}
  public prepare(value: unknown, actor: EditorialReviewActor): Promise<"CREATED" | "EXISTING"> {
    return this.repository.prepare(parseEditorialReviewSet(value),actor);
  }
  public async read(scope: EditorialReviewScope): Promise<EditorialReviewSnapshot | null> {
    validateEditorialReviewScope(scope);
    const result=await this.repository.read(scope);
    return result===null?null:verifyEditorialReviewSnapshot(scope,result);
  }
  public decide(scope: EditorialReviewScope, value: unknown, actor: EditorialReviewActor): Promise<EditorialReviewDecision> {
    validateEditorialReviewScope(scope);
    return this.repository.decide(scope,parseEditorialReviewCommand(value),actor);
  }
}
