import {createYoutubeAuthorizedDataMaintenance} from "./youtube-authorized-data-maintenance.js";
import {PostgresYoutubeAuthorizedDataAccess} from "@mediapilot/db";
import { createConfiguredYoutubeQuotaMeter } from "@mediapilot/db";
import type { YoutubeQuotaMeter } from "@mediapilot/application";
import {
  CollectYoutubeAnalytics, YoutubeAccessTokenCipher, YOUTUBE_ANALYTICS_REQUIRED_SCOPES,
  type YoutubeAccessTokenKeyRingConfig,
} from "@mediapilot/application";
import { PostgresYoutubeAnalyticsStore, PostgresYoutubeAccessTokenEnvelopeReader } from "@mediapilot/db";
import { GoogleYoutubeAnalytics } from "./google-youtube-analytics.js";
import { YoutubeAnalyticsDailyJob, type YoutubeAnalyticsDailyOptions } from "./youtube-analytics-daily-job.js";

/** Callable seam only: no timer, queue registration, consent, refresh or provider request on construction. */
export function createYoutubeAnalyticsDailyJob(input:Readonly<{
  pool:ConstructorParameters<typeof PostgresYoutubeAnalyticsStore>[0];tokenKeyRing:YoutubeAccessTokenKeyRingConfig;
  options:YoutubeAnalyticsDailyOptions;fetchImplementation?:typeof fetch;quotaMeter?:YoutubeQuotaMeter;
}>):YoutubeAnalyticsDailyJob {
  const authorizedData=new PostgresYoutubeAuthorizedDataAccess(input.pool);
  const quotaMeter=input.quotaMeter??createConfiguredYoutubeQuotaMeter(input.pool);
  const store=new PostgresYoutubeAnalyticsStore(input.pool);
  const collector=new CollectYoutubeAnalytics(store,
    new PostgresYoutubeAccessTokenEnvelopeReader(input.pool,false,YOUTUBE_ANALYTICS_REQUIRED_SCOPES),
    new YoutubeAccessTokenCipher(input.tokenKeyRing),new GoogleYoutubeAnalytics(input.fetchImplementation,quotaMeter,authorizedData));
  const maintain=createYoutubeAuthorizedDataMaintenance({...input,...(quotaMeter===undefined?{}:{quotaMeter})});
  return new YoutubeAnalyticsDailyJob(store,collector,input.options,undefined,undefined,maintain);
}
