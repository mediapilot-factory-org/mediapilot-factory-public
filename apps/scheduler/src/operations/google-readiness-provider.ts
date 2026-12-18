import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { GoogleReadinessBudgetStore } from "@mediapilot/db";
import { GoogleServiceAccountVoiceProvider, officialGoogleVoiceNameByProfileKey } from "@mediapilot/voice-google";
import { GoogleReadinessCheck, type GoogleReadinessTransport } from "./google-readiness-check.js";

export function createGoogleReadinessProviders(
  store: GoogleReadinessBudgetStore,
  config: Readonly<{ credentialsFilePath: string; quotaProjectId?: string }>,
  testTransport?: GoogleReadinessTransport,
) {
  const credentialSnapshotHash = createHash("sha256").update(readFileSync(config.credentialsFilePath)).digest("hex");
  const googleVoice = new GoogleServiceAccountVoiceProvider({
    credentialsFilePath: config.credentialsFilePath,
    ...(config.quotaProjectId === undefined
      ? {}
      : { quotaProjectId: config.quotaProjectId }),
    voiceNameByProfileKey: officialGoogleVoiceNameByProfileKey,
    maximumResponseBytes: 32 * 1_024 * 1_024,
  });
  let readinessTransport: GoogleReadinessTransport | undefined;
  const dispatchReadiness: GoogleReadinessTransport = (input, init) => {
    if (!readinessTransport) throw Error("GOOGLE_READINESS_NOT_READY");
    return readinessTransport(input, init);
  };
  const readinessProvider = new GoogleServiceAccountVoiceProvider({
    credentialsFilePath: config.credentialsFilePath,
    ...(config.quotaProjectId === undefined ? {} : { quotaProjectId: config.quotaProjectId }),
    voiceNameByProfileKey: officialGoogleVoiceNameByProfileKey,
    oauthTransport: dispatchReadiness,
    transport: dispatchReadiness,
  });
  if (createHash("sha256").update(readFileSync(config.credentialsFilePath)).digest("hex") !== credentialSnapshotHash) {
    throw Error("GOOGLE_READINESS_AUTHORITY_CHANGED");
  }
  // Separate provider: readiness transports can never dispatch synthesis or
  // borrow an uncounted refresh from business work. Both startup and /ready
  // receive the same check instance below.
  const googleReadiness = new GoogleReadinessCheck(
    store,
    async () => {
      if (createHash("sha256").update(await readFile(config.credentialsFilePath)).digest("hex") !== credentialSnapshotHash) {
        throw Error("GOOGLE_READINESS_AUTHORITY_CHANGED");
      }
      return createHash("sha256").update(credentialSnapshotHash)
        .update(JSON.stringify({ project: config.quotaProjectId ?? null,
          voices: officialGoogleVoiceNameByProfileKey, authority: "google-readiness-v1" })).digest("hex");
    },
    async (transport) => {
      readinessTransport = transport;
      try { await readinessProvider.checkReadiness(5_000); }
      finally { readinessTransport = undefined; }
    },
    testTransport,
  );

  return { voiceProvider: googleVoice, readiness: googleReadiness };
}
