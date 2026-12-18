export {
  GoogleVoiceProvider,
  googleMaximumInputBytes,
  googleTextToSpeechEndpoint,
  googleVoiceProviderName,
} from "./google-voice-provider.js";

export type {
  GoogleVoiceHttpTransport,
  GoogleVoiceProviderOptions,
} from "./google-voice-provider.js";

export {
  GoogleServiceAccountAccessTokenProvider,
  googleCloudPlatformScope,
  googleOAuthTokenEndpoint,
} from "./google-service-account-access-token.js";

export type {
  GoogleAccessTokenProvider,
  GoogleOAuthHttpTransport,
  GoogleServiceAccountAccessTokenProviderOptions,
} from "./google-service-account-access-token.js";

export {
  GoogleServiceAccountVoiceProvider,
} from "./google-service-account-voice-provider.js";

export type {
  GoogleServiceAccountVoiceProviderOptions,
} from "./google-service-account-voice-provider.js";

export {
  SegmentedGoogleVoiceProvider,
} from "./segmented-google-voice-provider.js";

export {
  officialFrenchBackupVoiceProfileKey,
  officialGoogleBackupVoiceName,
  officialGoogleMvpVoiceName,
  officialGoogleVoiceNameByProfileKey,
} from "./google-voice-config.js";
