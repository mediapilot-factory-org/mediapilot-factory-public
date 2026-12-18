import assert from "node:assert/strict";
import test from "node:test";

import type { PromptJsonObject } from "@mediapilot/domain";

import {
  validateJsonAgainstSchema,
} from "../../src/index.js";

const schema: PromptJsonObject = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: Object.freeze(["items", "text"]),
  properties: Object.freeze({
    text: Object.freeze({
      type: "string",
      minLength: 3,
      maxLength: 5,
      pattern: "^[A-Z]+$",
    }),
    items: Object.freeze({
      type: "array",
      minItems: 1,
      maxItems: 2,
      items: Object.freeze({
        type: "integer",
      }),
    }),
  }),
});

const properties = schema.properties as PromptJsonObject;

test("enforces maxLength, maxItems and pattern in the local validator", () => {
  const tooLong = validateJsonAgainstSchema(
    { text: "ABCDEF", items: [1] },
    schema,
  );
  assert.deepEqual(
    tooLong.issues.map((issue) => issue.code),
    ["SCHEMA_MAX_LENGTH"],
  );

  const pattern = validateJsonAgainstSchema(
    { text: "AbC", items: [1] },
    schema,
  );
  assert.deepEqual(
    pattern.issues.map((issue) => issue.code),
    ["SCHEMA_PATTERN"],
  );

  const tooMany = validateJsonAgainstSchema(
    { text: "ABCDE", items: [1, 2, 3] },
    schema,
  );
  assert.deepEqual(
    tooMany.issues.map((issue) => issue.code),
    ["SCHEMA_MAX_ITEMS"],
  );

  const valid = validateJsonAgainstSchema(
    { text: "ABCDE", items: [1, 2] },
    schema,
  );
  assert.equal(valid.valid, true);
});

test("rejects malformed bounded schema constraints before accepting data", () => {
  assert.throws(
    () => validateJsonAgainstSchema(
      { text: "ABC", items: [1] },
      {
        ...schema,
        properties: {
          ...properties,
          text: {
            type: "string",
            minLength: 5,
            maxLength: 3,
          },
        },
      },
    ),
    /string bounds are malformed/u,
  );

  assert.throws(
    () => validateJsonAgainstSchema(
      { text: "ABC", items: [1] },
      {
        ...schema,
        properties: {
          ...properties,
          text: {
            type: "string",
            pattern: "[",
          },
        },
      },
    ),
    /pattern is malformed/u,
  );
});
