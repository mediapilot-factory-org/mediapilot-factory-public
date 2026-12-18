import { createHash } from "node:crypto";

export type GoldenLiveIdentityKind =
  | "STORY"
  | "SOURCE"
  | "SOURCE_ITEM"
  | "FACT"
  | "CORRELATION";

const goldenLiveIdentityNamespace =
  "mediapilot-factory:golden-corpus-live:sha256:v1";

export function createGoldenLiveUuid(
  kind: GoldenLiveIdentityKind,
  components: readonly string[],
): string {
  if (components.length === 0) {
    throw new Error(
      "Golden live identity requires at least one component.",
    );
  }

  const normalized = [kind, ...components].map(
    (component) => {
      const value = component.trim();

      if (value === "") {
        throw new Error(
          "Golden live identity components must be non-blank.",
        );
      }

      return value;
    },
  );

  const digest = createHash("sha256")
    .update(goldenLiveIdentityNamespace, "utf8")
    .update("\0", "utf8")
    .update(JSON.stringify(normalized), "utf8")
    .digest();

  const versionByte = digest[6];
  const variantByte = digest[8];

  if (
    versionByte === undefined ||
    variantByte === undefined
  ) {
    throw new Error(
      "Unable to derive a deterministic Golden live UUID.",
    );
  }

  digest[6] = (versionByte & 0x0f) | 0x80;
  digest[8] = (variantByte & 0x3f) | 0x80;

  const hexadecimal =
    digest.subarray(0, 16).toString("hex");

  return [
    hexadecimal.slice(0, 8),
    hexadecimal.slice(8, 12),
    hexadecimal.slice(12, 16),
    hexadecimal.slice(16, 20),
    hexadecimal.slice(20, 32),
  ].join("-");
}
