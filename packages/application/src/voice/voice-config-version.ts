import { createHash } from "node:crypto";

import {
  voiceAudioEncodings,
  type VoiceAudioEncoding,
  type VoiceSynthesisConfig,
} from "./voice-provider.js";

export const voiceConfigVersionStatuses = Object.freeze([
  "PUBLISHED",
] as const);

export type VoiceConfigVersionStatus =
  (typeof voiceConfigVersionStatuses)[number];

export const voicePronunciationCategories =
  Object.freeze([
    "ACRONYM",
    "PROVIDER_PLATFORM",
    "TECHNICAL_TERM",
    "PROPER_NAME",
  ] as const);

export type VoicePronunciationCategory =
  (typeof voicePronunciationCategories)[number];

export const voiceSsmlElements = Object.freeze([
  "speak",
  "mark",
  "break",
] as const);

export type VoiceSsmlElement =
  (typeof voiceSsmlElements)[number];

export const voiceSsmlAttributes = Object.freeze([
  "name",
  "time",
] as const);

export type VoiceSsmlAttribute =
  (typeof voiceSsmlAttributes)[number];

export const voiceConfigVersionErrorCodes =
  Object.freeze([
    "VOICE_CONFIG_INVALID",
    "VOICE_CONFIG_ALREADY_PUBLISHED",
    "VOICE_CONFIG_HASH_MISMATCH",
    "VOICE_CONFIG_VERSION_REUSE",
  ] as const);

export type VoiceConfigVersionErrorCode =
  (typeof voiceConfigVersionErrorCodes)[number];

export class VoiceConfigVersionError extends Error {
  public readonly code: VoiceConfigVersionErrorCode;

  public constructor(
    code: VoiceConfigVersionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VoiceConfigVersionError";
    this.code = code;
  }
}

export interface VoiceSsmlPolicyInput {
  readonly version: string;
  readonly allowedElements: readonly string[];
  readonly allowedAttributes: Readonly<
    Record<string, readonly string[]>
  >;
  readonly allowExternalSsml: boolean;
  readonly maximumBreakMs: number;
}

export interface VoiceSsmlPolicy {
  readonly version: string;
  readonly allowedElements:
    readonly VoiceSsmlElement[];
  readonly allowedAttributes: Readonly<{
    readonly speak: readonly VoiceSsmlAttribute[];
    readonly mark: readonly VoiceSsmlAttribute[];
    readonly break: readonly VoiceSsmlAttribute[];
  }>;
  readonly allowExternalSsml: false;
  readonly maximumBreakMs: number;
}

export interface VoicePausePolicyInput {
  readonly version: string;
  readonly shortMs: number;
  readonly standardMs: number;
  readonly transitionMs: number;
  readonly conclusionMs: number;
  readonly maximumMs: number;
}

export interface VoicePausePolicy {
  readonly version: string;
  readonly shortMs: number;
  readonly standardMs: number;
  readonly transitionMs: number;
  readonly conclusionMs: number;
  readonly maximumMs: number;
}

export interface VoicePronunciationEntryInput {
  readonly category: VoicePronunciationCategory;
  readonly term: string;
  readonly spokenForm: string;
}

export interface VoicePronunciationEntry {
  readonly category: VoicePronunciationCategory;
  readonly term: string;
  readonly spokenForm: string;
}

export interface VoicePronunciationDictionaryInput {
  readonly version: string;
  readonly entries:
    readonly VoicePronunciationEntryInput[];
}

export interface VoicePronunciationDictionary {
  readonly version: string;
  readonly entries:
    readonly VoicePronunciationEntry[];
}

export interface VoiceConfigDecisionProvenanceInput {
  readonly sourceTicket: string;
  readonly sourceIssueNumber: number;
  readonly sourceBaseline: string;
  readonly protocolVersion: string;
  readonly decisionRecordedAt: string;
  readonly evidencePaths: readonly string[];
}

export interface VoiceConfigDecisionProvenance {
  readonly sourceTicket: string;
  readonly sourceIssueNumber: number;
  readonly sourceBaseline: string;
  readonly protocolVersion: string;
  readonly decisionRecordedAt: string;
  readonly evidencePaths: readonly string[];
}

export interface PublishVoiceConfigVersionInput {
  readonly version: string;
  readonly profileKey: string;
  readonly languageCode: string;
  readonly speakingRate: number;
  readonly pitchSemitones: number;
  readonly volumeGainDb: number;
  readonly audioEncoding: VoiceAudioEncoding;
  readonly sampleRateHertz: number;
  readonly ssmlPolicy: VoiceSsmlPolicyInput;
  readonly pausePolicy: VoicePausePolicyInput;
  readonly pronunciationDictionary:
    VoicePronunciationDictionaryInput;
  readonly provenance: VoiceConfigDecisionProvenanceInput;
  readonly publishedBy: string;
  readonly publishedAt: string;
}

export interface VoiceConfigVersionPayload {
  readonly status: "PUBLISHED";
  readonly version: string;
  readonly profileKey: string;
  readonly languageCode: string;
  readonly speakingRate: number;
  readonly pitchSemitones: number;
  readonly volumeGainDb: number;
  readonly audioEncoding: VoiceAudioEncoding;
  readonly sampleRateHertz: number;
  readonly ssmlPolicy: VoiceSsmlPolicy;
  readonly pausePolicy: VoicePausePolicy;
  readonly pronunciationDictionary:
    VoicePronunciationDictionary;
  readonly provenance: VoiceConfigDecisionProvenance;
  readonly publishedBy: string;
  readonly publishedAt: string;
}

export interface PublishedVoiceConfigVersion
extends VoiceConfigVersionPayload {
  readonly contentHash: string;
}

type JsonPrimitive =
  | string
  | number
  | boolean
  | null;

interface JsonObject {
  readonly [key: string]: JsonValue;
}

type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | JsonObject;

const identifierPattern =
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

const languageCodePattern =
  /^[a-z]{2,3}(?:-[A-Z]{2})?$/u;

const sourceTicketPattern =
  /^S[1-9][0-9]*-[0-9]{3}$/u;

const sha1Pattern = /^[0-9a-f]{40}$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

const controlCharacterPattern =
  /[\u0000-\u001f\u007f]/u;

const sensitiveTextPattern =
  /(?:authorization|bearer\s+|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|client[ _-]?secret|private[ _-]?key|password)/iu;

function invalid(message: string): never {
  throw new VoiceConfigVersionError(
    "VOICE_CONFIG_INVALID",
    message,
  );
}

function assertPlainObject(
  name: string,
  value: unknown,
): asserts value is Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    )
  ) {
    invalid(`${name} must be a plain object.`);
  }
}

function normalizeText(
  name: string,
  value: unknown,
  maximumLength: number,
  rejectSensitive = false,
): string {
  if (typeof value !== "string") {
    return invalid(`${name} must be a string.`);
  }

  const normalized = value.trim();

  if (normalized === "") {
    return invalid(`${name} must not be blank.`);
  }

  if (controlCharacterPattern.test(normalized)) {
    return invalid(
      `${name} must not contain control characters.`,
    );
  }

  if (normalized.length > maximumLength) {
    return invalid(
      `${name} must not exceed ${maximumLength} characters.`,
    );
  }

  if (
    rejectSensitive &&
    sensitiveTextPattern.test(normalized)
  ) {
    return invalid(
      `${name} must not contain sensitive material.`,
    );
  }

  return normalized;
}

function normalizeIdentifier(
  name: string,
  value: unknown,
): string {
  const normalized = normalizeText(name, value, 128);

  if (!identifierPattern.test(normalized)) {
    return invalid(
      `${name} must use lowercase kebab-case.`,
    );
  }

  return normalized;
}

function normalizeLanguageCode(value: unknown): string {
  const normalized = normalizeText(
    "languageCode",
    value,
    16,
  );

  if (!languageCodePattern.test(normalized)) {
    return invalid(
      "languageCode must be a normalized language code.",
    );
  }

  return normalized;
}

function normalizeTimestamp(
  name: string,
  value: unknown,
): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(
      value,
    )
  ) {
    return invalid(
      `${name} must be a canonical UTC timestamp.`,
    );
  }

  const parsed = new Date(value);

  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString() !== value
  ) {
    return invalid(
      `${name} must be a valid canonical UTC timestamp.`,
    );
  }

  return value;
}

function normalizeFiniteNumber(
  name: string,
  value: unknown,
  minimum: number,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < minimum ||
    value > maximum
  ) {
    return invalid(
      `${name} must be between ${minimum} and ${maximum}.`,
    );
  }

  return value;
}

function normalizePositiveInteger(
  name: string,
  value: unknown,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > maximum
  ) {
    return invalid(
      `${name} must be a positive integer not exceeding ${maximum}.`,
    );
  }

  return value;
}

function compareText(
  left: string,
  right: string,
): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

function normalizeExactStringSet(
  name: string,
  value: unknown,
  expected: readonly string[],
): readonly string[] {
  if (!Array.isArray(value)) {
    return invalid(`${name} must be an array.`);
  }

  const normalized = value.map(
    (item, index) =>
      normalizeText(
        `${name}[${index}]`,
        item,
        32,
      ),
  );

  const unique = new Set(normalized);

  if (unique.size !== normalized.length) {
    return invalid(`${name} must not contain duplicates.`);
  }

  if (
    unique.size !== expected.length ||
    expected.some((item) => !unique.has(item))
  ) {
    return invalid(
      `${name} must contain exactly: ${expected.join(", ")}.`,
    );
  }

  return Object.freeze([...expected]);
}

function normalizeSsmlPolicy(
  value: VoiceSsmlPolicyInput,
): VoiceSsmlPolicy {
  assertPlainObject("ssmlPolicy", value);

  if (value.allowExternalSsml !== false) {
    return invalid(
      "ssmlPolicy.allowExternalSsml must be false.",
    );
  }

  const allowedElements =
    normalizeExactStringSet(
      "ssmlPolicy.allowedElements",
      value.allowedElements,
      voiceSsmlElements,
    ) as readonly VoiceSsmlElement[];

  assertPlainObject(
    "ssmlPolicy.allowedAttributes",
    value.allowedAttributes,
  );

  const attributeKeys = Reflect.ownKeys(
    value.allowedAttributes,
  );

  if (
    attributeKeys.some(
      (key) =>
        typeof key !== "string" ||
        !voiceSsmlElements.includes(
          key as VoiceSsmlElement,
        ),
    ) ||
    attributeKeys.length !== voiceSsmlElements.length
  ) {
    return invalid(
      "ssmlPolicy.allowedAttributes must contain exactly speak, mark and break.",
    );
  }

  const speakAttributes =
    normalizeExactStringSet(
      "ssmlPolicy.allowedAttributes.speak",
      value.allowedAttributes.speak,
      [],
    ) as readonly VoiceSsmlAttribute[];

  const markAttributes =
    normalizeExactStringSet(
      "ssmlPolicy.allowedAttributes.mark",
      value.allowedAttributes.mark,
      ["name"],
    ) as readonly VoiceSsmlAttribute[];

  const breakAttributes =
    normalizeExactStringSet(
      "ssmlPolicy.allowedAttributes.break",
      value.allowedAttributes.break,
      ["time"],
    ) as readonly VoiceSsmlAttribute[];

  return Object.freeze({
    version: normalizeIdentifier(
      "ssmlPolicy.version",
      value.version,
    ),
    allowedElements,
    allowedAttributes: Object.freeze({
      speak: speakAttributes,
      mark: markAttributes,
      break: breakAttributes,
    }),
    allowExternalSsml: false,
    maximumBreakMs: normalizePositiveInteger(
      "ssmlPolicy.maximumBreakMs",
      value.maximumBreakMs,
      10_000,
    ),
  });
}

function normalizePausePolicy(
  value: VoicePausePolicyInput,
): VoicePausePolicy {
  assertPlainObject("pausePolicy", value);

  const shortMs = normalizePositiveInteger(
    "pausePolicy.shortMs",
    value.shortMs,
    10_000,
  );

  const standardMs = normalizePositiveInteger(
    "pausePolicy.standardMs",
    value.standardMs,
    10_000,
  );

  const transitionMs = normalizePositiveInteger(
    "pausePolicy.transitionMs",
    value.transitionMs,
    10_000,
  );

  const conclusionMs = normalizePositiveInteger(
    "pausePolicy.conclusionMs",
    value.conclusionMs,
    10_000,
  );

  const maximumMs = normalizePositiveInteger(
    "pausePolicy.maximumMs",
    value.maximumMs,
    10_000,
  );

  if (
    !(
      shortMs < standardMs &&
      standardMs < transitionMs &&
      transitionMs < conclusionMs &&
      conclusionMs <= maximumMs
    )
  ) {
    return invalid(
      "Pause durations must be strictly ordered and conclusionMs must not exceed maximumMs.",
    );
  }

  return Object.freeze({
    version: normalizeIdentifier(
      "pausePolicy.version",
      value.version,
    ),
    shortMs,
    standardMs,
    transitionMs,
    conclusionMs,
    maximumMs,
  });
}

function isVoicePronunciationCategory(
  value: unknown,
): value is VoicePronunciationCategory {
  return voicePronunciationCategories.some(
    (category) => category === value,
  );
}

function normalizePronunciationDictionary(
  value: VoicePronunciationDictionaryInput,
): VoicePronunciationDictionary {
  assertPlainObject(
    "pronunciationDictionary",
    value,
  );

  if (
    !Array.isArray(value.entries) ||
    value.entries.length < 1 ||
    value.entries.length > 256
  ) {
    return invalid(
      "pronunciationDictionary.entries must contain between 1 and 256 entries.",
    );
  }

  const seenTerms = new Set<string>();

  const entries = value.entries.map(
    (
      entry,
      index,
    ): VoicePronunciationEntry => {
      assertPlainObject(
        `pronunciationDictionary.entries[${index}]`,
        entry,
      );

      const category = entry.category;

      if (!isVoicePronunciationCategory(category)) {
        return invalid(
          `pronunciationDictionary.entries[${index}].category is invalid.`,
        );
      }

      const term = normalizeText(
        `pronunciationDictionary.entries[${index}].term`,
        entry.term,
        128,
        true,
      );

      const spokenForm = normalizeText(
        `pronunciationDictionary.entries[${index}].spokenForm`,
        entry.spokenForm,
        128,
        true,
      );

      const identity = term.toLocaleLowerCase("fr-FR");

      if (seenTerms.has(identity)) {
        return invalid(
          "pronunciationDictionary.entries must not contain duplicate terms.",
        );
      }

      seenTerms.add(identity);

      return Object.freeze({
        category,
        term,
        spokenForm,
      });
    },
  );

  entries.sort((left, right) =>
    compareText(left.term, right.term),
  );

  return Object.freeze({
    version: normalizeIdentifier(
      "pronunciationDictionary.version",
      value.version,
    ),
    entries: Object.freeze(entries),
  });
}

function normalizeEvidencePath(
  value: unknown,
  index: number,
): string {
  const normalized = normalizeText(
    `provenance.evidencePaths[${index}]`,
    value,
    256,
    true,
  );

  if (
    normalized.includes("\\") ||
    normalized.includes("..") ||
    !normalized.startsWith("docs/reports/")
  ) {
    return invalid(
      "Evidence paths must be repository-relative paths under docs/reports.",
    );
  }

  return normalized;
}

function normalizeProvenance(
  value: VoiceConfigDecisionProvenanceInput,
): VoiceConfigDecisionProvenance {
  assertPlainObject("provenance", value);

  const sourceTicket = normalizeText(
    "provenance.sourceTicket",
    value.sourceTicket,
    32,
  );

  if (!sourceTicketPattern.test(sourceTicket)) {
    return invalid(
      "provenance.sourceTicket must use the Sx-nnn format.",
    );
  }

  const sourceBaseline = normalizeText(
    "provenance.sourceBaseline",
    value.sourceBaseline,
    40,
  );

  if (!sha1Pattern.test(sourceBaseline)) {
    return invalid(
      "provenance.sourceBaseline must be a lowercase 40-character Git SHA.",
    );
  }

  if (
    !Array.isArray(value.evidencePaths) ||
    value.evidencePaths.length < 1 ||
    value.evidencePaths.length > 10
  ) {
    return invalid(
      "provenance.evidencePaths must contain between 1 and 10 paths.",
    );
  }

  const evidencePaths = value.evidencePaths
    .map(normalizeEvidencePath)
    .sort(compareText);

  if (
    new Set(evidencePaths).size !==
    evidencePaths.length
  ) {
    return invalid(
      "provenance.evidencePaths must not contain duplicates.",
    );
  }

  return Object.freeze({
    sourceTicket,
    sourceIssueNumber: normalizePositiveInteger(
      "provenance.sourceIssueNumber",
      value.sourceIssueNumber,
      1_000_000,
    ),
    sourceBaseline,
    protocolVersion: normalizeIdentifier(
      "provenance.protocolVersion",
      value.protocolVersion,
    ),
    decisionRecordedAt: normalizeTimestamp(
      "provenance.decisionRecordedAt",
      value.decisionRecordedAt,
    ),
    evidencePaths: Object.freeze(evidencePaths),
  });
}

function normalizeAudioEncoding(
  value: VoiceAudioEncoding,
): VoiceAudioEncoding {
  if (!voiceAudioEncodings.includes(value)) {
    return invalid(
      "audioEncoding must be a supported internal audio encoding.",
    );
  }

  return value;
}

function canonicalizeJson(
  value: unknown,
  ancestors: WeakSet<object>,
): string {
  if (value === null) {
    return "null";
  }

  if (
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return invalid(
        "Canonical JSON numbers must be finite.",
      );
    }

    return JSON.stringify(value);
  }

  if (typeof value !== "object") {
    return invalid(
      "Voice configuration must contain only JSON-compatible values.",
    );
  }

  if (ancestors.has(value)) {
    return invalid(
      "Voice configuration must not contain circular references.",
    );
  }

  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      const allowedKeys = new Set([
        "length",
        ...Array.from(
          { length: value.length },
          (_, index) => String(index),
        ),
      ]);

      if (
        Reflect.ownKeys(value).some(
          (key) =>
            typeof key !== "string" ||
            !allowedKeys.has(key),
        )
      ) {
        return invalid(
          "Canonical arrays must not contain extra properties.",
        );
      }

      const items: string[] = [];

      for (
        let index = 0;
        index < value.length;
        index += 1
      ) {
        if (!Object.hasOwn(value, index)) {
          return invalid(
            "Canonical arrays must not be sparse.",
          );
        }

        items.push(
          canonicalizeJson(
            value[index],
            ancestors,
          ),
        );
      }

      return `[${items.join(",")}]`;
    }

    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      return invalid(
        "Canonical objects must be plain JSON objects.",
      );
    }

    if (
      Reflect.ownKeys(value).some((key) => {
        if (typeof key !== "string") {
          return true;
        }

        return !Object.getOwnPropertyDescriptor(
          value,
          key,
        )?.enumerable;
      })
    ) {
      return invalid(
        "Canonical objects must contain only enumerable string properties.",
      );
    }

    const entries = Object.entries(
      value as Readonly<Record<string, unknown>>,
    ).sort(([left], [right]) =>
      compareText(left, right),
    );

    return `{${entries
      .map(
        ([key, child]) =>
          `${JSON.stringify(key)}:${canonicalizeJson(
            child,
            ancestors,
          )}`,
      )
      .join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

function normalizePublicationPayload(
  input: PublishVoiceConfigVersionInput,
): VoiceConfigVersionPayload {
  assertPlainObject(
    "VoiceConfigVersion publication input",
    input,
  );

  if (Object.hasOwn(input, "status")) {
    const status = (
      input as unknown as
        Readonly<Record<string, unknown>>
    ).status;

    if (status === "PUBLISHED") {
      throw new VoiceConfigVersionError(
        "VOICE_CONFIG_ALREADY_PUBLISHED",
        "A published VoiceConfigVersion cannot be published again.",
      );
    }

    return invalid(
      "VoiceConfigVersion status is assigned by publication.",
    );
  }

  if (Object.hasOwn(input, "contentHash")) {
    return invalid(
      "VoiceConfigVersion contentHash is calculated by publication.",
    );
  }

  const ssmlPolicy = normalizeSsmlPolicy(
    input.ssmlPolicy,
  );

  const pausePolicy = normalizePausePolicy(
    input.pausePolicy,
  );

  if (
    ssmlPolicy.maximumBreakMs !==
    pausePolicy.maximumMs
  ) {
    return invalid(
      "SSML maximumBreakMs must match pausePolicy.maximumMs.",
    );
  }

  const provenance = normalizeProvenance(
    input.provenance,
  );

  const publishedAt = normalizeTimestamp(
    "publishedAt",
    input.publishedAt,
  );

  if (
    publishedAt <
    provenance.decisionRecordedAt
  ) {
    return invalid(
      "publishedAt cannot precede the recorded voice decision.",
    );
  }

  return Object.freeze({
    status: "PUBLISHED",
    version: normalizeIdentifier(
      "version",
      input.version,
    ),
    profileKey: normalizeIdentifier(
      "profileKey",
      input.profileKey,
    ),
    languageCode: normalizeLanguageCode(
      input.languageCode,
    ),
    speakingRate: normalizeFiniteNumber(
      "speakingRate",
      input.speakingRate,
      0.25,
      4,
    ),
    pitchSemitones: normalizeFiniteNumber(
      "pitchSemitones",
      input.pitchSemitones,
      -20,
      20,
    ),
    volumeGainDb: normalizeFiniteNumber(
      "volumeGainDb",
      input.volumeGainDb,
      -96,
      16,
    ),
    audioEncoding: normalizeAudioEncoding(
      input.audioEncoding,
    ),
    sampleRateHertz: normalizePositiveInteger(
      "sampleRateHertz",
      input.sampleRateHertz,
      192_000,
    ),
    ssmlPolicy,
    pausePolicy,
    pronunciationDictionary:
      normalizePronunciationDictionary(
        input.pronunciationDictionary,
      ),
    provenance,
    publishedBy: normalizeText(
      "publishedBy",
      input.publishedBy,
      128,
      true,
    ),
    publishedAt,
  });
}

function voiceConfigVersionCanonicalPayload(
  payload: VoiceConfigVersionPayload,
): VoiceConfigVersionPayload {
  return {
    status: payload.status,
    version: payload.version,
    profileKey: payload.profileKey,
    languageCode: payload.languageCode,
    speakingRate: payload.speakingRate,
    pitchSemitones: payload.pitchSemitones,
    volumeGainDb: payload.volumeGainDb,
    audioEncoding: payload.audioEncoding,
    sampleRateHertz: payload.sampleRateHertz,
    ssmlPolicy: payload.ssmlPolicy,
    pausePolicy: payload.pausePolicy,
    pronunciationDictionary:
      payload.pronunciationDictionary,
    provenance: payload.provenance,
    publishedBy: payload.publishedBy,
    publishedAt: payload.publishedAt,
  };
}

export function canonicalizeVoiceConfigVersionPayload(
  payload: VoiceConfigVersionPayload,
): string {
  return canonicalizeJson(
    voiceConfigVersionCanonicalPayload(
      payload,
    ) as unknown as JsonValue,
    new WeakSet(),
  );
}

export function computeVoiceConfigVersionHash(
  payload: VoiceConfigVersionPayload,
): string {
  return createHash("sha256")
    .update(
      canonicalizeVoiceConfigVersionPayload(
        payload,
      ),
      "utf8",
    )
    .digest("hex");
}

export function publishVoiceConfigVersion(
  input: PublishVoiceConfigVersionInput,
): PublishedVoiceConfigVersion {
  const payload = normalizePublicationPayload(input);

  return Object.freeze({
    ...payload,
    contentHash:
      computeVoiceConfigVersionHash(payload),
  });
}

export function rehydratePublishedVoiceConfigVersion(
  input: unknown,
): PublishedVoiceConfigVersion {
  assertPlainObject(
    "Published VoiceConfigVersion",
    input,
  );

  if (input.status !== "PUBLISHED") {
    return invalid(
      "Published VoiceConfigVersion status must be PUBLISHED.",
    );
  }

  if (
    typeof input.contentHash !== "string" ||
    !sha256Pattern.test(input.contentHash)
  ) {
    return invalid(
      "Published VoiceConfigVersion contentHash must be a lowercase SHA-256.",
    );
  }

  const payload = normalizePublicationPayload({
    version: input.version as string,
    profileKey: input.profileKey as string,
    languageCode: input.languageCode as string,
    speakingRate: input.speakingRate as number,
    pitchSemitones:
      input.pitchSemitones as number,
    volumeGainDb: input.volumeGainDb as number,
    audioEncoding:
      input.audioEncoding as VoiceAudioEncoding,
    sampleRateHertz:
      input.sampleRateHertz as number,
    ssmlPolicy:
      input.ssmlPolicy as VoiceSsmlPolicyInput,
    pausePolicy:
      input.pausePolicy as VoicePausePolicyInput,
    pronunciationDictionary:
      input.pronunciationDictionary as
        VoicePronunciationDictionaryInput,
    provenance:
      input.provenance as
        VoiceConfigDecisionProvenanceInput,
    publishedBy: input.publishedBy as string,
    publishedAt: input.publishedAt as string,
  });

  const expectedHash =
    computeVoiceConfigVersionHash(payload);

  if (input.contentHash !== expectedHash) {
    throw new VoiceConfigVersionError(
      "VOICE_CONFIG_HASH_MISMATCH",
      "Published VoiceConfigVersion contentHash does not match its canonical payload.",
    );
  }

  return Object.freeze({
    ...payload,
    contentHash: expectedHash,
  });
}

export function serializePublishedVoiceConfigVersion(
  version: PublishedVoiceConfigVersion,
): string {
  const normalized =
    rehydratePublishedVoiceConfigVersion(version);

  return canonicalizeJson(
    normalized as unknown as JsonValue,
    new WeakSet(),
  );
}

export function parsePublishedVoiceConfigVersion(
  serialized: string,
): PublishedVoiceConfigVersion {
  if (
    typeof serialized !== "string" ||
    serialized.trim() === ""
  ) {
    return invalid(
      "Serialized VoiceConfigVersion must not be blank.",
    );
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(serialized);
  } catch {
    return invalid(
      "Serialized VoiceConfigVersion must be valid JSON.",
    );
  }

  return rehydratePublishedVoiceConfigVersion(
    parsed,
  );
}

export function publishVoiceConfigRevision(
  previous: PublishedVoiceConfigVersion,
  input: PublishVoiceConfigVersionInput,
): PublishedVoiceConfigVersion {
  const normalizedPrevious =
    rehydratePublishedVoiceConfigVersion(previous);

  if (input.version === normalizedPrevious.version) {
    throw new VoiceConfigVersionError(
      "VOICE_CONFIG_VERSION_REUSE",
      "A VoiceConfigVersion correction requires a new version identity.",
    );
  }

  const next = publishVoiceConfigVersion(input);

  if (next.publishedAt <= normalizedPrevious.publishedAt) {
    return invalid(
      "A new VoiceConfigVersion must be published after the previous version.",
    );
  }

  return next;
}

export function toVoiceSynthesisConfig(
  version: PublishedVoiceConfigVersion,
): VoiceSynthesisConfig {
  const normalized =
    rehydratePublishedVoiceConfigVersion(version);

  return Object.freeze({
    version: normalized.version,
    profileKey: normalized.profileKey,
    languageCode: normalized.languageCode,
    speakingRate: normalized.speakingRate,
    pitchSemitones:
      normalized.pitchSemitones,
    volumeGainDb: normalized.volumeGainDb,
    audioEncoding: normalized.audioEncoding,
    sampleRateHertz:
      normalized.sampleRateHertz,
  });
}