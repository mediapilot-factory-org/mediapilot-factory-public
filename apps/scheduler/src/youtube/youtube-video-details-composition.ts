import {PostgresYoutubeAuthorizedDataAccess} from "@mediapilot/db";
import { createConfiguredYoutubeQuotaMeter } from "@mediapilot/db";
import type { YoutubeQuotaMeter } from "@mediapilot/application";
import { YoutubeAccessTokenCipher, YoutubeVideoDetails, type ProductionObjectStorage, type YoutubeAccessTokenKeyRingConfig } from "@mediapilot/application";
import { PostgresYoutubeAccessTokenEnvelopeReader, PostgresYoutubeVideoDetailsAuthorityReader, PostgresYoutubeVideoDetailsStore } from "@mediapilot/db";
import { GoogleYoutubeVideoDetailsProvider } from "./google-youtube-video-details-provider.js";
import { ProductionSelectedThumbnailPng } from "./production-selected-thumbnail-png.js";

/** Callable seam only: #307 must separately authorize a new S11 workflow and any real mutation. */
export function createYoutubeVideoDetails(input: Readonly<{
  pool: ConstructorParameters<typeof PostgresYoutubeVideoDetailsStore>[0];
  storage: ProductionObjectStorage;
  tokenKeyRing: YoutubeAccessTokenKeyRingConfig;
  fontPath: string;
  fetchImplementation?: typeof fetch;
  quotaMeter?: YoutubeQuotaMeter;
}>): YoutubeVideoDetails {
  const authorizedData=new PostgresYoutubeAuthorizedDataAccess(input.pool);
  const quotaMeter=input.quotaMeter??createConfiguredYoutubeQuotaMeter(input.pool);
  return new YoutubeVideoDetails(
    new PostgresYoutubeVideoDetailsAuthorityReader(input.pool),
    new PostgresYoutubeVideoDetailsStore(input.pool),
    new PostgresYoutubeAccessTokenEnvelopeReader(input.pool, true),
    new YoutubeAccessTokenCipher(input.tokenKeyRing),
    new ProductionSelectedThumbnailPng(input.storage, { fontPath: input.fontPath }),
    new GoogleYoutubeVideoDetailsProvider(input.fetchImplementation,quotaMeter,authorizedData),
  );
}
