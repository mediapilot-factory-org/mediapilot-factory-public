import { createHash } from "node:crypto";

import {
  DomainError,
  type PromptJsonObject,
} from "@mediapilot/domain";

export interface PromptVersionPayload {
  readonly content: string;
  readonly inputSchema: PromptJsonObject;
  readonly outputSchema: PromptJsonObject;
  readonly modelPolicy: PromptJsonObject;
}

function compareEntries(
  left: readonly [string, unknown],
  right: readonly [string, unknown],
): number {
  if (left[0] < right[0]) {
    return -1;
  }

  if (left[0] > right[0]) {
    return 1;
  }

  return 0;
}

function invalidJson(message: string): never {
  throw new DomainError(
    "PROMPT_INVALID_VERSION",
    message,
  );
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
      return invalidJson(
        "Prompt payload numbers must be finite.",
      );
    }

    return JSON.stringify(value);
  }

  if (typeof value !== "object") {
    return invalidJson(
      "Prompt payload must contain only JSON-compatible values.",
    );
  }

  if (ancestors.has(value)) {
    return invalidJson(
      "Prompt payload must not contain circular references.",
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
        return invalidJson(
          "Prompt payload arrays must not contain extra properties.",
        );
      }

      const items: string[] = [];

      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          return invalidJson(
            "Prompt payload must not contain sparse arrays.",
          );
        }

        items.push(canonicalizeJson(value[index], ancestors));
      }

      return `[${items.join(",")}]`;
    }

    const prototype = Object.getPrototypeOf(value);

    if (
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      return invalidJson(
        "Prompt payload must contain only plain JSON objects.",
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
      return invalidJson(
        "Prompt payload objects must contain only enumerable string properties.",
      );
    }

    const entries = Object.entries(
      value as Readonly<Record<string, unknown>>,
    ).sort(compareEntries);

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

export function canonicalizePromptVersionPayload(
  payload: PromptVersionPayload,
): string {
  if (payload.content.trim() === "") {
    throw new DomainError(
      "PROMPT_INVALID_VERSION",
      "Prompt content must not be blank.",
    );
  }

  return canonicalizeJsonValue(
    {
      content: payload.content,
      inputSchema: payload.inputSchema,
      outputSchema: payload.outputSchema,
      modelPolicy: payload.modelPolicy,
    },
  );
}

export function canonicalizeJsonValue(
  value: unknown,
): string {
  return canonicalizeJson(value, new WeakSet());
}

export function computePromptContentHash(
  payload: PromptVersionPayload,
): string {
  return createHash("sha256")
    .update(
      canonicalizePromptVersionPayload(payload),
      "utf8",
    )
    .digest("hex");
}
