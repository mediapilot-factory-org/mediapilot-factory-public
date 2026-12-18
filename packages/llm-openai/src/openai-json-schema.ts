import {
  LLMProviderError,
  type LLMStructuredOutputSchema,
} from "@mediapilot/application";

type JsonSchema =
  Readonly<Record<string, unknown>>;

const removedMetadata =
  new Set(["$id", "$schema", "$comment"]);

const unsupportedKeywords =
  new Set([
    "allOf",
    "oneOf",
    "not",
    "dependentRequired",
    "dependentSchemas",
    "if",
    "then",
    "else",
  ]);

function schemaError(
  code:
    | "OPENAI_JSON_SCHEMA_INVALID"
    | "OPENAI_JSON_SCHEMA_NOT_STRICT"
    | "OPENAI_JSON_SCHEMA_UNSUPPORTED",
  message: string,
): LLMProviderError {
  return new LLMProviderError({
    classification: "VALIDATION",
    code,
    message,
  });
}

function invalidSchema(): never {
  throw schemaError(
    "OPENAI_JSON_SCHEMA_INVALID",
    "The structured output JSON Schema is invalid.",
  );
}

function unsupportedSchema(): never {
  throw schemaError(
    "OPENAI_JSON_SCHEMA_UNSUPPORTED",
    "The structured output JSON Schema uses an unsupported construction.",
  );
}

function isRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false;
  }

  const prototype =
    Object.getPrototypeOf(value);

  return (
    prototype === Object.prototype ||
    prototype === null
  );
}

function cloneJsonValue(
  value: unknown,
  ancestors: WeakSet<object>,
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return invalidSchema();
    }

    return value;
  }

  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      return invalidSchema();
    }

    ancestors.add(value);

    try {
      return value.map((item) =>
        cloneJsonValue(item, ancestors)
      );
    }
    finally {
      ancestors.delete(value);
    }
  }

  if (!isRecord(value)) {
    return invalidSchema();
  }

  if (ancestors.has(value)) {
    return invalidSchema();
  }

  ancestors.add(value);

  try {
    return Object.fromEntries(
      Object.entries(value).map(
        ([key, item]) => [
          key,
          cloneJsonValue(item, ancestors),
        ],
      ),
    );
  }
  finally {
    ancestors.delete(value);
  }
}

function cloneSchemaMap(
  value: unknown,
  ancestors: WeakSet<object>,
): JsonSchema {
  if (!isRecord(value)) {
    return invalidSchema();
  }

  return Object.fromEntries(
    Object.entries(value).map(
      ([key, schema]) => [
        key,
        cloneSchema(schema, ancestors),
      ],
    ),
  );
}

function cloneSchemaArray(
  value: unknown,
  ancestors: WeakSet<object>,
): readonly JsonSchema[] {
  if (
    !Array.isArray(value) ||
    value.length === 0
  ) {
    return invalidSchema();
  }

  return value.map((schema) =>
    cloneSchema(schema, ancestors)
  );
}

function objectTypeDeclared(
  value: unknown,
): boolean {
  return (
    value === "object" ||
    (
      Array.isArray(value) &&
      value.includes("object")
    )
  );
}

function validateStrictObject(
  schema: JsonSchema,
): void {
  const properties = schema["properties"];
  const required = schema["required"];

  if (
    !isRecord(properties) ||
    schema["additionalProperties"] !== false ||
    !Array.isArray(required) ||
    !required.every(
      (key): key is string =>
        typeof key === "string",
    )
  ) {
    throw schemaError(
      "OPENAI_JSON_SCHEMA_NOT_STRICT",
      "Every object in the OpenAI JSON Schema must define properties, require every property, and disable additional properties.",
    );
  }

  const propertyNames =
    Object.keys(properties);

  if (
    required.length !== propertyNames.length ||
    new Set(required).size !== required.length ||
    propertyNames.some(
      (key) => !required.includes(key),
    )
  ) {
    throw schemaError(
      "OPENAI_JSON_SCHEMA_NOT_STRICT",
      "Every object in the OpenAI JSON Schema must define properties, require every property, and disable additional properties.",
    );
  }
}

function cloneSchema(
  value: unknown,
  ancestors: WeakSet<object>,
): JsonSchema {
  if (!isRecord(value)) {
    return invalidSchema();
  }

  if (ancestors.has(value)) {
    return invalidSchema();
  }

  if (
    Object.keys(value).some(
      (key) => unsupportedKeywords.has(key),
    )
  ) {
    return unsupportedSchema();
  }

  if (objectTypeDeclared(value["type"])) {
    validateStrictObject(value);
  }

  ancestors.add(value);

  try {
    const entries: Array<
      readonly [string, unknown]
    > = [];

    for (const [key, item] of Object.entries(value)) {
      if (removedMetadata.has(key)) {
        continue;
      }

      if (
        key === "properties" ||
        key === "$defs" ||
        key === "definitions"
      ) {
        entries.push([
          key,
          cloneSchemaMap(item, ancestors),
        ]);
        continue;
      }

      if (key === "items") {
        if (Array.isArray(item)) {
          return unsupportedSchema();
        }

        entries.push([
          key,
          cloneSchema(item, ancestors),
        ]);
        continue;
      }

      if (key === "anyOf") {
        entries.push([
          key,
          cloneSchemaArray(item, ancestors),
        ]);
        continue;
      }

      entries.push([
        key,
        cloneJsonValue(item, ancestors),
      ]);
    }

    return Object.fromEntries(entries);
  }
  finally {
    ancestors.delete(value);
  }
}

export function deriveOpenAIJsonSchema(
  source: JsonSchema,
): JsonSchema {
  if (!isRecord(source)) {
    return invalidSchema();
  }

  if (
    source["type"] !== "object" ||
    "anyOf" in source
  ) {
    throw schemaError(
      "OPENAI_JSON_SCHEMA_NOT_STRICT",
      "The OpenAI JSON Schema root must be an object.",
    );
  }

  return cloneSchema(
    source,
    new WeakSet<object>(),
  );
}

export function createOpenAIJsonSchemaName(
  outputSchema:
    Pick<
      LLMStructuredOutputSchema<unknown>,
      "name" | "version"
    >,
): string {
  if (
    !Number.isSafeInteger(outputSchema.version) ||
    outputSchema.version < 1
  ) {
    return invalidSchema();
  }

  const versionSuffix =
    `_v${String(outputSchema.version)}`;

  let base = outputSchema.name
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");

  if (base === "") {
    base = "structured_output";
  }

  const name =
    base.endsWith(versionSuffix)
      ? base
      : `${base}${versionSuffix}`;

  if (name.length <= 64) {
    return name;
  }

  const maximumBaseLength =
    64 - versionSuffix.length;

  const truncatedBase = (
    base.endsWith(versionSuffix)
      ? base.slice(
          0,
          -versionSuffix.length,
        )
      : base
  )
    .slice(0, maximumBaseLength)
    .replace(/_+$/gu, "");

  return `${truncatedBase}${versionSuffix}`;
}
