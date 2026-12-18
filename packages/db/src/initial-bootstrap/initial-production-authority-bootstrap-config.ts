import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { Readable } from "node:stream";

import type {
  CreateTemplateVersionV1Input,
  StrategyContentV1,
} from "@mediapilot/domain";

import type {
  InitialProductionAuthorityBootstrapInput,
  InitialProductionTemplateContent,
} from "./initial-production-authority-bootstrap.js";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const languagePattern = /^[a-z]{2,3}(?:-[A-Z]{2})?$/u;
const databaseNamePattern = /^[A-Za-z0-9_.-]{1,128}$/u;
const maximumSecretBytes = 1_024;
const maximumJsonBytes = 128 * 1_024;

export const initialProductionBootstrapTokenFileVariable =
  "MEDIAPILOT_BOOTSTRAP_TOKEN_FILE";
export const initialProductionBootstrapTokenStdinVariable =
  "MEDIAPILOT_BOOTSTRAP_TOKEN_STDIN";

export type InitialProductionBootstrapEnvironment = Readonly<
  Record<string, string | undefined>
>;

function required(
  environment: InitialProductionBootstrapEnvironment,
  name: string,
  maximum: number,
): string {
  const value = environment[name];
  if (
    value === undefined ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(`${name} must be canonical bounded text.`);
  }
  return value;
}

function optional(
  environment: InitialProductionBootstrapEnvironment,
  name: string,
  maximum: number,
): string | null {
  const value = environment[name];
  if (value === undefined || value === "") return null;
  return required(environment, name, maximum);
}

function uuid(
  environment: InitialProductionBootstrapEnvironment,
  name: string,
): string {
  const value = required(environment, name, 36).toLowerCase();
  if (!uuidPattern.test(value)) {
    throw new Error(`${name} must be a canonical UUID.`);
  }
  return value;
}

function integer(
  environment: InitialProductionBootstrapEnvironment,
  name: string,
  minimum: number,
  maximum: number,
): number {
  const raw = required(environment, name, 16);
  if (!/^(?:0|[1-9][0-9]*)$/u.test(raw)) {
    throw new Error(`${name} must be a canonical integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} is outside its allowed range.`);
  }
  return value;
}

function instant(
  environment: InitialProductionBootstrapEnvironment,
  name: string,
): string {
  const value = required(environment, name, 64);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error(`${name} must be canonical UTC ISO 8601.`);
  }
  return value;
}

function jsonObject(
  environment: InitialProductionBootstrapEnvironment,
  name: string,
): Readonly<Record<string, unknown>> {
  const raw = required(environment, name, maximumJsonBytes);
  if (Buffer.byteLength(raw, "utf8") > maximumJsonBytes) {
    throw new Error(`${name} exceeds its byte limit.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${name} must contain valid JSON.`);
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error(`${name} must contain one JSON object.`);
  }
  return value as Readonly<Record<string, unknown>>;
}

function stripOneTerminalNewline(value: string): string {
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

export function assertStrongBootstrapBearerToken(raw: string): string {
  const token = stripOneTerminalNewline(raw);
  if (
    !/^[A-Za-z0-9_-]{43,128}$/u.test(token) ||
    Buffer.byteLength(token, "utf8") < 43 ||
    new Set(token).size < 10
  ) {
    throw new Error(
      "Bootstrap Bearer material must be a high-entropy canonical base64url secret of at least 256 bits.",
    );
  }
  return token;
}

async function readBoundedStream(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += bytes.byteLength;
    if (size > maximumSecretBytes) {
      throw new Error("Bootstrap Bearer secret input exceeds its byte limit.");
    }
    chunks.push(bytes);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

export async function readInitialProductionBootstrapBearerToken(
  environment: InitialProductionBootstrapEnvironment,
  stdin: Readable,
): Promise<string> {
  const file = environment[initialProductionBootstrapTokenFileVariable];
  const stdinSetting = environment[initialProductionBootstrapTokenStdinVariable];
  if (stdinSetting !== undefined && stdinSetting !== "1") {
    throw new Error(
      `${initialProductionBootstrapTokenStdinVariable} must be exactly 1 when set.`,
    );
  }
  const stdinEnabled =
    stdinSetting === "1";
  if ((file === undefined || file === "") === !stdinEnabled) {
    throw new Error(
      `Exactly one of ${initialProductionBootstrapTokenFileVariable} or ` +
        `${initialProductionBootstrapTokenStdinVariable}=1 is required.`,
    );
  }

  let raw: string;
  if (file !== undefined && file !== "") {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile()) {
        throw new Error("Bootstrap Bearer secret path must be one regular non-symlink file.");
      }
      if (metadata.size < 43 || metadata.size > maximumSecretBytes) {
        throw new Error("Bootstrap Bearer secret file has an invalid size.");
      }
      raw = new TextDecoder("utf-8", { fatal: true }).decode(
        await handle.readFile(),
      );
    } finally {
      await handle.close();
    }
  } else {
    if ((stdin as Readable & { isTTY?: boolean }).isTTY === true) {
      throw new Error("Interactive terminal input is forbidden for the bootstrap Bearer secret.");
    }
    raw = await readBoundedStream(stdin);
  }
  return assertStrongBootstrapBearerToken(raw);
}

function strategyContent(
  environment: InitialProductionBootstrapEnvironment,
): StrategyContentV1 {
  return jsonObject(
    environment,
    "MEDIAPILOT_BOOTSTRAP_STRATEGY_CONTENT_JSON",
  ) as unknown as StrategyContentV1;
}

function templateContent(
  environment: InitialProductionBootstrapEnvironment,
): InitialProductionTemplateContent {
  return jsonObject(
    environment,
    "MEDIAPILOT_BOOTSTRAP_TEMPLATE_CONTENT_JSON",
  ) as unknown as InitialProductionTemplateContent;
}

export function parseInitialProductionBootstrapEnvironment(
  environment: InitialProductionBootstrapEnvironment,
  rawBearerToken: string,
): InitialProductionAuthorityBootstrapInput {
  if (environment["MEDIAPILOT_INITIAL_PRODUCTION_BOOTSTRAP"] !== "1") {
    throw new Error("MEDIAPILOT_INITIAL_PRODUCTION_BOOTSTRAP=1 is required.");
  }
  const expectedDatabaseName = required(
    environment,
    "MEDIAPILOT_BOOTSTRAP_EXPECTED_DATABASE",
    128,
  );
  if (!databaseNamePattern.test(expectedDatabaseName)) {
    throw new Error("MEDIAPILOT_BOOTSTRAP_EXPECTED_DATABASE is invalid.");
  }
  const workspaceSlug = required(
    environment,
    "MEDIAPILOT_BOOTSTRAP_WORKSPACE_SLUG",
    64,
  );
  const channelSlug = required(
    environment,
    "MEDIAPILOT_BOOTSTRAP_CHANNEL_SLUG",
    64,
  );
  if (!slugPattern.test(workspaceSlug) || !slugPattern.test(channelSlug)) {
    throw new Error("Bootstrap slugs must be canonical lowercase kebab-case.");
  }
  const email = required(
    environment,
    "MEDIAPILOT_BOOTSTRAP_USER_EMAIL",
    320,
  );
  if (email !== email.toLowerCase() || !/^\S+@\S+\.\S+$/u.test(email)) {
    throw new Error("MEDIAPILOT_BOOTSTRAP_USER_EMAIL must be normalized.");
  }
  const channelLanguage = required(
    environment,
    "MEDIAPILOT_BOOTSTRAP_CHANNEL_LANGUAGE",
    16,
  );
  if (!languagePattern.test(channelLanguage)) {
    throw new Error("MEDIAPILOT_BOOTSTRAP_CHANNEL_LANGUAGE is invalid.");
  }
  const channelCountry = optional(
    environment,
    "MEDIAPILOT_BOOTSTRAP_CHANNEL_COUNTRY",
    2,
  );
  if (channelCountry !== null && !/^[A-Z]{2}$/u.test(channelCountry)) {
    throw new Error("MEDIAPILOT_BOOTSTRAP_CHANNEL_COUNTRY must be ISO alpha-2.");
  }
  const occurredAt = instant(
    environment,
    "MEDIAPILOT_BOOTSTRAP_OCCURRED_AT",
  );
  const expiresAt = optional(
    environment,
    "MEDIAPILOT_BOOTSTRAP_CREDENTIAL_EXPIRES_AT",
    64,
  );
  if (expiresAt !== null) {
    const parsed = new Date(expiresAt);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString() !== expiresAt ||
      parsed.getTime() <= Date.parse(occurredAt)
    ) {
      throw new Error(
        "MEDIAPILOT_BOOTSTRAP_CREDENTIAL_EXPIRES_AT must follow the bootstrap instant.",
      );
    }
  }
  const workspaceTimezone = required(
    environment,
    "MEDIAPILOT_BOOTSTRAP_WORKSPACE_TIMEZONE",
    64,
  );
  const channelTimezone = required(
    environment,
    "MEDIAPILOT_BOOTSTRAP_CHANNEL_TIMEZONE",
    64,
  );
  for (const timezone of [workspaceTimezone, channelTimezone]) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone }).format();
    } catch {
      throw new Error("Bootstrap timezones must be valid IANA timezone identifiers.");
    }
  }

  return Object.freeze({
    expectedDatabaseName,
    occurredAt,
    workspace: Object.freeze({
      id: uuid(environment, "MEDIAPILOT_BOOTSTRAP_WORKSPACE_ID"),
      name: required(environment, "MEDIAPILOT_BOOTSTRAP_WORKSPACE_NAME", 128),
      slug: workspaceSlug,
      defaultTimezone: workspaceTimezone,
    }),
    user: Object.freeze({
      id: uuid(environment, "MEDIAPILOT_BOOTSTRAP_USER_ID"),
      email,
      displayName: required(
        environment,
        "MEDIAPILOT_BOOTSTRAP_USER_DISPLAY_NAME",
        128,
      ),
    }),
    channel: Object.freeze({
      id: uuid(environment, "MEDIAPILOT_BOOTSTRAP_CHANNEL_ID"),
      name: required(environment, "MEDIAPILOT_BOOTSTRAP_CHANNEL_NAME", 128),
      slug: channelSlug,
      niche: required(environment, "MEDIAPILOT_BOOTSTRAP_CHANNEL_NICHE", 256),
      language: channelLanguage,
      country: channelCountry,
      timezone: channelTimezone,
      automationLevel: integer(
        environment,
        "MEDIAPILOT_BOOTSTRAP_CHANNEL_AUTOMATION_LEVEL",
        0,
        4,
      ),
    }),
    strategy: Object.freeze({
      id: uuid(environment, "MEDIAPILOT_BOOTSTRAP_STRATEGY_VERSION_ID"),
      versionNumber: integer(
        environment,
        "MEDIAPILOT_BOOTSTRAP_STRATEGY_VERSION_NUMBER",
        1,
        2_147_483_647,
      ),
      content: strategyContent(environment),
    }),
    template: Object.freeze({
      id: uuid(environment, "MEDIAPILOT_BOOTSTRAP_TEMPLATE_VERSION_ID"),
      versionNumber: integer(
        environment,
        "MEDIAPILOT_BOOTSTRAP_TEMPLATE_VERSION_NUMBER",
        1,
        2_147_483_647,
      ),
      content: templateContent(environment),
    }),
    credential: Object.freeze({
      id: uuid(environment, "MEDIAPILOT_BOOTSTRAP_CREDENTIAL_ID"),
      label: required(
        environment,
        "MEDIAPILOT_BOOTSTRAP_CREDENTIAL_LABEL",
        128,
      ),
      expiresAt,
      rawBearerToken: assertStrongBootstrapBearerToken(rawBearerToken),
    }),
  });
}

// Compile-time guard: the bootstrap template payload stays tied to the domain
// constructor instead of becoming an independent schema.
type _TemplateContentCompatibility = InitialProductionTemplateContent extends Pick<
  CreateTemplateVersionV1Input,
  | "templateVersion"
  | "canvas"
  | "duration"
  | "maximumConcurrentAssets"
  | "zones"
>
  ? true
  : never;
const _templateContentCompatibility: _TemplateContentCompatibility = true;
void _templateContentCompatibility;
