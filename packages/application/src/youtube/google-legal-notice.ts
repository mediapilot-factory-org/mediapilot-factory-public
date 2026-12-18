import { createHash } from "node:crypto";

export interface ApprovedGoogleLegalNotice {
  readonly privacyVersion: string;
  readonly privacyText: string;
  readonly privacyHash: string;
  readonly termsVersion: string;
  readonly termsText: string;
  readonly termsHash: string;
  readonly ownerApprovalReference: string;
}
export interface GoogleLegalScope {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly actorId: string;
  readonly scopes: readonly string[];
}
export interface GoogleLegalAcceptance {
  readonly accepted: true;
  readonly privacyVersion: string;
  readonly termsVersion: string;
}
export interface GoogleLegalGate {
  readonly notice: ApprovedGoogleLegalNotice | null;
  accept(scope: GoogleLegalScope, acceptance: GoogleLegalAcceptance): Promise<void>;
  require(scope: GoogleLegalScope): Promise<void>;
  withdraw(scope: Omit<GoogleLegalScope, "scopes"> & { readonly platformConnectionId: string }): Promise<void>;
}
export function legalTextHash(text: string): string { return createHash("sha256").update(text,"utf8").digest("hex"); }
export function parseApprovedGoogleLegalNotice(value: unknown): ApprovedGoogleLegalNotice {
  const keys = ["privacyVersion","privacyText","privacyHash","termsVersion","termsText","termsHash","ownerApprovalReference"];
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== keys.sort().join(",")) throw new Error("GOOGLE_LEGAL_NOTICE_INVALID");
  const data = value as Record<string,unknown>;
  for (const key of keys) if(typeof data[key]!=="string" || (data[key] as string).trim()==="" || (data[key] as string).length>100_000) throw new Error("GOOGLE_LEGAL_NOTICE_INVALID");
  if(!/^[A-Za-z0-9._-]{1,128}$/.test(data.privacyVersion as string)||!/^[A-Za-z0-9._-]{1,128}$/.test(data.termsVersion as string)) throw new Error("GOOGLE_LEGAL_NOTICE_INVALID");
  if(data.privacyHash!==legalTextHash(data.privacyText as string)||data.termsHash!==legalTextHash(data.termsText as string)) throw new Error("GOOGLE_LEGAL_NOTICE_INVALID");
  return Object.freeze({...data}) as unknown as ApprovedGoogleLegalNotice;
}
