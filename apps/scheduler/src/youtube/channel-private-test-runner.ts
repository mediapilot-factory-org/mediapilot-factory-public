import { setTimeout as sleep } from "node:timers/promises";

import {
  channelPrivateFixtureMedia,
  ExecuteChannelPrivateTest,
  YoutubeAccessTokenCipher,
  type YoutubeAccessTokenKeyRingConfig,
  type YoutubeAuthorizedDataAccess,
} from "@mediapilot/application";
import {
  createConfiguredYoutubeQuotaMeter,
  PostgresChannelPrivateTestRepository,
  PostgresYoutubeAccessTokenEnvelopeReader,
  PostgresYoutubeAuthorizedDataAccess,
} from "@mediapilot/db";

import { GoogleYoutubePrivateVideoVerifier } from "./google-youtube-private-video-verifier.js";
import { GoogleYoutubeResumableUploadProvider } from "./google-youtube-resumable-upload-provider.js";

type Pool = ConstructorParameters<typeof PostgresChannelPrivateTestRepository>[0];

export function createChannelPrivateTestRunner(pool: Pool, keyRing: YoutubeAccessTokenKeyRingConfig): ExecuteChannelPrivateTest {
  const repository = new PostgresChannelPrivateTestRepository(pool);
  const credentials = new PostgresYoutubeAccessTokenEnvelopeReader(pool, true);
  const cipher = new YoutubeAccessTokenCipher(keyRing);
  const meter = createConfiguredYoutubeQuotaMeter(pool);
  const dataAccess = new PostgresYoutubeAuthorizedDataAccess(pool);
  const authorized: YoutubeAuthorizedDataAccess = {
    withAccess: (scope, operation, providerOperation) => dataAccess.withPrivateTestAccess(scope, operation, providerOperation),
  };
  return new ExecuteChannelPrivateTest({
    repository,
    media: channelPrivateFixtureMedia(),
    readToken: async (target) => {
      const row = await credentials.findActive({
        workspaceId: target.workspaceId,
        expectedExternalChannelId: target.externalChannelId,
        platformConnectionId: target.platformConnectionId,
        occurredAt: new Date(),
      });
      return row === null ? null : cipher.decrypt(row.encryptedAccessToken);
    },
    upload: new GoogleYoutubeResumableUploadProvider(undefined, meter, authorized),
    verifier: new GoogleYoutubePrivateVideoVerifier(undefined, meter, authorized),
  });
}

export async function runChannelPrivateTests(executor: ExecuteChannelPrivateTest, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      await executor.runOnce(signal);
    } catch {
      console.error(JSON.stringify({ level: "error", message: "S12 private test persistence could not be completed." }));
    }
    await sleep(15_000, undefined, { signal }).catch((error: unknown) => {
      if (!signal.aborted) throw error;
    });
  }
}
