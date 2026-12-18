import {
  officialFrenchMvpVoiceConfigV1,
} from "@mediapilot/application";

export const officialFrenchBackupVoiceProfileKey =
  "french-backup-v1";

export const officialGoogleMvpVoiceName =
  "fr-FR-Neural2-F";

export const officialGoogleBackupVoiceName =
  "fr-FR-Polyglot-1";

export const officialGoogleVoiceNameByProfileKey:
Readonly<Record<string, string>> = Object.freeze({
  [officialFrenchMvpVoiceConfigV1.profileKey]:
    officialGoogleMvpVoiceName,
  [officialFrenchBackupVoiceProfileKey]:
    officialGoogleBackupVoiceName,
});