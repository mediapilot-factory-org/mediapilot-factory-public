import {PostgresYoutubeAuthorizedDataAccess} from "@mediapilot/db";
import { createConfiguredYoutubeQuotaMeter } from "@mediapilot/db";
import type { YoutubeQuotaMeter } from "@mediapilot/application";
import {
  ProductionVideoMasterStorage,
  YoutubeAccessTokenCipher,
  YoutubePrivateResumableUpload,
  YoutubePublicationReconciliation,
  YoutubeResumableSessionUriCipher,
  type ProductionObjectStorage,
  type YoutubeAccessTokenKeyRingConfig,
} from "@mediapilot/application";
import {
  PostgresYoutubeAccessTokenEnvelopeReader,
  PostgresPublicationAttemptStore,
  PostgresYoutubePublicationAuthorityReader,
  PostgresYoutubePrivateUploadAuthorityReader,
  PostgresYoutubeResumableUploadSessionRepository,
} from "@mediapilot/db";

import { GoogleYoutubePrivateVideoVerifier } from "./google-youtube-private-video-verifier.js";
import { GoogleYoutubeResumableUploadProvider } from "./google-youtube-resumable-upload-provider.js";
import { ProductionVideoMasterUploadMediaStorage } from "./production-video-master-upload-media.js";

type DatabasePool = ConstructorParameters<
  typeof PostgresYoutubeResumableUploadSessionRepository
>[0];

export interface CreateYoutubePrivateResumableUploadInput {
  readonly pool: DatabasePool;
  readonly storage: ProductionObjectStorage;
  readonly tokenKeyRing: YoutubeAccessTokenKeyRingConfig;
  readonly temporaryRoot?: string;
  readonly fetchImplementation?: typeof fetch;
  readonly quotaMeter?: YoutubeQuotaMeter;
}

/**
 * Builds the S11-005 reconciled upload use case without registering a worker or activating a queue.
 * Access tokens and resumable-session URIs deliberately share the configured
 * keyring while retaining distinct authenticated-envelope schemas.
 */
export function createYoutubePrivateResumableUpload(
  input: CreateYoutubePrivateResumableUploadInput,
): YoutubePublicationReconciliation {
  const authorizedData=new PostgresYoutubeAuthorizedDataAccess(input.pool);
  const quotaMeter=input.quotaMeter??createConfiguredYoutubeQuotaMeter(input.pool);
  const videoMasterStorage = new ProductionVideoMasterStorage(input.storage, {
    ...(input.temporaryRoot === undefined
      ? {}
      : { temporaryRoot: input.temporaryRoot }),
  });
  const transport = new YoutubePrivateResumableUpload(
    new PostgresYoutubePrivateUploadAuthorityReader(input.pool),
    new PostgresYoutubeAccessTokenEnvelopeReader(input.pool),
    new YoutubeAccessTokenCipher(input.tokenKeyRing),
    new YoutubeResumableSessionUriCipher(input.tokenKeyRing),
    new PostgresYoutubeResumableUploadSessionRepository(input.pool),
    new GoogleYoutubeResumableUploadProvider(input.fetchImplementation,quotaMeter,authorizedData),
    new ProductionVideoMasterUploadMediaStorage(videoMasterStorage),
  );
  return new YoutubePublicationReconciliation(
    new PostgresYoutubePublicationAuthorityReader(input.pool),
    new PostgresPublicationAttemptStore(input.pool),
    transport,
    new PostgresYoutubeAccessTokenEnvelopeReader(input.pool),
    new YoutubeAccessTokenCipher(input.tokenKeyRing),
    new GoogleYoutubePrivateVideoVerifier(input.fetchImplementation,quotaMeter,authorizedData),
  );
}
