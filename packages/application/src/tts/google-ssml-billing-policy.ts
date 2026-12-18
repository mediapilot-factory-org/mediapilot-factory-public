import { createHash } from "node:crypto";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";

export const ttsBillingPolicyInvalidCode =
  "TTS_BILLING_POLICY_INVALID";

export interface GoogleSsmlBillingPolicyV1 {
  readonly id: string;
  readonly version: 1;
  readonly provider: "GOOGLE";
  readonly billingFamily: "NEURAL2";
  readonly unit: "CHARACTER";
  readonly unicodeCounting: "UNICODE_CODE_POINTS";
  readonly markExclusion: "COMPLETE_MARK_ELEMENTS";
  readonly provenance: string;
  readonly contentHash: string;
}

export interface TtsBillingCharacterCount {
  readonly inputCharacters: number;
  readonly billableCharacters: number;
  readonly excludedMarkCharacters: number;
  readonly countingPolicyVersion: string;
  readonly countingPolicyHash: string;
}

export class TtsBillingPolicyError extends Error {
  public readonly code = ttsBillingPolicyInvalidCode;

  public constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TtsBillingPolicyError";
  }
}

type UnhashedGoogleSsmlBillingPolicyV1 = Omit<
  GoogleSsmlBillingPolicyV1,
  "contentHash"
>;

function invalid(message: string): never {
  throw new TtsBillingPolicyError(message);
}

function nonBlank(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    return invalid(`${name} must not be blank`);
  }

  return value.trim();
}

function policyPayload(
  policy: UnhashedGoogleSsmlBillingPolicyV1,
): UnhashedGoogleSsmlBillingPolicyV1 {
  if (policy.version !== 1) {
    return invalid("Google SSML billing policy version must be 1");
  }
  if (policy.provider !== "GOOGLE") {
    return invalid("Google SSML billing policy provider must be GOOGLE");
  }
  if (policy.billingFamily !== "NEURAL2") {
    return invalid("Google SSML billing policy billingFamily must be NEURAL2");
  }
  if (policy.unit !== "CHARACTER") {
    return invalid("Google SSML billing policy unit must be CHARACTER");
  }
  if (policy.unicodeCounting !== "UNICODE_CODE_POINTS") {
    return invalid("Google SSML billing policy must count Unicode code points");
  }
  if (policy.markExclusion !== "COMPLETE_MARK_ELEMENTS") {
    return invalid("Google SSML billing policy must exclude complete mark elements");
  }

  return Object.freeze({
    id: nonBlank("id", policy.id),
    version: 1,
    provider: "GOOGLE",
    billingFamily: "NEURAL2",
    unit: "CHARACTER",
    unicodeCounting: "UNICODE_CODE_POINTS",
    markExclusion: "COMPLETE_MARK_ELEMENTS",
    provenance: nonBlank("provenance", policy.provenance),
  });
}

function hashPolicy(
  policy: UnhashedGoogleSsmlBillingPolicyV1,
): string {
  return createHash("sha256")
    .update(canonicalizeJsonValue(policy), "utf8")
    .digest("hex");
}

export function publishGoogleSsmlBillingPolicyV1(
  input: UnhashedGoogleSsmlBillingPolicyV1,
): GoogleSsmlBillingPolicyV1 {
  const policy = policyPayload(input);

  return Object.freeze({
    ...policy,
    contentHash: hashPolicy(policy),
  });
}

export function assertGoogleSsmlBillingPolicyV1(
  value: unknown,
): GoogleSsmlBillingPolicyV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return invalid("Google SSML billing policy must be an object");
  }

  const candidate = value as Readonly<Record<string, unknown>>;
  const expectedKeys = [
    "billingFamily",
    "contentHash",
    "id",
    "markExclusion",
    "provenance",
    "provider",
    "unicodeCounting",
    "unit",
    "version",
  ];
  const keys = Object.keys(candidate).sort();

  if (
    keys.length !== expectedKeys.length ||
    keys.some((key, index) => key !== expectedKeys[index])
  ) {
    return invalid("Google SSML billing policy contains unsupported fields");
  }

  const policy = policyPayload({
    id: candidate["id"] as string,
    version: candidate["version"] as 1,
    provider: candidate["provider"] as "GOOGLE",
    billingFamily: candidate["billingFamily"] as "NEURAL2",
    unit: candidate["unit"] as "CHARACTER",
    unicodeCounting:
      candidate["unicodeCounting"] as "UNICODE_CODE_POINTS",
    markExclusion:
      candidate["markExclusion"] as "COMPLETE_MARK_ELEMENTS",
    provenance: candidate["provenance"] as string,
  });
  const contentHash = nonBlank("contentHash", candidate["contentHash"]);

  if (!/^[0-9a-f]{64}$/u.test(contentHash)) {
    return invalid("contentHash must be a SHA-256 hex digest");
  }
  if (contentHash !== hashPolicy(policy)) {
    return invalid("contentHash does not match the canonical policy");
  }

  return Object.freeze({ ...policy, contentHash });
}

function isWhitespace(value: string): boolean {
  return /\s/u.test(value);
}

function isXmlNameStart(value: string): boolean {
  return /[A-Za-z_:]/u.test(value);
}

function isXmlNameCharacter(value: string): boolean {
  return /[A-Za-z0-9_.:-]/u.test(value);
}

function markupEnd(
  ssml: string,
  start: number,
): number | null {
  let position = start + 1;

  while (position < ssml.length) {
    const character = ssml[position];
    if (character === "\"" || character === "'") {
      const quote = character;
      position += 1;
      while (
        position < ssml.length &&
        ssml[position] !== quote
      ) {
        position += 1;
      }
      if (position === ssml.length) {
        return null;
      }
    } else if (character === ">") {
      return position + 1;
    }
    position += 1;
  }

  return null;
}

function literalEnd(
  ssml: string,
  start: number,
  opening: string,
  closing: string,
): number {
  const end = ssml.indexOf(closing, start + opening.length);
  return end === -1 ? ssml.length : end + closing.length;
}

function completeMarkElementEnd(
  ssml: string,
  start: number,
  end: number,
): number | null {
  if (!ssml.startsWith("<mark", start)) {
    return null;
  }

  let position = start + "<mark".length;
  const first = ssml[position];
  if (first === undefined || (!isWhitespace(first) && first !== "/")) {
    return null;
  }

  while (position < end) {
    while (isWhitespace(ssml[position] ?? "")) {
      position += 1;
    }
    if (
      ssml[position] === "/" &&
      ssml[position + 1] === ">" &&
      position + 2 === end
    ) {
      return end;
    }

    const attributeStart = position;
    if (!isXmlNameStart(ssml[position] ?? "")) {
      return null;
    }
    position += 1;
    while (position < end && isXmlNameCharacter(ssml[position] ?? "")) {
      position += 1;
    }
    if (position === attributeStart) {
      return null;
    }

    while (isWhitespace(ssml[position] ?? "")) {
      position += 1;
    }
    if (ssml[position] !== "=") {
      return null;
    }
    position += 1;
    while (isWhitespace(ssml[position] ?? "")) {
      position += 1;
    }

    const quote = ssml[position];
    if (quote !== "\"" && quote !== "'") {
      return null;
    }
    position += 1;
    while (position < end && ssml[position] !== quote) {
      position += 1;
    }
    if (position === end) {
      return null;
    }
    position += 1;
  }

  return null;
}

export function countGoogleSsmlBillableCharacters(
  ssml: string,
  policy: GoogleSsmlBillingPolicyV1 =
    officialGoogleNeural2SsmlBillingPolicyV1,
): TtsBillingCharacterCount {
  const activePolicy = assertGoogleSsmlBillingPolicyV1(policy);
  const inputCharacters = [...ssml].length;
  let excludedMarkCharacters = 0;

  for (let index = 0; index < ssml.length;) {
    if (ssml[index] !== "<") {
      index += 1;
      continue;
    }

    if (ssml.startsWith("<!--", index)) {
      index = literalEnd(ssml, index, "<!--", "-->");
      continue;
    }
    if (ssml.startsWith("<![CDATA[", index)) {
      index = literalEnd(ssml, index, "<![CDATA[", "]]>");
      continue;
    }
    if (ssml.startsWith("<?", index)) {
      index = literalEnd(ssml, index, "<?", "?>");
      continue;
    }

    const end = markupEnd(ssml, index);
    if (end === null) {
      break;
    }
    const markEnd = completeMarkElementEnd(ssml, index, end);
    if (markEnd !== null) {
      excludedMarkCharacters += [
        ...ssml.slice(index, markEnd),
      ].length;
    }
    index = end;
  }

  const billableCharacters = inputCharacters - excludedMarkCharacters;
  if (billableCharacters < 0 || inputCharacters !== billableCharacters + excludedMarkCharacters) {
    return invalid("Google SSML billing character count invariant failed");
  }

  return Object.freeze({
    inputCharacters,
    billableCharacters,
    excludedMarkCharacters,
    countingPolicyVersion: activePolicy.id,
    countingPolicyHash: activePolicy.contentHash,
  });
}

export const officialGoogleNeural2SsmlBillingPolicyV1 =
  publishGoogleSsmlBillingPolicyV1({
    id: "google-ssml-billing-v1",
    version: 1,
    provider: "GOOGLE",
    billingFamily: "NEURAL2",
    unit: "CHARACTER",
    unicodeCounting: "UNICODE_CODE_POINTS",
    markExclusion: "COMPLETE_MARK_ELEMENTS",
    provenance: "GitHub issue #61, Google Cloud TTS billing rule controlled 2026-07-30",
  });
