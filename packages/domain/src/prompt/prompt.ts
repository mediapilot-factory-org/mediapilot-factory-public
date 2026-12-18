import { DomainError } from "../errors.js";

export const promptDefinitionStatuses = [
  "ACTIVE",
  "RETIRED",
] as const;

export type PromptDefinitionStatus =
  (typeof promptDefinitionStatuses)[number];

export const promptVersionStatuses = [
  "DRAFT",
  "REVIEW",
  "PUBLISHED",
  "RETIRED",
] as const;

export type PromptVersionStatus =
  (typeof promptVersionStatuses)[number];

export type PromptJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly PromptJsonValue[]
  | PromptJsonObject;

export type PromptJsonObject = Readonly<{
  [key: string]: PromptJsonValue;
}>;

export interface PromptDefinition {
  readonly id: string;
  readonly workspaceId: string;
  readonly key: string;
  readonly purpose: string;
  readonly status: PromptDefinitionStatus;
  readonly createdAt: Date;
}

export interface PromptVersion {
  readonly id: string;
  readonly promptDefinitionId: string;
  readonly versionNumber: number;
  readonly status: PromptVersionStatus;
  readonly content: string;
  readonly inputSchema: PromptJsonObject;
  readonly outputSchema: PromptJsonObject;
  readonly modelPolicy: PromptJsonObject;
  readonly contentHash: string;
  readonly publishedBy: string | null;
  readonly publishedAt: Date | null;
  readonly createdAt: Date;
}

export type CreatePromptDefinitionInput = PromptDefinition;
export type CreatePromptVersionInput = PromptVersion;

function invalidDefinition(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "PROMPT_INVALID_DEFINITION",
    message,
    details,
  );
}

function invalidVersion(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "PROMPT_INVALID_VERSION",
    message,
    details,
  );
}

function normalizeNonBlank(
  value: unknown,
  field: string,
  fail: (
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) => never,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    return fail(`${field} must not be blank.`);
  }

  return value.trim();
}

function preserveNonBlankText(
  value: unknown,
  field: string,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    return invalidVersion(`${field} must not be blank.`);
  }

  return value;
}

function normalizeDate(
  value: Date,
  field: string,
  fail: (
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) => never,
): Date {
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime())
  ) {
    return fail(`${field} must be a valid date.`);
  }

  return new Date(value.getTime());
}

function normalizeJsonValue(
  value: unknown,
  path: string,
  ancestors: WeakSet<object>,
): PromptJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return invalidVersion(
        `${path} must contain only finite numbers.`,
      );
    }

    return value;
  }

  if (typeof value !== "object") {
    return invalidVersion(
      `${path} must contain only JSON-compatible values.`,
    );
  }

  if (ancestors.has(value)) {
    return invalidVersion(
      `${path} must not contain circular references.`,
    );
  }

  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      const allowedArrayKeys = new Set([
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
            !allowedArrayKeys.has(key),
        )
      ) {
        return invalidVersion(
          `${path} arrays must not contain extra properties.`,
        );
      }

      const normalizedItems: PromptJsonValue[] = [];

      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          return invalidVersion(
            `${path} must not contain sparse array entries.`,
          );
        }

        normalizedItems.push(
          normalizeJsonValue(
            value[index],
            `${path}[${index}]`,
            ancestors,
          ),
        );
      }

      return Object.freeze(normalizedItems);
    }

    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      return invalidVersion(
        `${path} must contain only plain JSON objects.`,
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
      return invalidVersion(
        `${path} objects must contain only enumerable string properties.`,
      );
    }

    const normalizedEntries = Object.entries(
      value as Readonly<Record<string, unknown>>,
    ).map(([key, child]) => [
      key,
      normalizeJsonValue(
        child,
        `${path}.${key}`,
        ancestors,
      ),
    ] as const);

    return Object.freeze(
      Object.fromEntries(normalizedEntries),
    );
  } finally {
    ancestors.delete(value);
  }
}

function normalizeJsonObject(
  value: PromptJsonObject,
  field: string,
): PromptJsonObject {
  const normalized = normalizeJsonValue(
    value,
    field,
    new WeakSet(),
  );

  if (!isPromptJsonObject(normalized)) {
    return invalidVersion(`${field} must be a JSON object.`);
  }

  return normalized;
}

function isPromptJsonObject(
  value: PromptJsonValue,
): value is PromptJsonObject {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

export function createPromptDefinition(
  input: CreatePromptDefinitionInput,
): PromptDefinition {
  if (!promptDefinitionStatuses.includes(input.status)) {
    return invalidDefinition(
      "Prompt definition status is invalid.",
      { status: input.status },
    );
  }

  return Object.freeze({
    id: normalizeNonBlank(
      input.id,
      "Prompt definition id",
      invalidDefinition,
    ),
    workspaceId: normalizeNonBlank(
      input.workspaceId,
      "Prompt definition workspaceId",
      invalidDefinition,
    ),
    key: normalizeNonBlank(
      input.key,
      "Prompt definition key",
      invalidDefinition,
    ),
    purpose: normalizeNonBlank(
      input.purpose,
      "Prompt definition purpose",
      invalidDefinition,
    ),
    status: input.status,
    createdAt: normalizeDate(
      input.createdAt,
      "Prompt definition createdAt",
      invalidDefinition,
    ),
  });
}

export function createPromptVersion(
  input: CreatePromptVersionInput,
): PromptVersion {
  if (!promptVersionStatuses.includes(input.status)) {
    return invalidVersion(
      "Prompt version status is invalid.",
      { status: input.status },
    );
  }

  if (
    !Number.isInteger(input.versionNumber) ||
    input.versionNumber < 1
  ) {
    return invalidVersion(
      "Prompt version number must be a positive integer.",
      { versionNumber: input.versionNumber },
    );
  }

  if (!/^[0-9a-f]{64}$/.test(input.contentHash)) {
    return invalidVersion(
      "Prompt version contentHash must be a lowercase SHA-256.",
    );
  }

  const createdAt = normalizeDate(
    input.createdAt,
    "Prompt version createdAt",
    invalidVersion,
  );
  const publishedAt = input.publishedAt === null
    ? null
    : normalizeDate(
        input.publishedAt,
        "Prompt version publishedAt",
        invalidVersion,
      );
  const publishedBy = input.publishedBy === null
    ? null
    : normalizeNonBlank(
        input.publishedBy,
        "Prompt version publishedBy",
        invalidVersion,
      );

  if (
    input.status === "PUBLISHED" &&
    (publishedBy === null || publishedAt === null)
  ) {
    return invalidVersion(
      "A published PromptVersion requires publishedBy and publishedAt.",
    );
  }

  if (
    (input.status === "DRAFT" || input.status === "REVIEW") &&
    (publishedBy !== null || publishedAt !== null)
  ) {
    return invalidVersion(
      "A draft or review PromptVersion cannot contain publication metadata.",
    );
  }

  if (
    (publishedBy === null) !== (publishedAt === null)
  ) {
    return invalidVersion(
      "PromptVersion publication metadata must be complete.",
    );
  }

  if (
    publishedAt !== null &&
    publishedAt.getTime() < createdAt.getTime()
  ) {
    return invalidVersion(
      "Prompt version publishedAt cannot precede createdAt.",
    );
  }

  return Object.freeze({
    id: normalizeNonBlank(
      input.id,
      "Prompt version id",
      invalidVersion,
    ),
    promptDefinitionId: normalizeNonBlank(
      input.promptDefinitionId,
      "Prompt version promptDefinitionId",
      invalidVersion,
    ),
    versionNumber: input.versionNumber,
    status: input.status,
    content: preserveNonBlankText(
      input.content,
      "Prompt version content",
    ),
    inputSchema: normalizeJsonObject(
      input.inputSchema,
      "Prompt version inputSchema",
    ),
    outputSchema: normalizeJsonObject(
      input.outputSchema,
      "Prompt version outputSchema",
    ),
    modelPolicy: normalizeJsonObject(
      input.modelPolicy,
      "Prompt version modelPolicy",
    ),
    contentHash: input.contentHash,
    publishedBy,
    publishedAt,
    createdAt,
  });
}

export function assertPromptVersionIsPublished(
  version: PromptVersion,
): void {
  if (version.status !== "PUBLISHED") {
    throw new DomainError(
      "PROMPT_VERSION_NOT_PUBLISHED",
      "Only a published PromptVersion can be used in production.",
      {
        promptVersionId: version.id,
        status: version.status,
      },
    );
  }
}

export function promptVersionReference(
  version: PromptVersion,
): string {
  assertPromptVersionIsPublished(version);
  return version.id;
}
