import { createHash } from "node:crypto";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";

export const audioMasterGenerationKeyVersion =
  "audio-master-generation-key-v1";
export const productionScopedAudioMasterKeyPrefix = "amg-v2-";

export interface AudioMasterGenerationIdentityInput {
  readonly scriptVersionId: string;
  readonly voiceConfigVersion: string;
  readonly ssmlHash: string;
  readonly productionRunId?: string;
}

export function createAudioMasterGenerationKey(
  input: AudioMasterGenerationIdentityInput,
): string {
  if (
    typeof input.scriptVersionId !== "string" ||
    input.scriptVersionId.trim() === "" ||
    typeof input.voiceConfigVersion !== "string" ||
    input.voiceConfigVersion.trim() === "" ||
    !/^[0-9a-f]{64}$/u.test(input.ssmlHash) ||
    (input.productionRunId !== undefined &&
      (typeof input.productionRunId !== "string" || input.productionRunId.trim() === ""))
  ) {
    throw new Error(
      "Audio Master generation identity is invalid.",
    );
  }

  const canonical = canonicalizeJsonValue({
    version: input.productionRunId === undefined
      ? audioMasterGenerationKeyVersion : "audio-master-generation-key-v2",
    scriptVersionId: input.scriptVersionId,
    voiceConfigVersion: input.voiceConfigVersion,
    ssmlHash: input.ssmlHash,
    ...(input.productionRunId === undefined ? {} : {productionRunId:input.productionRunId}),
  });

  const prefix = input.productionRunId === undefined ? "amg-v1-" : productionScopedAudioMasterKeyPrefix;
  return `${prefix}${createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex")}`;
}
