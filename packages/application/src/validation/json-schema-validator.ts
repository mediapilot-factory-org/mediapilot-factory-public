import type {
  PromptJsonObject,
  PromptJsonValue,
} from "@mediapilot/domain";

export interface JsonSchemaValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface JsonSchemaValidationResult {
  readonly valid: boolean;
  readonly value?: PromptJsonValue;
  readonly issues: readonly JsonSchemaValidationIssue[];
  readonly issuesTruncated: boolean;
}

export interface JsonSchemaValidationOptions {
  readonly maxIssues?: number;
}

const defaultMaxIssues = 50;

function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);

  return (
    prototype === Object.prototype ||
    prototype === null
  );
}

function isSchemaObject(
  value: unknown,
): value is PromptJsonObject {
  return isPlainObject(value);
}

function childPath(path: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `${path}.${key}`
    : `${path}[${JSON.stringify(key)}]`;
}

function normalizeJsonValue(
  value: unknown,
  path: string,
  ancestors: Set<object>,
  addIssue: (
    path: string,
    code: string,
    message: string,
  ) => void,
): PromptJsonValue | undefined {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      addIssue(
        path,
        "JSON_NON_FINITE_NUMBER",
        "A JSON number must be finite.",
      );
      return undefined;
    }

    return value;
  }

  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      addIssue(path, "JSON_CYCLE", "A JSON value must not be cyclic.");
      return undefined;
    }

    ancestors.add(value);
    const normalized: PromptJsonValue[] = [];
    const ownKeys = Reflect.ownKeys(value);
    const arrayIndexKeys: string[] = [];

    for (const key of ownKeys) {
      if (typeof key === "symbol") {
        addIssue(
          path,
          "JSON_SYMBOL_PROPERTY",
          "A JSON array must not contain symbol properties.",
        );
        continue;
      }

      if (key === "length") {
        continue;
      }

      const index = Number(key);
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= value.length ||
        String(index) !== key
      ) {
        addIssue(
          childPath(path, key),
          "JSON_ARRAY_PROPERTY",
          "A JSON array must not contain additional properties.",
        );
        continue;
      }

      arrayIndexKeys.push(key);

      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined) {
        addIssue(
          `${path}[${index}]`,
          "JSON_UNSAFE_VALUE",
          "A JSON array property descriptor is invalid.",
        );
      } else if (!descriptor.enumerable) {
        addIssue(
          `${path}[${index}]`,
          "JSON_NON_ENUMERABLE_PROPERTY",
          "A JSON array element must be enumerable.",
        );
      } else if (!("value" in descriptor)) {
        addIssue(
          `${path}[${index}]`,
          "JSON_ACCESSOR_PROPERTY",
          "A JSON array must not contain accessors.",
        );
      }
    }

    if (arrayIndexKeys.length !== value.length) {
      addIssue(
        path,
        "JSON_SPARSE_ARRAY",
        "A JSON array must not contain empty slots.",
      );
      ancestors.delete(value);
      return Object.freeze(normalized);
    }

    for (let index = 0; index < value.length; index += 1) {
      const key = String(index);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined) {
        throw new Error("A dense array index descriptor is missing");
      }
      if (!descriptor.enumerable || !("value" in descriptor)) {
        continue;
      }

      const child = normalizeJsonValue(
        descriptor.value,
        `${path}[${index}]`,
        ancestors,
        addIssue,
      );

      if (child !== undefined) {
        normalized.push(child);
      }
    }
    ancestors.delete(value);
    return Object.freeze(normalized);
  }

  if (!isPlainObject(value)) {
    addIssue(
      path,
      "JSON_UNSAFE_VALUE",
      "A JSON object must use the standard object prototype.",
    );
    return undefined;
  }

  if (ancestors.has(value)) {
    addIssue(path, "JSON_CYCLE", "A JSON value must not be cyclic.");
    return undefined;
  }

  ancestors.add(value);
  const entries: Array<readonly [string, PromptJsonValue]> = [];
  const ownKeys = Reflect.ownKeys(value);

  for (const key of ownKeys) {
    if (typeof key === "symbol") {
      addIssue(
        path,
        "JSON_SYMBOL_PROPERTY",
        "A JSON object must not contain symbol properties.",
      );
    }
  }

  const stringKeys = ownKeys
    .filter((key): key is string => typeof key === "string")
    .sort();

  for (const key of stringKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      addIssue(
        childPath(path, key),
        "JSON_UNSAFE_VALUE",
        "A JSON object property descriptor is invalid.",
      );
      continue;
    }
    if (!descriptor.enumerable) {
      addIssue(
        childPath(path, key),
        "JSON_NON_ENUMERABLE_PROPERTY",
        "A JSON object property must be enumerable.",
      );
      continue;
    }
    if (!("value" in descriptor)) {
      addIssue(
        childPath(path, key),
        "JSON_ACCESSOR_PROPERTY",
        "A JSON object must not contain accessors.",
      );
      continue;
    }

    const child = normalizeJsonValue(
      descriptor.value,
      childPath(path, key),
      ancestors,
      addIssue,
    );

    if (child !== undefined) {
      entries.push([key, child]);
    }
  }

  ancestors.delete(value);
  return Object.freeze(Object.fromEntries(entries));
}

function schemaStringArray(
  value: PromptJsonValue | undefined,
): readonly string[] | null {
  return Array.isArray(value) &&
    value.every((item) => typeof item === "string")
    ? value
    : null;
}

function schemaBound(
  value: PromptJsonValue | undefined,
  name: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new Error(`The published JSON schema ${name} bound is malformed`);
  }

  return value;
}

function schemaPattern(value: PromptJsonValue | undefined): RegExp | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string" || value === "") {
    throw new Error("The published JSON schema pattern is malformed");
  }

  try {
    return new RegExp(value, "u");
  } catch {
    throw new Error("The published JSON schema pattern is malformed");
  }
}

export function validateJsonAgainstSchema(
  input: unknown,
  schema: PromptJsonObject,
  options: JsonSchemaValidationOptions = {},
): JsonSchemaValidationResult {
  const maxIssues = options.maxIssues ?? defaultMaxIssues;

  if (!Number.isSafeInteger(maxIssues) || maxIssues < 1) {
    throw new Error("maxIssues must be a positive safe integer");
  }

  const issues: JsonSchemaValidationIssue[] = [];
  let issuesTruncated = false;
  const addIssue = (
    path: string,
    code: string,
    message: string,
  ): void => {
    if (issues.length < maxIssues) {
      issues.push(Object.freeze({ path, code, message }));
    } else {
      issuesTruncated = true;
    }
  };
  let decoded: unknown = input;

  if (typeof input === "string") {
    try {
      decoded = JSON.parse(input);
    } catch {
      addIssue(
        "$",
        "JSON_PARSE_FAILED",
        "The output must be one exact JSON document.",
      );
    }
  }

  const value = issues.length === 0
    ? normalizeJsonValue(decoded, "$", new Set(), addIssue)
    : undefined;

  const visit = (
    current: PromptJsonValue,
    currentSchema: PromptJsonObject,
    path: string,
  ): void => {
    if (
      Object.hasOwn(currentSchema, "const") &&
      current !== currentSchema.const
    ) {
      addIssue(path, "SCHEMA_CONST", "The value does not match the required constant.");
    }

    const type = currentSchema.type;

    if (type === undefined && Object.hasOwn(currentSchema, "const")) {
      return;
    }

    if (type === "object") {
      if (!isPlainObject(current)) {
        addIssue(path, "SCHEMA_TYPE", "The value must be an object.");
        return;
      }

      const propertiesValue = currentSchema.properties;
      const properties: PromptJsonObject | null = propertiesValue === undefined
        ? Object.freeze({})
        : isSchemaObject(propertiesValue)
          ? propertiesValue
          : null;
      const required = currentSchema.required === undefined
        ? Object.freeze([])
        : schemaStringArray(currentSchema.required);

      if (properties === null || required === null) {
        throw new Error("The published JSON schema is malformed");
      }

      for (const key of required) {
        if (!Object.hasOwn(current, key)) {
          addIssue(
            childPath(path, key),
            "SCHEMA_REQUIRED",
            "A required property is missing.",
          );
        }
      }

      for (const key of Object.keys(current).sort()) {
        const childSchema = properties[key];

        if (childSchema === undefined) {
          if (currentSchema.additionalProperties === false) {
            addIssue(
              childPath(path, key),
              "SCHEMA_ADDITIONAL_PROPERTY",
              "The property is not allowed.",
            );
          }
          continue;
        }

        if (!isSchemaObject(childSchema)) {
          throw new Error("The published JSON schema is malformed");
        }

        const child = current[key];
        if (child !== undefined) {
          visit(child, childSchema, childPath(path, key));
        }
      }
      return;
    }

    if (type === "array") {
      if (!Array.isArray(current)) {
        addIssue(path, "SCHEMA_TYPE", "The value must be an array.");
        return;
      }

      const minItems = schemaBound(currentSchema.minItems, "minItems");
      const maxItems = schemaBound(currentSchema.maxItems, "maxItems");

      if (minItems !== undefined && current.length < minItems) {
        addIssue(path, "SCHEMA_MIN_ITEMS", "The array contains too few items.");
      }
      if (maxItems !== undefined && current.length > maxItems) {
        addIssue(path, "SCHEMA_MAX_ITEMS", "The array contains too many items.");
      }
      if (
        minItems !== undefined &&
        maxItems !== undefined &&
        minItems > maxItems
      ) {
        throw new Error("The published JSON schema array bounds are malformed");
      }

      const itemSchema = currentSchema.items;
      if (!isSchemaObject(itemSchema)) {
        throw new Error("The published JSON schema is malformed");
      }

      current.forEach((child, index) => {
        visit(child, itemSchema, `${path}[${index}]`);
      });
      return;
    }

    if (type === "string") {
      if (typeof current !== "string") {
        addIssue(path, "SCHEMA_TYPE", "The value must be a string.");
        return;
      }

      const minLength = schemaBound(currentSchema.minLength, "minLength");
      const maxLength = schemaBound(currentSchema.maxLength, "maxLength");

      if (minLength !== undefined && current.length < minLength) {
        addIssue(path, "SCHEMA_MIN_LENGTH", "The string is too short.");
      }
      if (maxLength !== undefined && current.length > maxLength) {
        addIssue(path, "SCHEMA_MAX_LENGTH", "The string is too long.");
      }
      if (
        minLength !== undefined &&
        maxLength !== undefined &&
        minLength > maxLength
      ) {
        throw new Error("The published JSON schema string bounds are malformed");
      }

      const pattern = schemaPattern(currentSchema.pattern);
      if (pattern !== undefined && !pattern.test(current)) {
        addIssue(path, "SCHEMA_PATTERN", "The string does not match the required pattern.");
      }
      return;
    }

    if (type === "number" || type === "integer") {
      if (
        typeof current !== "number" ||
        !Number.isFinite(current) ||
        (type === "integer" && !Number.isInteger(current))
      ) {
        addIssue(path, "SCHEMA_TYPE", `The value must be a finite ${type}.`);
        return;
      }

      if (
        typeof currentSchema.minimum === "number" &&
        current < currentSchema.minimum
      ) {
        addIssue(path, "SCHEMA_MINIMUM", "The number is below the minimum.");
      }

      if (
        typeof currentSchema.maximum === "number" &&
        current > currentSchema.maximum
      ) {
        addIssue(path, "SCHEMA_MAXIMUM", "The number exceeds the maximum.");
      }
      return;
    }

    if (type === "boolean") {
      if (typeof current !== "boolean") {
        addIssue(path, "SCHEMA_TYPE", "The value must be a boolean.");
      }
      return;
    }

    addIssue(path, "SCHEMA_UNSUPPORTED", "The schema uses an unsupported type.");
  };

  if (value !== undefined) {
    visit(value, schema, "$");
  }

  issues.sort((left, right) =>
    left.path.localeCompare(right.path) ||
    left.code.localeCompare(right.code) ||
    left.message.localeCompare(right.message),
  );

  return Object.freeze({
    valid: issues.length === 0 && !issuesTruncated,
    ...(value === undefined || issues.length > 0 || issuesTruncated
      ? {}
      : { value }),
    issues: Object.freeze(issues),
    issuesTruncated,
  });
}
