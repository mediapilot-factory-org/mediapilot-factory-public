import assert from "node:assert/strict";
import {
  readFile,
} from "node:fs/promises";
import { test } from "node:test";

interface ScriptModelPolicy {
  readonly scriptTargetWords: Readonly<{
    readonly minimum: number;
    readonly maximum: number;
  }>;
}

const promptUrl = new URL(
  "../../../packages/db/prompts/v1/script.youtube-long.fr.md",
  import.meta.url,
);

const schemaUrl = new URL(
  "../../../packages/db/prompts/v1/schemas/script-output.v1.json",
  import.meta.url,
);

const policyUrl = new URL(
  "../../../packages/db/prompts/v1/policies/glm-5.2-structured.v1.json",
  import.meta.url,
);

function normalize(value: string): string {
  return value
    .replace(/\r\n/gu, "\n")
    .trim();
}

test("the published Script prompt embeds the exact JSON schema", async () => {
  const [prompt, schema] = await Promise.all([
    readFile(promptUrl, "utf8"),
    readFile(schemaUrl, "utf8"),
  ]);

  assert.match(
    prompt,
    /GENERATED: script-output\.v1 schema contract/u,
  );

  assert.ok(
    normalize(prompt).includes(
      normalize(schema),
    ),
  );
});

test("the published Script prompt exposes the local semantic constraints", async () => {
  const [prompt, rawPolicy] = await Promise.all([
    readFile(promptUrl, "utf8"),
    readFile(policyUrl, "utf8"),
  ]);

  const policy =
    JSON.parse(rawPolicy) as ScriptModelPolicy;

  const minimumWords =
    policy.scriptTargetWords.minimum;

  const maximumWords =
    policy.scriptTargetWords.maximum;

  assert.equal(minimumWords, 900);
  assert.equal(maximumWords, 1300);

  assert.match(
    prompt,
    new RegExp(
      `entre ${minimumWords} et 1 300 mots`,
      "u",
    ),
  );

  assert.match(
    prompt,
    /hook, toutes les propriétés sections\[\]\.narration et la conclusion/u,
  );

  assert.match(
    prompt,
    /metadata\.wordCount doit être exactement égal au nombre réel de mots/u,
  );

  assert.match(
    prompt,
    /metadata\.estimatedDurationSeconds doit être un entier compris entre 360 et 480/u,
  );

  assert.match(
    prompt,
    /Lors d’une réparation, retourne à nouveau le document JSON complet/u,
  );
});
