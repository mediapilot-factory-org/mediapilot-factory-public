import { DomainError } from "@mediapilot/domain";

export interface ChannelDraftIdentity {
  readonly name: string;
  readonly slug: string;
}

export interface ChannelProvisioningSettings {
  readonly strategy: Readonly<{
    targetAudience: string;
    editorialPromise: string;
    contentPillars: readonly string[];
    editorialStyle: string;
    editorialConstraints: readonly string[];
  }>;
  readonly voiceProfileKey: string | null;
  readonly templateKey: string | null;
  readonly sourcePriorities: readonly string[];
  readonly releasesPerMonth: number;
  readonly budget: Readonly<{ currency: "USD"; targetMinor: number; maximumMinor: number }>;
  readonly rightsPolicy: "VERIFIED_PER_USE";
  readonly retention: typeof launchRetention;
}

export interface ChannelDraftInput extends ChannelDraftIdentity {
  readonly niche: string;
  readonly language: string;
  readonly country: string | null;
  readonly timezone: string;
  readonly proposedHandle: string | null;
  readonly description: string | null;
  readonly expectedYoutubeChannelId: string | null;
  readonly settings: ChannelProvisioningSettings;
}

export interface ChannelProvisioningDraft extends ChannelDraftInput {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly version: number;
  readonly status: "DRAFT" | "ONBOARDING" | "ACTIVE" | "PAUSED" | "BLOCKED" | "ARCHIVED";
}

const launchRetention = {
  publishedMediaDays: 7,
  retainedImagesDaysSinceLastUse: 90,
  unselectedResourcesDays: 7,
} as const;

const youtubeChannelIdPattern = /^UC[A-Za-z0-9_-]{22}$/u;


export interface YoutubeChannelProvisioningBinding {
  readonly profileVersion: number;
  readonly proposedHandle: string;
  readonly expectedYoutubeChannelId: string | null;
}

export function isYoutubeChannelProvisioningBinding(value: unknown): value is YoutubeChannelProvisioningBinding {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const target = value as Record<string, unknown>;
  return Object.keys(target).sort().join(",") === "expectedYoutubeChannelId,profileVersion,proposedHandle"
    && typeof target.profileVersion === "number" && Number.isSafeInteger(target.profileVersion) && target.profileVersion >= 1
    && typeof target.proposedHandle === "string" && target.proposedHandle.length <= 31
    && /^@[\p{L}\p{N}][\p{L}\p{N}_.-]{1,28}[\p{L}\p{N}]$/u.test(target.proposedHandle)
    && (target.expectedYoutubeChannelId === null
      || (typeof target.expectedYoutubeChannelId === "string" && youtubeChannelIdPattern.test(target.expectedYoutubeChannelId)));
}

function invalid(field: string): never {
  throw new DomainError("CHANNEL_PROVISIONING_INVALID", "Channel draft settings are invalid.", { field });
}

function record(value: unknown, expected: readonly string[], field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid(field);
  const fields = Object.keys(value);
  if (fields.length !== expected.length || expected.some((key) => !Object.hasOwn(value, key))) {
    return invalid(field);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, maximum: number, pattern?: RegExp): string {
  if (typeof value !== "string") return invalid(field);
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > maximum || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(normalized)
    || (pattern !== undefined && !pattern.test(normalized))) return invalid(field);
  return normalized;
}

function optionalText(value: unknown, field: string, maximum: number, pattern?: RegExp): string | null {
  return value === null ? null : text(value, field, maximum, pattern);
}

function integer(value: unknown, field: string, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    return invalid(field);
  }
  return value;
}

function strings(value: unknown, field: string, minimum: number, maximum: number, textMaximum: number): string[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) return invalid(field);
  const normalized = Array.from(value, (item) => text(item, field, textMaximum));
  if (new Set(normalized).size !== normalized.length) return invalid(field);
  return normalized;
}

function timezone(value: unknown): string {
  const name = text(value, "timezone", 80);
  try {
    new Intl.DateTimeFormat("fr-FR", { timeZone: name });
  } catch {
    return invalid("timezone");
  }
  return name;
}

function parseSettings(value: unknown): ChannelProvisioningSettings {
  const settings = record(value, [
    "strategy", "voiceProfileKey", "templateKey", "sourcePriorities", "releasesPerMonth",
    "budget", "rightsPolicy", "retention",
  ], "settings");
  const strategy = record(settings.strategy, [
    "targetAudience", "editorialPromise", "contentPillars", "editorialStyle", "editorialConstraints",
  ], "strategy");
  const budget = record(settings.budget, ["currency", "targetMinor", "maximumMinor"], "budget");
  const retention = record(settings.retention, Object.keys(launchRetention), "retention");
  const maximumMinor = integer(budget.maximumMinor, "maximumMinor", 1, 15);
  if (budget.currency !== "USD" || settings.rightsPolicy !== "VERIFIED_PER_USE"
    || Object.entries(launchRetention).some(([key, days]) => retention[key] !== days)) {
    return invalid("launchPolicy");
  }
  const keyPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u;
  return {
    strategy: {
      targetAudience: text(strategy.targetAudience, "targetAudience", 1_000),
      editorialPromise: text(strategy.editorialPromise, "editorialPromise", 1_000),
      contentPillars: strings(strategy.contentPillars, "contentPillars", 1, 12, 200),
      editorialStyle: text(strategy.editorialStyle, "editorialStyle", 1_000),
      editorialConstraints: strings(strategy.editorialConstraints, "editorialConstraints", 0, 24, 400),
    },
    voiceProfileKey: optionalText(settings.voiceProfileKey, "voiceProfileKey", 128, keyPattern),
    templateKey: optionalText(settings.templateKey, "templateKey", 128, keyPattern),
    sourcePriorities: strings(settings.sourcePriorities, "sourcePriorities", 0, 20, 200),
    releasesPerMonth: integer(settings.releasesPerMonth, "releasesPerMonth", 1, 31),
    budget: { currency: "USD", targetMinor: integer(budget.targetMinor, "targetMinor", 1, Math.min(10, maximumMinor)), maximumMinor },
    rightsPolicy: "VERIFIED_PER_USE",
    retention: { ...launchRetention },
  };
}

export function parseChannelDraftInput(value: unknown): ChannelDraftInput {
  const fields = record(value, [
    "name", "slug", "niche", "language", "country", "timezone", "proposedHandle", "description",
    "expectedYoutubeChannelId", "settings",
  ], "draft");
  return {
    name: text(fields.name, "name", 100, /^[^\r\n\t]+$/u),
    slug: text(fields.slug, "slug", 80, /^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    niche: text(fields.niche, "niche", 300),
    language: text(fields.language, "language", 16, /^[a-z]{2,3}(?:-[A-Z]{2})?$/u),
    country: optionalText(fields.country, "country", 2, /^[A-Z]{2}$/u),
    timezone: timezone(fields.timezone),
    proposedHandle: optionalText(fields.proposedHandle, "proposedHandle", 31, /^@[\p{L}\p{N}][\p{L}\p{N}_.-]{1,28}[\p{L}\p{N}]$/u),
    description: optionalText(fields.description, "description", 1_000),
    expectedYoutubeChannelId: optionalText(fields.expectedYoutubeChannelId, "expectedYoutubeChannelId", 24, youtubeChannelIdPattern),
    settings: parseSettings(fields.settings),
  };
}

export function createAiTechChannelDraftInput(identity: ChannelDraftIdentity): ChannelDraftInput {
  return parseChannelDraftInput({
    name: identity.name,
    slug: identity.slug,
    niche: "Histoire de l’IA et de la technologie",
    language: "fr-FR",
    country: "FR",
    timezone: "Europe/Paris",
    proposedHandle: null,
    description: null,
    expectedYoutubeChannelId: null,
    settings: {
      strategy: {
        targetAudience: "Public francophone curieux de technologie et de son histoire",
        editorialPromise: "Comprendre les histoires, batailles et innovations qui façonnent l’IA et la technologie.",
        contentPillars: ["Histoire des innovations", "Batailles technologiques", "Recherche et usages de l’IA"],
        editorialStyle: "Documentaire narratif, précis, accessible et sourcé",
        editorialConstraints: ["Préparation éditoriale via Codex", "Aucun secours éditorial par API payante"],
      },
      voiceProfileKey: null,
      templateKey: null,
      sourcePriorities: ["Archives primaires", "Publications scientifiques", "Documentation officielle"],
      releasesPerMonth: 4,
      budget: { currency: "USD", targetMinor: 10, maximumMinor: 15 },
      rightsPolicy: "VERIFIED_PER_USE",
      retention: { ...launchRetention },
    },
  });
}

function portableSettings(settings: ChannelProvisioningSettings): ChannelProvisioningSettings {
  return parseSettings({
    strategy: {
      targetAudience: settings.strategy.targetAudience,
      editorialPromise: settings.strategy.editorialPromise,
      contentPillars: settings.strategy.contentPillars,
      editorialStyle: settings.strategy.editorialStyle,
      editorialConstraints: settings.strategy.editorialConstraints,
    },
    voiceProfileKey: settings.voiceProfileKey,
    templateKey: settings.templateKey,
    sourcePriorities: settings.sourcePriorities,
    releasesPerMonth: settings.releasesPerMonth,
    budget: {
      currency: settings.budget.currency,
      targetMinor: settings.budget.targetMinor,
      maximumMinor: settings.budget.maximumMinor,
    },
    rightsPolicy: settings.rightsPolicy,
    retention: { ...launchRetention },
  });
}

export function copyChannelDraftInput(source: ChannelDraftInput, identity: ChannelDraftIdentity): ChannelDraftInput {
  return parseChannelDraftInput({
    name: identity.name,
    slug: identity.slug,
    niche: source.niche,
    language: source.language,
    country: source.country,
    timezone: source.timezone,
    proposedHandle: null,
    description: null,
    expectedYoutubeChannelId: null,
    settings: portableSettings(source.settings),
  });
}

export function createChannelProvisioningPack(draft: ChannelProvisioningDraft) {
  const settings = portableSettings(draft.settings);
  const missing = (["description", "proposedHandle"] as const).filter((field) => draft[field] === null);
  const missingAuthorities = (["voiceProfileKey", "templateKey"] as const).filter((field) => settings[field] === null);
  return {
    schemaVersion: "channel-provisioning-pack.v1",
    profileVersion: draft.version,
    name: draft.name,
    proposedHandle: draft.proposedHandle,
    description: draft.description,
    niche: draft.niche,
    language: draft.language,
    country: draft.country,
    timezone: draft.timezone,
    format: { minimumMinutes: 8, maximumMinutes: 12, aspectRatio: "16:9", height: 1080 },
    settings,
    missing: [...missing, ...missingAuthorities],
    steps: [
      { label: "Créer une chaîne avec le compte attendu", url: "https://www.youtube.com/create_channel" },
      { label: "Renseigner l’identité préparée", url: "https://support.google.com/youtube/answer/1646861?hl=fr" },
      { label: "Connecter la chaîne dans MediaPilot" },
      { label: "Confirmer le test privé avant activation" },
    ],
  };
}

export interface ChannelActivationContext {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly profileVersion: number;
  readonly expectedYoutubeChannelId: string | null;
  readonly strategyVersionId: string | null;
  readonly templateVersionId: string | null;
  readonly connection: Readonly<{
    id: string;
    workspaceId: string;
    channelProfileId: string;
    externalChannelId: string;
    status: string;
    canUpload: boolean;
    canEditMetadata: boolean;
  }> | null;
  readonly test: Readonly<{
    workspaceId: string;
    channelProfileId: string;
    profileVersion: number;
    strategyVersionId: string;
    templateVersionId: string;
    platformConnectionId: string;
    externalChannelId: string;
    publicationAttemptId: string;
    externalVideoId: string | null;
    status: string;
    visibility: string;
  }> | null;
}

export type ChannelActivationEligibility =
  | "EXPECTED_CHANNEL_NOT_CONNECTED"
  | "UPLOAD_PERMISSIONS_INSUFFICIENT"
  | "PROFILE_VERSIONS_REQUIRED"
  | "PRIVATE_TEST_REQUIRED"
  | "ELIGIBLE";

export function evaluateChannelActivation(input: ChannelActivationContext): ChannelActivationEligibility {
  const { connection, test } = input;
  if (connection === null || connection.status !== "ACTIVE"
    || connection.workspaceId !== input.workspaceId || connection.channelProfileId !== input.channelProfileId
    || !youtubeChannelIdPattern.test(connection.externalChannelId)
    || connection.externalChannelId !== input.expectedYoutubeChannelId) return "EXPECTED_CHANNEL_NOT_CONNECTED";
  if (!connection.canUpload || !connection.canEditMetadata) return "UPLOAD_PERMISSIONS_INSUFFICIENT";
  if (input.strategyVersionId === null || input.templateVersionId === null) return "PROFILE_VERSIONS_REQUIRED";
  if (test === null || test.status !== "CONFIRMED" || test.visibility !== "private"
    || test.externalVideoId === null || !/^[A-Za-z0-9_-]{11}$/u.test(test.externalVideoId)
    || test.workspaceId !== input.workspaceId || test.channelProfileId !== input.channelProfileId
    || test.profileVersion !== input.profileVersion || test.strategyVersionId !== input.strategyVersionId
    || test.templateVersionId !== input.templateVersionId || test.platformConnectionId !== connection.id
    || test.externalChannelId !== connection.externalChannelId || test.publicationAttemptId.length === 0) {
    return "PRIVATE_TEST_REQUIRED";
  }
  return "ELIGIBLE";
}
