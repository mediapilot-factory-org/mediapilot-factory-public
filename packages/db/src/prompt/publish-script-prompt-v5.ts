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

export const defaultScriptPromptV5Directory = join(
  packageRoot,
  "prompts",
  "v5",
);
export const scriptPromptV5Key = "script.youtube-long.fr" as const;
export const scriptPromptV5VersionNumber = 5 as const;
export const scriptPromptV5ProviderFamily = "OpenAI" as const;
export const scriptPromptV5Model = "GPT-5.6 Luna" as const;
export const scriptPromptV5NarrativeMinimumCharacters = 40 as const;
export const scriptPromptV5NarrativeMaximumCharacters = 110 as const;
export const scriptPromptV5NarrativeMinimumTokens = 5 as const;
export const scriptPromptV5MinimumSections = 64 as const;
export const scriptPromptV5MaximumSections = 80 as const;
export const scriptPromptV5NarrativePattern =
  "^(?:[A-Za-zÀ-ÖØ-öø-ÿŒœŸ0-9.,;:!?…'’\"«»()/–—-]{1,24} ){4,}[A-Za-zÀ-ÖØ-öø-ÿŒœŸ0-9.,;:!?…'’\"«»()/–—-]{1,24}$" as const;

export interface PublishScriptPromptV5Options {
  readonly workspaceId: string;
  readonly publishedBy: string;
  readonly publishedAt?: Date;
  readonly promptDirectory?: string;
}

function object(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Script PromptVersion v5 output schema is malformed.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function narrativeSchemaMatches(
  value: Readonly<Record<string, unknown>>,
): boolean {
  return (
    value["minLength"] === scriptPromptV5NarrativeMinimumCharacters &&
    value["maxLength"] === scriptPromptV5NarrativeMaximumCharacters &&
    value["pattern"] === scriptPromptV5NarrativePattern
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
    sections["minItems"] !== scriptPromptV5MinimumSections ||
    sections["maxItems"] !== scriptPromptV5MaximumSections
  ) {
    throw new Error(
      "Script PromptVersion v5 must retain bounded narrative units and section cardinality.",
    );
  }
}

export async function loadScriptPromptSourceV5(
  promptDirectory = defaultScriptPromptV5Directory,
): Promise<PromptSourceV1> {
  const source = await loadPromptSourceV1(
    join(promptDirectory, "script.youtube-long.fr.md"),
    promptDirectory,
  );

  if (
    source.key !== scriptPromptV5Key ||
    source.version !== scriptPromptV5VersionNumber ||
    source.status !== "REVIEW" ||
    source.modelPolicy["providerFamily"] !== scriptPromptV5ProviderFamily ||
    source.modelPolicy["model"] !== scriptPromptV5Model
  ) {
    throw new Error(
      "Script PromptVersion v5 must be reviewed and identify OpenAI GPT-5.6 Luna.",
    );
  }

  assertRenderSafeOutputSchema(source);
  return source;
}

export async function publishScriptPromptV5(
  pool: Pool,
  options: PublishScriptPromptV5Options,
): Promise<StoredPromptVersion> {
  const workspaceId = options.workspaceId.trim();
  const publishedBy = options.publishedBy.trim();

  if (workspaceId === "" || publishedBy === "") {
    throw new Error(
      "workspaceId and publishedBy are required to publish Script PromptVersion v5",
    );
  }

  const source = await loadScriptPromptSourceV5(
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
