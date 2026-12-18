import type { EncryptedYoutubeResumableSessionUriV1 } from "./youtube-resumable-session-uri.js";

export type YoutubeResumableUploadSessionStatus =
  | "RESERVED"
  | "ACTIVE"
  | "RESULT_UNKNOWN"
  | "COMPLETED"
  | "EXPIRED"
  | "FAILED";

export interface YoutubeResumableUploadSession {
  readonly id: string;
  readonly stepRunId: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly artifactId: string;
  readonly platformConnectionId: string;
  readonly objectKey: string;
  readonly artifactSha256: string;
  readonly totalBytes: number;
  readonly uploadMetadataHash?: string | null;
  readonly encryptedSessionUri: EncryptedYoutubeResumableSessionUriV1 | null;
  readonly nextByteOffset: number;
  readonly status: YoutubeResumableUploadSessionStatus;
  readonly externalVideoId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly terminalAt: Date | null;
  readonly version: number;
}

export interface ReserveYoutubeResumableUploadSessionInput {
  readonly stepRunId: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly artifactId: string;
  readonly platformConnectionId: string;
  readonly objectKey: string;
  readonly artifactSha256: string;
  readonly totalBytes: number;
  readonly uploadMetadataHash?: string | null;
  readonly occurredAt: Date;
}

export interface YoutubeResumableUploadSessionRepository {
  reserve(input: ReserveYoutubeResumableUploadSessionInput): Promise<Readonly<{
    outcome: "CREATED" | "EXISTING";
    session: YoutubeResumableUploadSession;
  }>>;
  findByStepRun(input: Readonly<{
    workspaceId: string;
    stepRunId: string;
  }>): Promise<YoutubeResumableUploadSession | null>;
  activate(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    encryptedSessionUri: EncryptedYoutubeResumableSessionUriV1;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession>;
  confirmOffset(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    nextByteOffset: number;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession>;
  claimUndispatchedInitialization?(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession | null>;
  markResultUnknown(input: Readonly<{
    g03BlockedBeforeDispatch?: true;
    sessionId: string;
    expectedVersion: number;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession>;
  complete(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    externalVideoId: string;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession>;
  expire(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession>;
  fail(input: Readonly<{
    sessionId: string;
    expectedVersion: number;
    occurredAt: Date;
  }>): Promise<YoutubeResumableUploadSession>;
}
