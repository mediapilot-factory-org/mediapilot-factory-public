import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PublishPromptVersion,
  createPromptDefinitionId,
  createPromptVersionId,
  type StoredPromptVersion,
} from "@mediapilot/application";
import type { Pool } from "pg";

import {
  PostgresPromptVersionRepository,
} from "./postgres-prompt-version.repository.js";
import {
  loadPromptSourceV1,
  type PromptSourceV1,
} from "./prompt-source.js";

const packageRoot = dirname(
  dirname(dirname(fileURLToPath(import.meta.url))),
);

export const defaultScriptPromptV6Directory = join(
  packageRoot,
  "prompts",
  "v6",
);
export const scriptPromptV6Key = "script.youtube-long.fr" as const;
export const scriptPromptV6VersionNumber = 6 as const;
export const scriptPromptV6ProviderFamily = "OpenAI" as const;
export const scriptPromptV6Model = "GPT-5.6 Luna" as const;
export const scriptPromptV6NarrativeMinimumCharacters = 40 as const;
export const scriptPromptV6NarrativeMaximumCharacters = 110 as const;
export const scriptPromptV6NarrativeMinimumTokens = 5 as const;
export const scriptPromptV6MinimumSections = 64 as const;
export const scriptPromptV6MaximumSections = 80 as const;
export const scriptPromptV6NarrativePattern =
  "^(?:[A-Za-zÀ-ÖØ-öø-ÿŒœŸ0-9.,;:!?…'’\"«»()/–—-]{1,24} ){4,}[A-Za-zÀ-ÖØ-öø-ÿŒœŸ0-9.,;:!?…'’\"«»()/–—-]{1,24}$" as const;

export interface PublishScriptPromptV6Options {
  readonly workspaceId: string;
  readonly publishedBy: string;
  readonly publishedAt?: Date;
  readonly promptDirectory?: string;
}

function object(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Script PromptVersion v6 output schema is malformed.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function narrativeSchemaMatches(
  value: Readonly<Record<string, unknown>>,
): boolean {
  return (
    value["minLength"] === scriptPromptV6NarrativeMinimumCharacters &&
    value["maxLength"] === scriptPromptV6NarrativeMaximumCharacters &&
    value["pattern"] === scriptPromptV6NarrativePattern
  );
}

function assertRenderSafeOutputSchema(source: PromptSourceV1): void {
  const properties = object(source.outputSchema["properties"]);
  const hook = object(properties["hook"]);
  const conclusion = object(properties["conclusion"]);
  const sections = object(properties["sections"]);
  const section = object(sections["items"]);
  const sectionProperties = object(section["properties"]);
  const narration = object(sectionProperties["narration"]);

  if (
    !narrativeSchemaMatches(hook) ||
    !narrativeSchemaMatches(conclusion) ||
    !narrativeSchemaMatches(narration) ||
    sections["minItems"] !== scriptPromptV6MinimumSections ||
    sections["maxItems"] !== scriptPromptV6MaximumSections
  ) {
    throw new Error(
      "Script PromptVersion v6 must retain bounded narrative units and section cardinality.",
    );
  }
}

export async function loadScriptPromptSourceV6(
  promptDirectory = defaultScriptPromptV6Directory,
): Promise<PromptSourceV1> {
  const source = await loadPromptSourceV1(
    join(promptDirectory, "script.youtube-long.fr.md"),
    promptDirectory,
  );

  if (
    source.key !== scriptPromptV6Key ||
    source.version !== scriptPromptV6VersionNumber ||
    source.status !== "REVIEW" ||
    source.modelPolicy["providerFamily"] !== scriptPromptV6ProviderFamily ||
    source.modelPolicy["model"] !== scriptPromptV6Model
  ) {
    throw new Error(
      "Script PromptVersion v6 must be reviewed and identify OpenAI GPT-5.6 Luna.",
    );
  }

  assertRenderSafeOutputSchema(source);
  return source;
}

export async function publishScriptPromptV6(
  pool: Pool,
  options: PublishScriptPromptV6Options,
): Promise<StoredPromptVersion> {
  const workspaceId = options.workspaceId.trim();
  const publishedBy = options.publishedBy.trim();

  if (workspaceId === "" || publishedBy === "") {
    throw new Error(
      "workspaceId and publishedBy are required to publish Script PromptVersion v6",
    );
  }

  const source = await loadScriptPromptSourceV6(
    options.promptDirectory,
  );
  const publisher = new PublishPromptVersion(
    new PostgresPromptVersionRepository(pool),
  );

  return publisher.execute({
    definitionId: createPromptDefinitionId(
      workspaceId,
      source.key,
    ),
    versionId: createPromptVersionId(
      workspaceId,
      source.key,
      source.version,
    ),
    workspaceId,
    key: source.key,
    purpose: source.purpose,
    versionNumber: source.version,
    sourceStatus: source.status,
    content: source.content,
    inputSchema: source.inputSchema,
    outputSchema: source.outputSchema,
    modelPolicy: source.modelPolicy,
    publishedBy,
    publishedAt: options.publishedAt ?? new Date(),
  });
}
