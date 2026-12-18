import { createHash } from "node:crypto";
import { DomainError, type DomainErrorCode } from "../errors.js";

export interface VarietyEditorialTargetV1 {
  readonly schemaVersion: "variety-editorial-target.v1";
  readonly storyId: string;
  readonly scriptVersionId: string;
  readonly renderPlanContentHash: string;
  readonly varietyReportContentHash: string;
  readonly policyHash: string;
}
export interface EditorialReviewProposal {
  readonly varietyFindingHashes?: readonly string[];
  readonly id: string;
  readonly kind: "RETOUCH" | "JUSTIFICATION";
  readonly title: string;
  readonly detail: string;
  readonly advice: "FAVORABLE" | "REVIEW";
  readonly adviceSource: string;
}
export interface EditorialReviewSet {
  readonly variety?: VarietyEditorialTargetV1;
  readonly id: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly dossierHash: string;
  readonly storyboardHash: string;
  readonly proposals: readonly EditorialReviewProposal[];
}
export interface EditorialReviewCommand {
  readonly commandId: string;
  readonly proposalId: string;
  readonly dossierHash: string;
  readonly storyboardHash: string;
  readonly expectedHead: string | null;
  readonly decision: "ACCEPT" | "CORRECT" | "REJECT";
  readonly reason: string;
}
export interface EditorialReviewDecision extends EditorialReviewCommand {
  readonly reviewSetId: string;
  readonly setHash: string;
  readonly sequence: number;
  readonly actorId: string;
  readonly decidedAt: string;
  readonly hash: string;
}
export function editorialReviewFailure(code: DomainErrorCode = "EDITORIAL_REVIEW_INVALID"): never {
  throw new DomainError(code, "Editorial review authority is invalid.");
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const sha = /^[0-9a-f]{64}$/u;
function text(value: unknown, maximum: number, multiline = false): asserts value is string {
  if (typeof value !== "string" || value.trim() !== value || value.length === 0 || value.length > maximum || (multiline ? /[\u0000-\u0008\u000b-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u).test(value)) editorialReviewFailure();
}
export function editorialReviewUuid(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) return editorialReviewFailure();
  return value;
}
function hash(value: unknown): asserts value is string {
  if (typeof value !== "string" || !sha.test(value)) editorialReviewFailure();
}
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== [...keys].sort().join(",")) return editorialReviewFailure();
  return value as Record<string, unknown>;
}
// Only validated JSON values enter this canonical representation.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) as string;
}
export function editorialReviewHash(value: EditorialReviewSet | Omit<EditorialReviewDecision, "hash">): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}
export function parseEditorialReviewSet(value: unknown): EditorialReviewSet {
  const hasVariety=Boolean(value && typeof value==="object" && "variety" in value);
  const raw=object(value,["id","workspaceId","channelProfileId","dossierHash","storyboardHash","proposals",...(hasVariety?["variety"]:[])]);
  if(hasVariety) {
    const target=object(raw.variety,["schemaVersion","storyId","scriptVersionId","renderPlanContentHash","varietyReportContentHash","policyHash"]);
    if(target.schemaVersion!=="variety-editorial-target.v1") return editorialReviewFailure();
    text(target.storyId,256);text(target.scriptVersionId,256);
    hash(target.renderPlanContentHash);hash(target.varietyReportContentHash);hash(target.policyHash);
  }
  editorialReviewUuid(raw.id); editorialReviewUuid(raw.workspaceId); editorialReviewUuid(raw.channelProfileId);
  hash(raw.dossierHash); hash(raw.storyboardHash);
  if (!Array.isArray(raw.proposals) || raw.proposals.length < 1 || raw.proposals.length > (hasVariety?1000:100)) return editorialReviewFailure();
  const ids=new Set<string>();
  for (const candidate of raw.proposals) {
    const p=object(candidate,["id","kind","title","detail","advice","adviceSource",...(hasVariety?["varietyFindingHashes"]:[])]);
    if(hasVariety) {
      if(p.kind!=="JUSTIFICATION" || !Array.isArray(p.varietyFindingHashes) || p.varietyFindingHashes.length<1 || p.varietyFindingHashes.length>10000 || new Set(p.varietyFindingHashes).size!==p.varietyFindingHashes.length) return editorialReviewFailure();
      for(const finding of p.varietyFindingHashes) hash(finding);
    }
    text(p.id,128); text(p.title,500); text(p.detail,20000,true); text(p.adviceSource,2000);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(p.id) || ids.has(p.id) || (p.kind!=="RETOUCH" && p.kind!=="JUSTIFICATION") || (p.advice!=="FAVORABLE" && p.advice!=="REVIEW")) return editorialReviewFailure();
    ids.add(p.id);
  }
  const copy=JSON.parse(canonical(raw)) as EditorialReviewSet;
  if(copy.variety) Object.freeze(copy.variety);
  copy.proposals.forEach(p=>{if(p.varietyFindingHashes)Object.freeze(p.varietyFindingHashes);Object.freeze(p);}); Object.freeze(copy.proposals);
  return Object.freeze(copy);
}
export function parseEditorialReviewCommand(value: unknown): EditorialReviewCommand {
  const raw=object(value,["commandId","proposalId","dossierHash","storyboardHash","expectedHead","decision","reason"]);
  editorialReviewUuid(raw.commandId); text(raw.proposalId,128); hash(raw.dossierHash); hash(raw.storyboardHash);
  if (raw.expectedHead!==null) hash(raw.expectedHead);
  if (raw.decision!=="ACCEPT" && raw.decision!=="CORRECT" && raw.decision!=="REJECT") return editorialReviewFailure();
  text(raw.reason,10000,true);
  return Object.freeze(JSON.parse(canonical(raw)) as EditorialReviewCommand);
}
function append(set: EditorialReviewSet, previous: readonly EditorialReviewDecision[], command: EditorialReviewCommand, actorId: string, decidedAt: string): EditorialReviewDecision {
  editorialReviewUuid(actorId);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(decidedAt) || !Number.isFinite(Date.parse(decidedAt)) || new Date(decidedAt).toISOString()!==decidedAt) return editorialReviewFailure();
  if (set.dossierHash!==command.dossierHash || set.storyboardHash!==command.storyboardHash || !set.proposals.some(p=>p.id===command.proposalId)) return editorialReviewFailure("EDITORIAL_REVIEW_TARGET_MISMATCH");
  if ((previous.at(-1)?.hash??null)!==command.expectedHead || previous.some(d=>d.commandId===command.commandId)) return editorialReviewFailure("EDITORIAL_REVIEW_CONFLICT");
  const content={...command,reviewSetId:set.id,setHash:editorialReviewHash(set),sequence:previous.length+1,actorId,decidedAt};
  return Object.freeze({...content,hash:editorialReviewHash(content)});
}
export function verifyEditorialReviewHistory(set: EditorialReviewSet, value: unknown): readonly EditorialReviewDecision[] {
  parseEditorialReviewSet(set);
  if (!Array.isArray(value)) return editorialReviewFailure("EDITORIAL_REVIEW_INTEGRITY_FAILED");
  const verified: EditorialReviewDecision[]=[];
  try {
    for (const candidate of value) {
      const raw=object(candidate,["commandId","proposalId","dossierHash","storyboardHash","expectedHead","decision","reason","reviewSetId","setHash","sequence","actorId","decidedAt","hash"]);
      const {reviewSetId:_id,setHash:_setHash,sequence:_seq,actorId,decidedAt,hash:_hash,...command}=raw;
      const expected=append(set,verified,parseEditorialReviewCommand(command),actorId as string,decidedAt as string);
      if (canonical(expected)!==canonical(raw)) return editorialReviewFailure("EDITORIAL_REVIEW_INTEGRITY_FAILED");
      verified.push(expected);
    }
  } catch { return editorialReviewFailure("EDITORIAL_REVIEW_INTEGRITY_FAILED"); }
  return Object.freeze(verified);
}
export function createEditorialReviewDecision(set: EditorialReviewSet, previous: readonly EditorialReviewDecision[], command: EditorialReviewCommand, actorId: string, decidedAt: string): EditorialReviewDecision {
  return append(parseEditorialReviewSet(set),verifyEditorialReviewHistory(set,previous),parseEditorialReviewCommand(command),actorId,decidedAt);
}
