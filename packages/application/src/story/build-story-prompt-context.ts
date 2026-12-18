import { createHash } from "node:crypto";

import {
  DomainError,
  type DomainErrorCode,
} from "@mediapilot/domain";

import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";

import type {
  PromptTokenEstimator,
  PromptTokenEstimateInput,
} from "./prompt-token-estimator.js";
import type {
  StoryContextFactRecord,
  StoryContextLinkedSourceRecord,
  StoryContextRecord,
  StoryContextRepository,
  StoryContextSourceRecord,
} from "./story-context.repository.js";
import {
  documentaryScriptDurationSeconds,
  type DocumentaryScriptDurationV1,
  type PreparedScriptPromptContextV1,
  type PreparedStoryPromptContextV1,
  type ResearchPromptPayloadV1,
  type ScriptEditorialRulesV1,
  type ScriptPromptPayloadV1,
  type StoryContextFactV1,
  type StoryContextSnapshotV1,
  type StoryPromptContextKind,
  type StoryPromptPayloadV1,
} from "./story-prompt-context.js";

const researchPromptKey =
  "research.youtube-long.fr";
const scriptPromptKey =
  "script.youtube-long.fr";
const researchInputSchemaId =
  "mediapilot://prompts/research/input/v1";
const scriptInputSchemaId =
  "mediapilot://prompts/script/input/v1";
const researchOutputSchemaId =
  "mediapilot://prompts/research/output/v1";
const scriptOutputSchemaId =
  "mediapilot://prompts/script/output/v1";

export interface BuildStoryPromptContextInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly promptVersionId: string;
  readonly kind: StoryPromptContextKind;
  readonly targetDurationMinutes?: number;
  readonly developerInstruction?: string;
  readonly editorialRules?: ScriptEditorialRulesV1;
  /** Internal replay only: accepts the exact retired prompt authority frozen by a ScriptVersion. */
  readonly allowRetiredPromptAuthority?: boolean;
}

function fail(
  code: DomainErrorCode,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(code, message, details);
}

function nonBlankStoryField(
  value: string | null,
  field: string,
): string {
  if (value === null || value.trim() === "") {
    return fail(
      "STORY_CONTEXT_INCOMPLETE",
      `The approved Story is missing ${field}.`,
      { field },
    );
  }

  return value.trim();
}

function normalizeDeveloperInstruction(
  value: string | undefined,
): string | null {
  if (value === undefined) {
    return null;
  }

  if (value.trim() === "") {
    return fail(
      "STORY_CONTEXT_INCOMPLETE",
      "developerInstruction must not be blank when provided.",
      { field: "developerInstruction" },
    );
  }

  return value;
}

function normalizeEditorialRules(
  value: ScriptEditorialRulesV1 | undefined,
): ScriptEditorialRulesV1 | undefined {
  if (value === undefined) {
    return undefined;
  }

  const tone = value.tone;
  const forbiddenPatterns = value.forbiddenPatterns;

  if (tone !== undefined && tone.trim() === "") {
    return fail(
      "STORY_CONTEXT_INCOMPLETE",
      "editorialRules.tone must not be blank.",
      { field: "editorialRules.tone" },
    );
  }

  if (
    forbiddenPatterns !== undefined &&
    forbiddenPatterns.some(
      (pattern) => pattern.trim() === "",
    )
  ) {
    return fail(
      "STORY_CONTEXT_INCOMPLETE",
      "editorialRules.forbiddenPatterns must not contain blank values.",
      { field: "editorialRules.forbiddenPatterns" },
    );
  }

  return Object.freeze({
    ...(tone === undefined ? {} : { tone: tone.trim() }),
    ...(forbiddenPatterns === undefined
      ? {}
      : {
          forbiddenPatterns: Object.freeze(
            forbiddenPatterns.map((pattern) => pattern.trim()),
          ),
        }),
  });
}

function compareById(
  left: Readonly<{ id: string }>,
  right: Readonly<{ id: string }>,
): number {
  return left.id.localeCompare(right.id, "en");
}

function parseSourceRefs(
  fact: StoryContextFactRecord,
): readonly string[] {
  if (!Array.isArray(fact.sourceRefs)) {
    return fail(
      "STORY_CONTEXT_DANGLING_SOURCE_REF",
      "A verified fact has invalid source references.",
      { factId: fact.id },
    );
  }

  const rawRefs: readonly unknown[] = fact.sourceRefs;
  const refs: string[] = [];

  for (const rawRef of rawRefs) {
    if (
      typeof rawRef !== "string" ||
      rawRef.trim() === ""
    ) {
      return fail(
        "STORY_CONTEXT_DANGLING_SOURCE_REF",
        "A verified fact has an invalid source reference.",
        { factId: fact.id },
      );
    }

    refs.push(rawRef);
  }

  if (refs.length === 0) {
    return fail(
      "STORY_CONTEXT_DANGLING_SOURCE_REF",
      "A verified fact must reference at least one source.",
      { factId: fact.id },
    );
  }

  return Object.freeze([...new Set(refs)].sort());
}

function validateSource(
  storyId: string,
  workspaceId: string,
  factId: string,
  sourceItemId: string,
  sources: ReadonlyMap<string, StoryContextSourceRecord>,
  links: ReadonlyMap<
    string,
    StoryContextLinkedSourceRecord
  >,
): void {
  const source = sources.get(sourceItemId);

  if (!source) {
    return fail(
      "STORY_CONTEXT_DANGLING_SOURCE_REF",
      "A verified fact references a missing SourceItem.",
      { storyId, factId, sourceItemId },
    );
  }

  if (source.workspaceId !== workspaceId) {
    return fail(
      "STORY_CONTEXT_WORKSPACE_MISMATCH",
      "A referenced SourceItem belongs to another Workspace.",
      { storyId, factId, sourceItemId },
    );
  }

  const link = links.get(sourceItemId);

  if (!link) {
    return fail(
      "STORY_CONTEXT_SOURCE_NOT_AUTHORIZED",
      "A referenced SourceItem is not linked to the Story.",
      {
        storyId,
        factId,
        sourceItemId,
        reason: "NOT_LINKED",
      },
    );
  }

  if (
    link.verifiedAt === null ||
    link.verifiedBy === null
  ) {
    return fail(
      "STORY_CONTEXT_SOURCE_NOT_VERIFIED",
      "A referenced Story source has not completed verification.",
      { storyId, factId, sourceItemId },
    );
  }

  if (source.sourceStatus === "BLOCKED") {
    return fail(
      "STORY_CONTEXT_SOURCE_NOT_AUTHORIZED",
      "A referenced source is blocked.",
      {
        storyId,
        factId,
        sourceItemId,
        reason: "BLOCKED",
      },
    );
  }

  if (source.safetyStatus !== "SAFE") {
    return fail(
      "STORY_CONTEXT_SOURCE_UNSAFE",
      "A referenced SourceItem is not SAFE.",
      {
        storyId,
        factId,
        sourceItemId,
        safetyStatus: source.safetyStatus,
      },
    );
  }
}

function buildVerifiedFacts(
  record: StoryContextRecord,
): readonly StoryContextFactV1[] {
  const verifiedFacts = record.facts
    .filter((fact) => fact.status === "VERIFIED")
    .sort(compareById);

  if (verifiedFacts.length === 0) {
    return fail(
      "STORY_CONTEXT_NO_VERIFIED_FACTS",
      "The approved Story has no verified facts.",
      { storyId: record.story.id },
    );
  }

  const sources = new Map(
    record.referencedSources.map((source) => [
      source.sourceItemId,
      source,
    ] as const),
  );
  const links = new Map(
    record.linkedSources.map((source) => [
      source.sourceItemId,
      source,
    ] as const),
  );
  const factIds = new Set<string>();
  const facts: StoryContextFactV1[] = [];

  for (const fact of verifiedFacts) {
    if (
      fact.storyId !== record.story.id ||
      fact.id.trim() === "" ||
      fact.statement.trim() === "" ||
      factIds.has(fact.id)
    ) {
      return fail(
        "STORY_CONTEXT_INCOMPLETE",
        "A verified fact is incomplete or inconsistent.",
        { factId: fact.id },
      );
    }

    factIds.add(fact.id);
    const sourceIds = parseSourceRefs(fact);

    for (const sourceItemId of sourceIds) {
      validateSource(
        record.story.id,
        record.story.workspaceId,
        fact.id,
        sourceItemId,
        sources,
        links,
      );
    }

    facts.push(
      Object.freeze({
        id: fact.id,
        statement: fact.statement,
        sourceIds,
      }),
    );
  }

  return Object.freeze(facts);
}

function assertPromptIsPublishedV1(
  record: StoryContextRecord,
  input: BuildStoryPromptContextInput,
): number {
  const prompt = record.prompt;
  const expectedKey = input.kind === "RESEARCH"
    ? researchPromptKey
    : scriptPromptKey;
  const expectedSchemaId = input.kind === "RESEARCH"
    ? researchInputSchemaId
    : scriptInputSchemaId;
  const expectedOutputSchemaId = input.kind === "RESEARCH"
    ? researchOutputSchemaId
    : scriptOutputSchemaId;
  const budget = prompt?.version.modelPolicy[
    "contextTargetMaxTokens"
  ];

  if (
    !prompt ||
    prompt.definition.workspaceId !== input.workspaceId ||
    (
      prompt.definition.status !== "ACTIVE" &&
      !(
        input.allowRetiredPromptAuthority === true &&
        prompt.definition.status === "RETIRED"
      )
    ) ||
    prompt.definition.key !== expectedKey ||
    prompt.version.id !== input.promptVersionId ||
    !Number.isInteger(prompt.version.versionNumber) ||
    prompt.version.versionNumber < 1 ||
    (
      prompt.version.status !== "PUBLISHED" &&
      !(
        input.allowRetiredPromptAuthority === true &&
        prompt.version.status === "RETIRED"
      )
    ) ||
    prompt.version.inputSchema["$id"] !==
      expectedSchemaId ||
    prompt.version.outputSchema["$id"] !==
      expectedOutputSchemaId ||
    typeof budget !== "number" ||
    !Number.isInteger(budget) ||
    budget < 1
  ) {
    return fail(
      "STORY_CONTEXT_PROMPT_NOT_PUBLISHED",
      "A compatible published PromptVersion using the v1 context contract is required.",
      {
        promptVersionId: input.promptVersionId,
        expectedKey,
      },
    );
  }

  return budget;
}

function buildResearchPayload(
  snapshot: StoryContextSnapshotV1,
): ResearchPromptPayloadV1 {
  return Object.freeze({
    story: Object.freeze({
      angle: snapshot.story.angle,
      promise: snapshot.story.promise,
      whyNow: snapshot.story.whyNow,
      viewerValue: snapshot.story.viewerValue,
    }),
    facts: snapshot.facts,
    authorizedSources: snapshot.authorizedSources,
  });
}

function buildScriptPayload(
  snapshot: StoryContextSnapshotV1,
  input: BuildStoryPromptContextInput,
): ScriptPromptPayloadV1 {
  const duration = input.targetDurationMinutes;

  if (
    typeof duration !== "number" ||
    !Number.isFinite(duration) ||
    duration < 6 ||
    duration > 8
  ) {
    return fail(
      "STORY_CONTEXT_INVALID_DURATION",
      "targetDurationMinutes must be between 6 and 8.",
      { targetDurationMinutes: duration ?? null },
    );
  }

  const editorialRules = normalizeEditorialRules(
    input.editorialRules,
  );
  const approvedFacts = Object.freeze(
    snapshot.facts.map((fact) =>
      Object.freeze({
        id: fact.id,
        statement: fact.statement,
      }),
    ),
  );

  return Object.freeze({
    angle: snapshot.story.angle,
    promise: snapshot.story.promise,
    whyNow: snapshot.story.whyNow,
    viewerValue: snapshot.story.viewerValue,
    approvedFacts,
    audience: snapshot.story.audience,
    targetDurationMinutes: duration,
    ...(editorialRules === undefined
      ? {}
      : { editorialRules }),
  });
}

function isScriptPayload(
  payload: StoryPromptPayloadV1,
): payload is ScriptPromptPayloadV1 {
  return Object.hasOwn(payload, "targetDurationMinutes");
}

function validatedTokenEstimate(
  estimator: PromptTokenEstimator,
  input: PromptTokenEstimateInput,
): number {
  const estimated = estimator.estimate(input);
  if (!Number.isInteger(estimated) || estimated < 0) {
    throw new Error("PromptTokenEstimator must return a non-negative integer");
  }
  return estimated;
}

export function computeStoryPromptInputIdentityV1(input: Readonly<{
  kind: StoryPromptContextKind;
  snapshot: StoryContextSnapshotV1;
  payload: StoryPromptPayloadV1;
  promptKey: string;
  promptVersionId: string;
  systemInstruction: string;
  developerInstruction: string | null;
  documentaryDuration?: DocumentaryScriptDurationV1;
}>): Readonly<{
  userInstruction: string;
  inputHash: string;
}> {
  const userInstruction = canonicalizeJsonValue(input.payload);
  const inputHash = createHash("sha256")
    .update(
      canonicalizeJsonValue({
        version: 1,
        kind: input.kind,
        workspaceId: input.snapshot.workspaceId,
        story: {
          id: input.snapshot.story.id,
          version: input.snapshot.story.version,
          factsVersion: input.snapshot.story.factsVersion,
        },
        channelProfile: {
          id: input.snapshot.channelProfile.id,
          language: input.snapshot.channelProfile.language,
          version: input.snapshot.channelProfile.version,
        },
        promptKey: input.promptKey,
        promptVersionId: input.promptVersionId,
        systemInstruction: input.systemInstruction,
        developerInstruction: input.developerInstruction,
        userInstruction,
        ...(input.documentaryDuration === undefined ? {} : { documentaryDuration: input.documentaryDuration }),
      }),
      "utf8",
    )
    .digest("hex");

  return Object.freeze({
    userInstruction,
    inputHash,
  });
}

export function assertPreparedScriptPromptContextV1(
  context: PreparedStoryPromptContextV1,
): PreparedScriptPromptContextV1 {
  if (
    context.version !== 1 ||
    context.kind !== "SCRIPT" ||
    !isScriptPayload(context.payload) ||
    context.promptKey !== scriptPromptKey ||
    context.outputSchema["$id"] !== scriptOutputSchemaId ||
    context.snapshot.version !== 1 ||
    context.snapshot.story.channelProfileId !==
      context.snapshot.channelProfile.id ||
    context.language !== context.snapshot.channelProfile.language ||
    context.storyVersion !== context.snapshot.story.version ||
    context.factsVersion !== context.snapshot.story.factsVersion ||
    context.targetDurationMinutes !==
      context.payload.targetDurationMinutes
  ) {
    throw new Error(
      "Prepared Script prompt context v1 is inconsistent",
    );
  }

  const duration = context.documentaryDuration;
  if (
    duration !== undefined &&
    (duration === null ||
      typeof duration.templateVersionId !== "string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(duration.templateVersionId) ||
      typeof duration.templateContentHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(duration.templateContentHash) ||
      !Number.isSafeInteger(duration.targetMs) ||
      duration.targetMs <= documentaryScriptDurationSeconds.minimum * 1000 ||
      duration.targetMs >= documentaryScriptDurationSeconds.maximum * 1000)
  ) {
    throw new Error("Prepared Documentary Script duration authority is invalid");
  }

  const canonicalFacts = canonicalizeJsonValue(
    context.snapshot.facts,
  );
  const canonicalContextFacts = canonicalizeJsonValue(
    context.facts,
  );
  const canonicalApprovedFacts = canonicalizeJsonValue(
    context.snapshot.facts.map((fact) => ({
      id: fact.id,
      statement: fact.statement,
    })),
  );
  const canonicalPayloadFacts = canonicalizeJsonValue(
    context.payload.approvedFacts,
  );

  if (
    canonicalFacts !== canonicalContextFacts ||
    canonicalApprovedFacts !== canonicalPayloadFacts
  ) {
    throw new Error(
      "Prepared Script prompt facts are inconsistent",
    );
  }

  const canonical = computeStoryPromptInputIdentityV1({
    kind: context.kind,
    snapshot: context.snapshot,
    payload: context.payload,
    promptKey: context.promptKey,
    promptVersionId: context.promptVersionId,
    systemInstruction: context.systemInstruction,
    developerInstruction: context.developerInstruction,
    ...(duration === undefined ? {} : { documentaryDuration: duration }),
  });

  if (
    context.userInstruction !== canonical.userInstruction ||
    context.inputHash !== canonical.inputHash
  ) {
    throw new Error(
      "Prepared Script prompt context identity is invalid",
    );
  }

  return context as PreparedScriptPromptContextV1;
}

function buildSnapshot(
  record: StoryContextRecord,
): StoryContextSnapshotV1 {
  const story = record.story;

  if (story.status !== "APPROVED") {
    return fail(
      "STORY_CONTEXT_NOT_APPROVED",
      "Only an approved Story can produce a prompt context.",
      { storyId: story.id, status: story.status },
    );
  }

  const promise = nonBlankStoryField(
    story.promise,
    "promise",
  );
  const whyNow = nonBlankStoryField(
    story.whyNow,
    "whyNow",
  );
  const viewerValue = nonBlankStoryField(
    story.viewerValue,
    "viewerValue",
  );

  if (
    story.editorialOpportunityRef !== null &&
    (
      story.differentiationStatement === null ||
      story.differentiationStatement.trim() === ""
    )
  ) {
    return fail(
      "STORY_CONTEXT_DIFFERENTIATION_REQUIRED",
      "A Story linked to an editorial opportunity requires a Differentiation Statement.",
      {
        storyId: story.id,
        editorialOpportunityRef:
          story.editorialOpportunityRef,
      },
    );
  }

  const channelProfile = record.channelProfile;

  if (
    !channelProfile ||
    channelProfile.id !== story.channelProfileId ||
    channelProfile.workspaceId !== story.workspaceId
  ) {
    return fail(
      "STORY_CONTEXT_WORKSPACE_MISMATCH",
      "The Story and Channel Profile do not share the requested Workspace.",
      {
        storyId: story.id,
        channelProfileId: story.channelProfileId,
      },
    );
  }

  const facts = buildVerifiedFacts(record);
  const authorizedSources = Object.freeze(
    [
      ...new Set(
        facts.flatMap((fact) => fact.sourceIds),
      ),
    ].sort(),
  );

  return Object.freeze({
    version: 1,
    workspaceId: story.workspaceId,
    story: Object.freeze({
      id: story.id,
      channelProfileId: story.channelProfileId,
      angle: nonBlankStoryField(story.angle, "angle"),
      promise,
      whyNow,
      viewerValue,
      editorialOpportunityRef:
        story.editorialOpportunityRef,
      differentiationStatement:
        story.differentiationStatement,
      audience: nonBlankStoryField(
        story.audience,
        "audience",
      ),
      version: story.version,
      factsVersion: story.factsVersion,
    }),
    channelProfile: Object.freeze({
      id: channelProfile.id,
      language: channelProfile.language,
      version: channelProfile.version,
    }),
    facts,
    authorizedSources,
  });
}

export class BuildStoryPromptContext {
  public constructor(
    private readonly repository: StoryContextRepository,
    private readonly tokenEstimator: PromptTokenEstimator,
  ) {}

  public async execute(
    input: BuildStoryPromptContextInput,
  ): Promise<PreparedStoryPromptContextV1> {
    const record = await this.repository.load({
      workspaceId: input.workspaceId,
      storyId: input.storyId,
      promptVersionId: input.promptVersionId,
    });

    if (!record) {
      return fail(
        "STORY_CONTEXT_STORY_NOT_FOUND",
        "The Story was not found in the requested Workspace.",
        { storyId: input.storyId },
      );
    }

    if (record.story.workspaceId !== input.workspaceId) {
      return fail(
        "STORY_CONTEXT_WORKSPACE_MISMATCH",
        "The Story belongs to another Workspace.",
        {
          storyId: record.story.id,
          workspaceId: input.workspaceId,
        },
      );
    }

    const snapshot = buildSnapshot(record);
    const maxTokens = assertPromptIsPublishedV1(
      record,
      input,
    );
    const developerInstruction =
      normalizeDeveloperInstruction(
        input.developerInstruction,
      );
    let payload: StoryPromptPayloadV1 =
      input.kind === "RESEARCH"
        ? buildResearchPayload(snapshot)
        : buildScriptPayload(snapshot, input);
    const prompt = record.prompt;

    if (!prompt) {
      throw new Error(
        "Published prompt validation returned without a prompt",
      );
    }

    const systemInstruction = prompt.version.content;
    let identity = computeStoryPromptInputIdentityV1({
      kind: input.kind,
      snapshot,
      payload,
      promptKey: prompt.definition.key,
      promptVersionId: prompt.version.id,
      systemInstruction,
      developerInstruction,
    });
    let estimatedTokens = validatedTokenEstimate(this.tokenEstimator, {
      systemInstruction,
      developerInstruction,
      userInstruction: identity.userInstruction,
    });

    // Previously admitted contexts keep their exact payload and input identity.
    // Only an otherwise rejected exact duplicate can become an explicit reference;
    // the complete original value remains in the immutable Story snapshot.
    const duplicateReference = "Identique à l'angle.";
    if (
      estimatedTokens > maxTokens &&
      isScriptPayload(payload) &&
      payload.viewerValue === payload.angle &&
      Buffer.byteLength(duplicateReference, "utf8") < Buffer.byteLength(payload.viewerValue, "utf8")
    ) {
      payload = Object.freeze({ ...payload, viewerValue: duplicateReference });
      identity = computeStoryPromptInputIdentityV1({
        kind: input.kind,
        snapshot,
        payload,
        promptKey: prompt.definition.key,
        promptVersionId: prompt.version.id,
        systemInstruction,
        developerInstruction,
      });
      estimatedTokens = validatedTokenEstimate(this.tokenEstimator, {
        systemInstruction,
        developerInstruction,
        userInstruction: identity.userInstruction,
      });
    }

    if (estimatedTokens > maxTokens) {
      return fail(
        "STORY_CONTEXT_BUDGET_EXCEEDED",
        "The complete prompt context exceeds its token budget.",
        {
          estimatedTokens,
          maxTokens,
          overageTokens: estimatedTokens - maxTokens,
        },
      );
    }

    return Object.freeze({
      version: 1,
      kind: input.kind,
      snapshot,
      payload,
      promptKey: prompt.definition.key,
      promptVersionId: prompt.version.id,
      systemInstruction,
      developerInstruction,
      userInstruction: identity.userInstruction,
      inputHash: identity.inputHash,
      outputSchema: prompt.version.outputSchema,
      modelPolicy: prompt.version.modelPolicy,
      language: snapshot.channelProfile.language,
      facts: snapshot.facts,
      ...(isScriptPayload(payload)
        ? {
            targetDurationMinutes: payload.targetDurationMinutes,
          }
        : {}),
      maxTokens,
      estimatedTokens,
      storyVersion: snapshot.story.version,
      factsVersion: snapshot.story.factsVersion,
    });
  }
}
