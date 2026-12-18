import {
  readFile,
  readdir,
  realpath,
  stat,
} from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";

import {
  validateJsonAgainstSchema,
} from "@mediapilot/application";
import type {
  PromptJsonObject,
  PromptJsonValue,
} from "@mediapilot/domain";

const packageRoot = dirname(
  dirname(dirname(fileURLToPath(import.meta.url))),
);

export const defaultPromptV1Directory = join(
  packageRoot,
  "prompts",
  "v1",
);

export const promptV1Keys = [
  "research.youtube-long.fr",
  "script.youtube-long.fr",
  "metadata.youtube-long.fr",
] as const;

export type PromptV1Key = (typeof promptV1Keys)[number];

export interface PromptSourceFixture {
  readonly path: string;
  readonly value: PromptJsonObject;
}

export interface PromptSourceV1 {
  readonly sourcePath: string;
  readonly key: PromptV1Key;
  readonly version: number;
  readonly status: "DRAFT" | "REVIEW";
  readonly language: "fr-FR";
  readonly purpose: string;
  readonly content: string;
  readonly inputSchema: PromptJsonObject;
  readonly outputSchema: PromptJsonObject;
  readonly modelPolicy: PromptJsonObject;
  readonly fixtures: readonly PromptSourceFixture[];
  readonly changeReason: string;
}

const requiredFields = [
  "key",
  "version",
  "status",
  "language",
  "purpose",
  "input_schema",
  "output_schema",
  "model_policy",
  "tests",
  "change_reason",
] as const;

const allowedFields = new Set<string>(requiredFields);
const maxMarkdownBytes = 128 * 1024;
const maxJsonBytes = 64 * 1024;
const credentialPattern =
  /(?:sk|ghp|github_pat)[_-][a-z0-9_-]{16,}|AIza[a-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*["']?[a-z0-9_-]{12,}/i;

function sourceError(message: string): never {
  throw new Error(`Invalid prompt source: ${message}`);
}

async function readBoundedFile(
  path: string,
  maxBytes: number,
): Promise<string> {
  const metadata = await stat(path);

  if (!metadata.isFile()) {
    return sourceError(`${path} is not a file.`);
  }

  if (metadata.size > maxBytes) {
    return sourceError(
      `${path} exceeds the ${maxBytes}-byte limit.`,
    );
  }

  const bytes = await readFile(path);

  if (
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return sourceError(`${path} must not contain a UTF-8 BOM.`);
  }

  let value: string;

  try {
    value = new TextDecoder("utf-8", {
      fatal: true,
    }).decode(bytes);
  } catch {
    return sourceError(`${path} must be valid UTF-8.`);
  }

  if (credentialPattern.test(value)) {
    return sourceError(
      `${path} contains a credential-like value.`,
    );
  }

  return value;
}

async function assertRealPathWithinDirectory(
  promptDirectory: string,
  path: string,
  label: string,
): Promise<void> {
  const [realPromptDirectory, realTarget] = await Promise.all([
    realpath(promptDirectory),
    realpath(path),
  ]);
  const realRelativePath = relative(
    realPromptDirectory,
    realTarget,
  );

  if (
    realRelativePath === "" ||
    realRelativePath.startsWith("..") ||
    isAbsolute(realRelativePath)
  ) {
    return sourceError(
      `${label} resolves outside the prompt directory.`,
    );
  }
}

function resolveReference(
  promptDirectory: string,
  sourcePath: string,
  reference: string,
): string {
  if (isAbsolute(reference)) {
    return sourceError(
      `absolute reference ${reference} is forbidden.`,
    );
  }

  const resolved = resolve(dirname(sourcePath), reference);
  const relativePath = relative(promptDirectory, resolved);

  if (
    relativePath === "" ||
    relativePath.startsWith("..") ||
    isAbsolute(relativePath)
  ) {
    return sourceError(
      `reference ${reference} escapes the prompt directory.`,
    );
  }

  return resolved;
}

function parseJsonObject(
  raw: string,
  path: string,
): PromptJsonObject {
  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return sourceError(`${path} contains invalid JSON.`);
  }

  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return sourceError(`${path} must contain a JSON object.`);
  }

  return value as PromptJsonObject;
}

async function loadJsonReference(
  promptDirectory: string,
  sourcePath: string,
  reference: string,
): Promise<PromptJsonObject> {
  const path = resolveReference(
    promptDirectory,
    sourcePath,
    reference,
  );

  try {
    await assertRealPathWithinDirectory(
      promptDirectory,
      path,
      `reference ${reference}`,
    );
    return parseJsonObject(
      await readBoundedFile(path, maxJsonBytes),
      path,
    );
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return sourceError(
        `referenced JSON file ${reference} does not exist.`,
      );
    }

    throw error;
  }
}

function isJsonObject(
  value: unknown,
): value is PromptJsonObject {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function stringArray(
  value: PromptJsonValue | undefined,
  path: string,
): readonly string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    return sourceError(`${path} must be an array of strings.`);
  }

  return value;
}

function validateFixture(
  fixture: PromptJsonObject,
  inputSchema: PromptJsonObject,
  outputSchema: PromptJsonObject,
  path: string,
): void {
  if (
    typeof fixture.name !== "string" ||
    fixture.name.trim() === "" ||
    !isJsonObject(fixture.input)
  ) {
    return sourceError(
      `${path} must contain a name and an input object.`,
    );
  }

  const validation = validateJsonAgainstSchema(
    fixture.input,
    inputSchema,
  );

  if (!validation.valid) {
    const issue = validation.issues[0];
    return sourceError(
      `${path}.input is invalid${issue ? ` (${issue.path}: ${issue.message})` : "."}`,
    );
  }

  const expectedRequiredProperties = stringArray(
    fixture.expectedRequiredProperties,
    `${path}.expectedRequiredProperties`,
  );
  const outputRequired = stringArray(
    outputSchema.required,
    `${path} output schema required`,
  );

  if (
    new Set(expectedRequiredProperties).size !==
      expectedRequiredProperties.length ||
    [...expectedRequiredProperties].sort().join("\u0000") !==
      [...outputRequired].sort().join("\u0000")
  ) {
    return sourceError(
      `${path} expected properties must exactly match the output schema requirements.`,
    );
  }
}

function parseFrontmatter(raw: string): {
  readonly fields: ReadonlyMap<string, string>;
  readonly content: string;
} {
  const normalized = raw.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");

  if (lines[0] !== "---") {
    return sourceError(
      "frontmatter must start with an exact --- line.",
    );
  }

  const closingIndex = lines.indexOf("---", 1);

  if (closingIndex < 0) {
    return sourceError("frontmatter closing --- is missing.");
  }

  const fields = new Map<string, string>();

  for (const line of lines.slice(1, closingIndex)) {
    const match = /^([a-z_]+):[ ]+(.+)$/.exec(line);

    if (!match) {
      return sourceError(
        `frontmatter line is ambiguous: ${line}`,
      );
    }

    const name = match[1];
    const value = match[2];

    if (!name || value === undefined) {
      return sourceError("frontmatter line could not be parsed.");
    }

    if (!allowedFields.has(name)) {
      return sourceError(
        `unknown frontmatter field ${name}.`,
      );
    }

    if (fields.has(name)) {
      return sourceError(
        `duplicate frontmatter field ${name}.`,
      );
    }

    fields.set(name, value.trim());
  }

  for (const field of requiredFields) {
    if (!fields.has(field)) {
      return sourceError(
        `required frontmatter field ${field} is missing.`,
      );
    }
  }

  const content = lines
    .slice(closingIndex + 1)
    .join("\n")
    .trim();

  if (content === "") {
    return sourceError("prompt content must not be empty.");
  }

  return { fields, content };
}

function requiredField(
  fields: ReadonlyMap<string, string>,
  name: string,
): string {
  const value = fields.get(name);

  if (value === undefined || value.trim() === "") {
    return sourceError(`field ${name} must not be blank.`);
  }

  return value;
}

function parseFixtureReferences(value: string): string[] {
  let references: unknown;

  try {
    references = JSON.parse(value);
  } catch {
    return sourceError("tests must be a JSON array of paths.");
  }

  if (
    !Array.isArray(references) ||
    references.length === 0 ||
    !references.every(
      (item) =>
        typeof item === "string" &&
        item.trim() !== "",
    )
  ) {
    return sourceError(
      "tests must contain at least one non-blank fixture path.",
    );
  }

  return references;
}

function isPromptV1Key(value: string): value is PromptV1Key {
  return promptV1Keys.some((key) => key === value);
}

export async function loadPromptSourceV1(
  sourcePath: string,
  promptDirectory = defaultPromptV1Directory,
): Promise<PromptSourceV1> {
  const absolutePromptDirectory = resolve(promptDirectory);
  const absoluteSourcePath = resolve(sourcePath);
  const sourceRelativePath = relative(
    absolutePromptDirectory,
    absoluteSourcePath,
  );

  if (
    sourceRelativePath === "" ||
    sourceRelativePath.startsWith("..") ||
    isAbsolute(sourceRelativePath)
  ) {
    return sourceError(
      `source ${sourcePath} is outside the prompt directory.`,
    );
  }

  await assertRealPathWithinDirectory(
    absolutePromptDirectory,
    absoluteSourcePath,
    `source ${sourcePath}`,
  );

  const raw = await readBoundedFile(
    absoluteSourcePath,
    maxMarkdownBytes,
  );
  const { fields, content } = parseFrontmatter(raw);
  const key = requiredField(fields, "key");

  if (!isPromptV1Key(key)) {
    return sourceError(`unsupported v1 prompt key ${key}.`);
  }

  const version = Number(requiredField(fields, "version"));

  if (!Number.isInteger(version) || version < 1) {
    return sourceError("version must be a positive integer.");
  }

  const localStatus = requiredField(fields, "status");

  if (localStatus === "published") {
    return sourceError(
      "a local source cannot declare itself published.",
    );
  }

  if (localStatus !== "draft" && localStatus !== "review") {
    return sourceError("status must be draft or review.");
  }

  const language = requiredField(fields, "language");

  if (language !== "fr-FR") {
    return sourceError("language must be fr-FR for prompts v1.");
  }

  const inputSchema = await loadJsonReference(
    absolutePromptDirectory,
    absoluteSourcePath,
    requiredField(fields, "input_schema"),
  );
  const outputSchema = await loadJsonReference(
    absolutePromptDirectory,
    absoluteSourcePath,
    requiredField(fields, "output_schema"),
  );
  const modelPolicy = await loadJsonReference(
    absolutePromptDirectory,
    absoluteSourcePath,
    requiredField(fields, "model_policy"),
  );
  const fixtureReferences = parseFixtureReferences(
    requiredField(fields, "tests"),
  );
  const fixtures = await Promise.all(
    fixtureReferences.map(async (reference) => ({
      path: reference,
      value: await loadJsonReference(
        absolutePromptDirectory,
        absoluteSourcePath,
        reference,
      ),
    })),
  );

  fixtures.forEach((fixture) => {
    validateFixture(
      fixture.value,
      inputSchema,
      outputSchema,
      fixture.path,
    );
  });

  return Object.freeze({
    sourcePath: absoluteSourcePath,
    key,
    version,
    status: localStatus === "review" ? "REVIEW" : "DRAFT",
    language,
    purpose: requiredField(fields, "purpose"),
    content,
    inputSchema,
    outputSchema,
    modelPolicy,
    fixtures: Object.freeze(fixtures),
    changeReason: requiredField(fields, "change_reason"),
  });
}

export async function loadPromptSourcesV1(
  promptDirectory = defaultPromptV1Directory,
): Promise<readonly PromptSourceV1[]> {
  const files = (await readdir(promptDirectory))
    .filter((file) => file.endsWith(".md"))
    .sort();
  const sources = await Promise.all(
    files.map((file) =>
      loadPromptSourceV1(
        join(promptDirectory, file),
        promptDirectory,
      ),
    ),
  );
  const keys = sources.map((source) => source.key).sort();
  const expectedKeys = [...promptV1Keys].sort();

  if (
    keys.length !== expectedKeys.length ||
    keys.some((key, index) => key !== expectedKeys[index])
  ) {
    return sourceError(
      "the v1 directory must contain exactly Research, Script and Metadata sources.",
    );
  }

  return Object.freeze(sources);
}
