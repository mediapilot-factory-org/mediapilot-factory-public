import {
  DomainError,
  type ScriptVersion,
  type Story,
  type StrategyVersionV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";

import type {
  StrategyVersionRepository,
} from "../authority/strategy-version.repository.js";
import type {
  TemplateVersionAuthorityRepository,
} from "../authority/template-version-authority.repository.js";
import {
  LLMPricingPolicyError,
} from "../llm/llm-pricing-policy.js";
import {
  LLMProviderError,
} from "../llm/llm-provider-error.js";
import {
  createPromptVersionId,
} from "../prompt/prompt-identity.js";
import type {
  GenerateScriptVersion,
} from "../script/generate-script-version.js";
import {
  assertPreparedScriptPromptContextV1,
  computeStoryPromptInputIdentityV1,
  type BuildStoryPromptContext,
} from "../story/build-story-prompt-context.js";
import type {
  PreparedStoryPromptContextV1,
} from "../story/story-prompt-context.js";
import type {
  StoryRepository,
} from "../story/story.repository.js";
import type {
  StepHandler,
  StepHandlerInput,
  StepHandlerResult,
} from "../workflow/execute-step-job.js";
import {
  StepExecutionError,
} from "../workflow/step-retry-policy.js";

export const ensureStoryStepKey = "editorial.ensure_story";
export const generateScriptStepKey = "editorial.generate_script";
export const reviewScriptStepKey = "review.script";
export const scriptPromptKeyV1 = "script.youtube-long.fr";
export const scriptPromptVersionNumberV1 = 1;
export const youtubeLongScriptFormatKeyV1 = "youtube-long";

export interface ApprovedStoryAuthorities {
  readonly story: Story;
  readonly strategy: StrategyVersionV1;
  readonly template: TemplateVersionAuthorityV1;
}

export interface ResolveApprovedStoryAuthoritiesInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
}

export interface ApprovedStoryAuthorityResolver {
  resolve(
    input: ResolveApprovedStoryAuthoritiesInput,
  ): Promise<ApprovedStoryAuthorities>;

  resolveForStep(
    input: StepHandlerInput,
  ): Promise<ResolvedEditorialStepAuthority>;
}

export interface EditorialRuntimeAuthority {
  readonly workflowRunId: string;
  readonly productionRunId: string;
  readonly workspaceId: string;
  readonly storyId: string;
  readonly correlationId: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
  readonly previousKickoffReceiptId?: string;
  readonly previousEditorialDossierContentHash?: string;
}

export interface FindEditorialRuntimeAuthorityInput {
  readonly workflowRunId: string;
  readonly stepRunId: string;
}

export interface EditorialRuntimeAuthorityReader {
  findForStep(
    input: FindEditorialRuntimeAuthorityInput,
  ): Promise<EditorialRuntimeAuthority | null>;
}

export interface ResolvedEditorialStepAuthority {
  readonly runtime: EditorialRuntimeAuthority;
  readonly approved: ApprovedStoryAuthorities;
}

export interface FindScriptVersionForReviewInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly formatKey: string;
  readonly promptVersionId: string;
  readonly storyVersion: number;
  readonly factsVersion: number;
  readonly providerRunId: string;
}

export interface ScriptVersionReviewReader {
  findForReview(
    input: FindScriptVersionForReviewInput,
  ): Promise<ScriptVersion | null>;
}

export type FindGeneratedScriptVersionInput =
  FindScriptVersionForReviewInput;

export interface ScriptVersionGenerationReader {
  findGenerated(
    input: FindGeneratedScriptVersionInput,
  ): Promise<ScriptVersion | null>;
}

export interface GenerateScriptStepLimits {
  readonly targetDurationMinutes: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
}

export type ProductionScriptProviderRunStatus =
  | "STARTED"
  | "SUCCEEDED"
  | "FAILED"
  | "UNKNOWN";

export interface ProductionScriptProviderRunEvidence {
  readonly id: string;
  readonly workspaceId: string;
  readonly providerType: string;
  readonly generationClaimStatus?: string | null;
  readonly operation: string;
  readonly status: ProductionScriptProviderRunStatus;
  readonly errorClassification: string | null;
  readonly correlationId: string | null;
  readonly inputHash: string | null;
  readonly promptVersionId: string | null;
}

export interface FindProductionScriptProviderRunsInput {
  readonly workspaceId: string;
  readonly correlationId: string;
  readonly promptVersionId: string;
}

export interface ProductionScriptProviderRunReader {
  findById(
    providerRunId: string,
  ): Promise<ProductionScriptProviderRunEvidence | null>;

  findForGeneration(
    input: FindProductionScriptProviderRunsInput,
  ): Promise<readonly ProductionScriptProviderRunEvidence[]>;
}

export interface BuildCanonicalEditorialScriptContextInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly authorities: ApprovedStoryAuthorities;
}

export interface CanonicalEditorialScriptContextBuilder {
  execute(
    input: BuildCanonicalEditorialScriptContextInput,
  ): Promise<PreparedStoryPromptContextV1>;
}

export interface MaterializeEditorialGoldenEvaluationInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly authorities: ApprovedStoryAuthorities;
  readonly scriptVersion: ScriptVersion;
}

/** Internal production boundary. It derives Golden evidence; callers never supply it. */
export interface EditorialGoldenEvaluationMaterializer {
  materialize(
    input: MaterializeEditorialGoldenEvaluationInput,
  ): Promise<void>;
}

interface EditorialStepAuthorityInput {
  readonly productionRunId: string;
  readonly workspaceId: string;
  readonly storyId: string;
  readonly correlationId: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
}

function permanent(
  code: string,
  message: string,
): never {
  throw new StepExecutionError({
    classification: "PERMANENT",
    code,
    message,
  });
}

function requiredInputRefString(
  inputRef: Readonly<Record<string, unknown>> | null,
  field: string,
): string {
  const value = inputRef?.[field];

  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > 1_024
  ) {
    return permanent(
      "EDITORIAL_STEP_INPUT_INVALID",
      `Editorial step input ${field} is invalid.`,
    );
  }

  return value;
}

function authorityInput(
  input: StepHandlerInput,
): EditorialStepAuthorityInput {
  return Object.freeze({
    productionRunId: requiredInputRefString(
      input.stepRun.inputRef,
      "productionRunId",
    ),
    workspaceId: requiredInputRefString(
      input.stepRun.inputRef,
      "workspaceId",
    ),
    storyId: requiredInputRefString(
      input.stepRun.inputRef,
      "storyId",
    ),
    correlationId: requiredInputRefString(
      input.stepRun.inputRef,
      "correlationId",
    ),
    strategyVersionId: requiredInputRefString(
      input.stepRun.inputRef,
      "frozenStrategyVersionId",
    ),
    templateVersionId: requiredInputRefString(
      input.stepRun.inputRef,
      "frozenTemplateVersionId",
    ),
  });
}

async function resolveEditorialStepAuthority(
  input: StepHandlerInput,
  runtimeAuthorities: EditorialRuntimeAuthorityReader,
): Promise<EditorialRuntimeAuthority> {
  const copy = authorityInput(input);
  const authority = await runtimeAuthorities.findForStep({
    workflowRunId: input.stepRun.workflowRunId,
    stepRunId: input.stepRun.id,
  });

  if (
    !authority ||
    authority.workflowRunId !== input.stepRun.workflowRunId ||
    authority.productionRunId !== copy.productionRunId ||
    authority.workspaceId !== copy.workspaceId ||
    authority.storyId !== copy.storyId ||
    authority.correlationId !== copy.correlationId ||
    authority.strategyVersionId !== copy.strategyVersionId ||
    authority.templateVersionId !== copy.templateVersionId
  ) {
    return permanent(
      "EDITORIAL_STEP_INPUT_AUTHORITY_MISMATCH",
      "Editorial step input copies diverge from the durable WorkflowRun authority.",
    );
  }

  return authority;
}

function assertStep(
  input: StepHandlerInput,
  expectedStepKey: string,
): void {
  if (input.stepRun.stepKey !== expectedStepKey) {
    return permanent(
      "EDITORIAL_STEP_KEY_MISMATCH",
      "Editorial handler received an incompatible step key.",
    );
  }

  if (input.signal.aborted) {
    throw new StepExecutionError({
      classification: "TRANSIENT",
      code: "EDITORIAL_STEP_ABORTED",
      message: "Editorial step was aborted before execution.",
    });
  }
}

function hasPublishedEvidence(
  authority: Readonly<{
    status: string;
    publishedAt: string | null;
    publishedBy: string | null;
  }>,
): boolean {
  return (
    (authority.status === "PUBLISHED" ||
      authority.status === "RETIRED") &&
    authority.publishedAt !== null &&
    authority.publishedBy !== null
  );
}

function mapFailure(error: unknown): never {
  if (error instanceof StepExecutionError) {
    throw error;
  }

  if (error instanceof LLMProviderError) {
    throw new StepExecutionError({
      classification:
        error.classification === "TRANSIENT" ||
        error.classification === "RATE_LIMIT"
          ? "TRANSIENT"
          : "PERMANENT",
      code: error.code,
      message: error.message,
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
    });
  }

  if (error instanceof LLMPricingPolicyError) {
    throw new StepExecutionError({
      classification: "PERMANENT",
      code: error.code,
      message: error.message,
    });
  }

  if (error instanceof DomainError) {
    throw new StepExecutionError({
      classification: "PERMANENT",
      code: error.code,
      message: error.message,
    });
  }

  throw new StepExecutionError({
    classification: "PERMANENT",
    code: "EDITORIAL_STEP_UNEXPECTED_ERROR",
    message: "Editorial step failed with an unexpected error.",
  });
}

export class ResolveApprovedStoryAuthorities
  implements ApprovedStoryAuthorityResolver {
  public constructor(
    private readonly runtimeAuthorities:
      EditorialRuntimeAuthorityReader,
    private readonly stories:
      Pick<StoryRepository, "findById">,
    private readonly strategies:
      Pick<StrategyVersionRepository, "getExact">,
    private readonly templates:
      Pick<TemplateVersionAuthorityRepository, "getExact">,
  ) {}

  public async resolveForStep(
    input: StepHandlerInput,
  ): Promise<ResolvedEditorialStepAuthority> {
    const runtime = await resolveEditorialStepAuthority(
      input,
      this.runtimeAuthorities,
    );
    const approved = await this.resolve(runtime);
    return Object.freeze({ runtime, approved });
  }

  public async resolve(
    input: ResolveApprovedStoryAuthoritiesInput,
  ): Promise<ApprovedStoryAuthorities> {
    const story = await this.stories.findById(
      input.workspaceId,
      input.storyId,
    );

    if (!story) {
      return permanent(
        "EDITORIAL_STORY_NOT_FOUND",
        "The Story was not found in the requested Workspace.",
      );
    }

    if (
      story.workspaceId !== input.workspaceId ||
      story.id !== input.storyId
    ) {
      return permanent(
        "EDITORIAL_STORY_AUTHORITY_MISMATCH",
        "The Story identity does not match the step authority.",
      );
    }

    if (
      story.status !== "APPROVED" ||
      story.approvedBy === null ||
      story.approvedAt === null
    ) {
      return permanent(
        "EDITORIAL_STORY_NOT_APPROVED",
        "The Story does not carry durable approval evidence.",
      );
    }

    if (
      story.frozenStrategyVersionId !==
        input.strategyVersionId ||
      story.frozenTemplateVersionId !==
        input.templateVersionId
    ) {
      return permanent(
        "EDITORIAL_FROZEN_AUTHORITY_MISMATCH",
        "The step authority diverges from the Story frozen versions.",
      );
    }

    const [strategy, template] = await Promise.all([
      this.strategies.getExact({
        workspaceId: input.workspaceId,
        channelProfileId: story.channelProfileId,
        strategyVersionId: input.strategyVersionId,
      }),
      this.templates.getExact({
        workspaceId: input.workspaceId,
        channelProfileId: story.channelProfileId,
        templateVersionId: input.templateVersionId,
      }),
    ]);

    if (
      !strategy ||
      strategy.workspaceId !== input.workspaceId ||
      strategy.channelProfileId !== story.channelProfileId ||
      strategy.strategyVersionId !== input.strategyVersionId ||
      !hasPublishedEvidence(strategy)
    ) {
      return permanent(
        "EDITORIAL_STRATEGY_AUTHORITY_UNAVAILABLE",
        "The exact frozen StrategyVersion is unavailable.",
      );
    }

    if (
      !template ||
      template.workspaceId !== input.workspaceId ||
      template.channelProfileId !== story.channelProfileId ||
      template.templateVersionId !== input.templateVersionId ||
      !hasPublishedEvidence(template)
    ) {
      return permanent(
        "EDITORIAL_TEMPLATE_AUTHORITY_UNAVAILABLE",
        "The exact frozen TemplateVersion is unavailable.",
      );
    }

    return Object.freeze({ story, strategy, template });
  }
}

export class BuildCanonicalEditorialScriptContext
  implements CanonicalEditorialScriptContextBuilder {
  public constructor(
    private readonly buildContext:
      Pick<BuildStoryPromptContext, "execute">,
    private readonly targetDurationMinutes: number,
    private readonly allowRetiredPromptAuthority = false,
    private readonly scriptPromptVersionNumber =
      scriptPromptVersionNumberV1,
  ) {}

  public async execute(
    input: BuildCanonicalEditorialScriptContextInput,
  ): Promise<PreparedStoryPromptContextV1> {
    const promptVersionId = createPromptVersionId(
      input.workspaceId,
      scriptPromptKeyV1,
      this.scriptPromptVersionNumber,
    );
    const context = await this.buildContext.execute({
      workspaceId: input.workspaceId,
      storyId: input.storyId,
      promptVersionId,
      kind: "SCRIPT",
      targetDurationMinutes:
        this.targetDurationMinutes,
      editorialRules: {
        tone:
          input.authorities.strategy.content.editorialStyle,
        forbiddenPatterns:
          input.authorities.strategy.content.editorialConstraints,
      },
      ...(this.allowRetiredPromptAuthority
        ? { allowRetiredPromptAuthority: true }
        : {}),
    });

    if (
      context.snapshot.story.id !==
        input.authorities.story.id ||
      context.snapshot.workspaceId !== input.workspaceId ||
      context.storyVersion !==
        input.authorities.story.version ||
      context.factsVersion !==
        input.authorities.story.factsVersion ||
      context.language !==
        input.authorities.strategy.content.editorialLanguage ||
      context.promptVersionId !== promptVersionId
    ) {
      return permanent(
        "EDITORIAL_SCRIPT_CONTEXT_MISMATCH",
        "The Script prompt context diverges from the frozen editorial authority.",
      );
    }

    const template = input.authorities.template;
    if (template.content.duration.formatClass !== "DOCUMENTARY_LAUNCH") {
      return context;
    }

    // Keep the published prompt payload intact. The approved Codex dossier
    // binds its duration to the frozen template through the input identity.
    const documentaryDuration = Object.freeze({
      templateVersionId: template.templateVersionId,
      templateContentHash: template.contentHash,
      targetMs: template.content.duration.targetMs,
    });
    const bound = { ...assertPreparedScriptPromptContextV1(context), documentaryDuration };
    return assertPreparedScriptPromptContextV1(Object.freeze({
      ...bound,
      ...computeStoryPromptInputIdentityV1(bound),
    }));
  }
}

function matchesProductionProviderRun(
  evidence: ProductionScriptProviderRunEvidence,
  input: Readonly<{
    workspaceId: string;
    providerRunId: string;
    correlationId: string;
    inputHash: string;
    promptVersionId: string;
  }>,
): boolean {
  return (
    evidence.id === input.providerRunId &&
    evidence.workspaceId === input.workspaceId &&
    (evidence.providerType === "LLM" || evidence.providerType === "EDITORIAL_IMPORT") &&
    evidence.operation === "script.generate-version" &&
    evidence.status === "SUCCEEDED" &&
    evidence.correlationId === input.correlationId &&
    evidence.inputHash === input.inputHash &&
    evidence.promptVersionId === input.promptVersionId
  );
}

async function requireProductionProviderRun(
  providerRuns: ProductionScriptProviderRunReader,
  workspaceId: string,
  correlationId: string,
  script: ScriptVersion,
): Promise<void> {
  if (script.providerRunId === null) {
    return permanent(
      "EDITORIAL_SCRIPT_PROVIDER_RUN_INVALID",
      "A production ScriptVersion requires a successful generation or editorial import receipt.",
    );
  }

  const evidence = await providerRuns.findById(
    script.providerRunId,
  );
  if (
    !evidence ||
    !matchesProductionProviderRun(evidence, {
      workspaceId,
      providerRunId: script.providerRunId,
      correlationId,
      inputHash: script.inputHash,
      promptVersionId: script.promptVersionId,
    })
  ) {
    return permanent(
      "EDITORIAL_SCRIPT_PROVIDER_RUN_INVALID",
      "The production ScriptVersion ProviderRun evidence is missing or incompatible.",
    );
  }
}

function validSha256(value: string | null): value is string {
  return value !== null && /^[0-9a-f]{64}$/.test(value);
}

async function readProductionGenerationLineage(
  providerRuns: ProductionScriptProviderRunReader,
  input: FindProductionScriptProviderRunsInput,
): Promise<readonly ProductionScriptProviderRunEvidence[]> {
  const priorRuns = await providerRuns.findForGeneration(input);
  const ids = new Set<string>();

  for (const run of priorRuns) {
    if ((run.generationClaimStatus !== undefined && run.generationClaimStatus !== null && run.generationClaimStatus !== "COMPLETE") ||
        (run.providerType === "EDITORIAL_IMPORT" && run.generationClaimStatus !== "COMPLETE")) {
      return requiresReconciliation("The editorial generation claim is incomplete or blocked.");
    }
    if (
      ids.has(run.id) ||
      run.workspaceId !== input.workspaceId ||
      (run.providerType !== "LLM" && run.providerType !== "EDITORIAL_IMPORT") ||
      run.operation !== "script.generate-version" ||
      run.correlationId !== input.correlationId ||
      run.promptVersionId !== input.promptVersionId ||
      !validSha256(run.inputHash)
    ) {
      return permanent(
        "EDITORIAL_SCRIPT_PROVIDER_RUN_INVALID",
        "The durable Script generation lineage contains incompatible ProviderRun evidence.",
      );
    }
    ids.add(run.id);
  }

  return priorRuns;
}

function requiresReconciliation(message: string): never {
  return permanent(
    "EDITORIAL_SCRIPT_PROVIDER_RECONCILIATION_REQUIRED",
    message,
  );
}

function durableLineageInputHash(
  priorRuns: readonly ProductionScriptProviderRunEvidence[],
): string | null {
  const first = priorRuns[0]?.inputHash ?? null;
  if (first === null) {
    return null;
  }

  if (priorRuns.some((run) => run.inputHash !== first)) {
    return permanent(
      "EDITORIAL_SCRIPT_INPUT_DRIFT",
      "The durable Script generation lineage contains divergent input identities.",
    );
  }

  return first;
}

function authorityOutput(
  authorities: ApprovedStoryAuthorities,
): Readonly<Record<string, string | number>> {
  return Object.freeze({
    schemaVersion: "editorial-authority-ref.v1",
    storyId: authorities.story.id,
    storyVersion: authorities.story.version,
    factsVersion: authorities.story.factsVersion,
    strategyVersionId:
      authorities.strategy.strategyVersionId,
    strategyContentHash: authorities.strategy.contentHash,
    templateVersionId:
      authorities.template.templateVersionId,
    templateContentHash: authorities.template.contentHash,
  });
}

export class EnsureStoryStepHandler implements StepHandler {
  public readonly stepKey = ensureStoryStepKey;

  public constructor(
    private readonly authorities:
      ApprovedStoryAuthorityResolver,
  ) {}

  public async execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult> {
    assertStep(input, this.stepKey);

    try {
      const { runtime: stepInput, approved: resolved } =
        await this.authorities.resolveForStep(input);
      return Object.freeze({
        outputRef: authorityOutput(resolved),
      });
    } catch (error) {
      return mapFailure(error);
    }
  }
}

export class GenerateScriptStepHandler implements StepHandler {
  public readonly stepKey = generateScriptStepKey;

  public constructor(
    private readonly authorities:
      ApprovedStoryAuthorityResolver,
    private readonly canonicalContext:
      CanonicalEditorialScriptContextBuilder,
    private readonly scripts:
      ScriptVersionGenerationReader,
    private readonly providerRuns:
      ProductionScriptProviderRunReader,
    private readonly generateScript:
      Pick<GenerateScriptVersion, "execute">,
    private readonly limits: GenerateScriptStepLimits,
    private readonly scriptPromptVersionNumber =
      scriptPromptVersionNumberV1,
  ) {}

  public async execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult> {
    assertStep(input, this.stepKey);

    try {
      const { runtime: stepInput, approved: resolved } =
        await this.authorities.resolveForStep(input);
      const promptVersionId = createPromptVersionId(
        stepInput.workspaceId,
        scriptPromptKeyV1,
        this.scriptPromptVersionNumber,
      );
      const priorRuns = await readProductionGenerationLineage(
        this.providerRuns,
        {
          workspaceId: stepInput.workspaceId,
          correlationId: stepInput.correlationId,
          promptVersionId,
        },
      );

      if (
        priorRuns.some(
          (run) => run.status === "STARTED" || run.status === "UNKNOWN",
        )
      ) {
        return requiresReconciliation(
          "An uncertain ProviderRun requires reconciliation before Script generation can be replayed.",
        );
      }

      const successfulRuns = priorRuns.filter(
        (run) => run.status === "SUCCEEDED",
      );
      if (successfulRuns.length > 1) {
        return requiresReconciliation(
          "The Script generation lineage contains multiple successful ProviderRuns.",
        );
      }

      const successfulRun = successfulRuns[0];
      if (successfulRun) {
        const durableInputHash = durableLineageInputHash(priorRuns);
        const existing = await this.scripts.findGenerated({
          workspaceId: stepInput.workspaceId,
          storyId: stepInput.storyId,
          formatKey: youtubeLongScriptFormatKeyV1,
          promptVersionId,
          storyVersion: resolved.story.version,
          factsVersion: resolved.story.factsVersion,
          providerRunId: successfulRun.id,
        });

        if (!existing) {
          return requiresReconciliation(
            "A successful Script ProviderRun has no durable ScriptVersion.",
          );
        }

        if (
          existing.storyId !== resolved.story.id ||
          existing.storyVersion !== resolved.story.version ||
          existing.factsVersion !== resolved.story.factsVersion ||
          existing.promptVersionId !== promptVersionId ||
          existing.formatKey !== youtubeLongScriptFormatKeyV1 ||
          existing.inputHash !== durableInputHash ||
          existing.status === "DRAFT"
        ) {
          return permanent(
            "EDITORIAL_SCRIPT_RESULT_MISMATCH",
            "The existing ScriptVersion diverges from the canonical generation identity.",
          );
        }

        await requireProductionProviderRun(
          this.providerRuns,
          stepInput.workspaceId,
          stepInput.correlationId,
          existing,
        );

        return Object.freeze({
          outputRef: scriptVersionOutput(existing),
        });
      }

      if (
        priorRuns.some(
          (run) =>
            run.status !== "FAILED" ||
            (
              run.errorClassification !== "TRANSIENT" &&
              run.errorClassification !== "RATE_LIMIT"
            ),
        )
      ) {
        return requiresReconciliation(
          "A non-retryable ProviderRun requires reconciliation before Script generation can be replayed.",
        );
      }

      if (stepInput.previousKickoffReceiptId !== undefined && stepInput.previousEditorialDossierContentHash === undefined) {
        return permanent(
          "EDITORIAL_SCRIPT_PROVIDER_RUN_INVALID",
          "A successor production requires its already approved editorial import.",
        );
      }

      const context = await this.canonicalContext.execute({
        workspaceId: stepInput.workspaceId,
        storyId: stepInput.storyId,
        authorities: resolved,
      });
      if (context.promptVersionId !== promptVersionId) {
        return permanent(
          "EDITORIAL_SCRIPT_CONTEXT_MISMATCH",
          "The Script prompt context does not use the expected PromptVersion.",
        );
      }

      const durableInputHash = durableLineageInputHash(priorRuns);
      if (
        durableInputHash !== null &&
        durableInputHash !== context.inputHash
      ) {
        return permanent(
          "EDITORIAL_SCRIPT_INPUT_DRIFT",
          "The reconstructed Script input differs from the first durable generation attempt.",
        );
      }

      const script = await this.generateScript.execute({
        context,
        formatKey: youtubeLongScriptFormatKeyV1,
        correlationId: stepInput.correlationId,
        maxOutputTokens: this.limits.maxOutputTokens,
        timeoutMs: this.limits.timeoutMs,
      });

      if (
        script.storyId !== resolved.story.id ||
        script.storyVersion !== resolved.story.version ||
        script.factsVersion !== resolved.story.factsVersion ||
        script.promptVersionId !== promptVersionId ||
        script.formatKey !== youtubeLongScriptFormatKeyV1 ||
        script.inputHash !== context.inputHash ||
        script.status !== "REVIEW" ||
        script.approvedBy !== null ||
        script.approvedAt !== null
      ) {
        return permanent(
          "EDITORIAL_SCRIPT_RESULT_MISMATCH",
          "The generated ScriptVersion is not the expected durable REVIEW aggregate.",
        );
      }

      await requireProductionProviderRun(
        this.providerRuns,
        stepInput.workspaceId,
        stepInput.correlationId,
        script,
      );

      return Object.freeze({
        outputRef: scriptVersionOutput(script),
      });
    } catch (error) {
      return mapFailure(error);
    }
  }
}

function scriptVersionOutput(
  script: ScriptVersion,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    schemaVersion: "script-version-ref.v1",
    scriptVersionId: script.id,
    storyId: script.storyId,
    storyVersion: script.storyVersion,
    factsVersion: script.factsVersion,
    promptVersionId: script.promptVersionId,
    providerRunId: script.providerRunId,
    inputHash: script.inputHash,
    outputHash: script.outputHash,
    status: script.status,
  });
}

export class ReviewScriptStepHandler implements StepHandler {
  public readonly stepKey = reviewScriptStepKey;

  public constructor(
    private readonly authorities:
      ApprovedStoryAuthorityResolver,
    private readonly scripts:
      ScriptVersionReviewReader,
    private readonly providerRuns:
      ProductionScriptProviderRunReader,
    private readonly goldenEvaluations:
      EditorialGoldenEvaluationMaterializer,
    private readonly scriptPromptVersionNumber =
      scriptPromptVersionNumberV1,
  ) {}

  public async execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult> {
    assertStep(input, this.stepKey);

    try {
      const { runtime: stepInput, approved: resolved } =
        await this.authorities.resolveForStep(input);
      const promptVersionId = createPromptVersionId(
        stepInput.workspaceId,
        scriptPromptKeyV1,
        this.scriptPromptVersionNumber,
      );
      const priorRuns = await readProductionGenerationLineage(
        this.providerRuns,
        {
          workspaceId: stepInput.workspaceId,
          correlationId: stepInput.correlationId,
          promptVersionId,
        },
      );
      const durableInputHash = durableLineageInputHash(priorRuns);
      if (
        priorRuns.some(
          (run) => run.status === "STARTED" || run.status === "UNKNOWN",
        )
      ) {
        return requiresReconciliation(
          "An uncertain ProviderRun prevents durable Script review.",
        );
      }
      const successfulRuns = priorRuns.filter(
        (run) => run.status === "SUCCEEDED",
      );

      if (successfulRuns.length !== 1) {
        return permanent(
          "SCRIPT_REVIEW_VERSION_NOT_FOUND",
          "The durable Script generation lineage does not identify exactly one successful ProviderRun.",
        );
      }

      const successfulRun = successfulRuns[0];
      if (!successfulRun) {
        throw new Error("Successful Script ProviderRun disappeared");
      }
      const script = await this.scripts.findForReview({
        workspaceId: stepInput.workspaceId,
        storyId: stepInput.storyId,
        formatKey: youtubeLongScriptFormatKeyV1,
        promptVersionId,
        storyVersion: resolved.story.version,
        factsVersion: resolved.story.factsVersion,
        providerRunId: successfulRun.id,
      });

      if (!script) {
        return permanent(
          "SCRIPT_REVIEW_VERSION_NOT_FOUND",
          "The exact durable ScriptVersion is unavailable for review.",
        );
      }

      if (
        script.storyId !== resolved.story.id ||
        script.formatKey !== youtubeLongScriptFormatKeyV1 ||
        script.promptVersionId !== promptVersionId ||
        script.storyVersion !== resolved.story.version ||
        script.factsVersion !== resolved.story.factsVersion ||
        script.inputHash !== successfulRun.inputHash ||
        script.inputHash !== durableInputHash
      ) {
        return permanent(
          "SCRIPT_REVIEW_AUTHORITY_MISMATCH",
          "The ScriptVersion diverges from the exact review authority.",
        );
      }

      await requireProductionProviderRun(
        this.providerRuns,
        stepInput.workspaceId,
        stepInput.correlationId,
        script,
      );

      if (script.status === "REVIEW") {
        return permanent(
          "SCRIPT_REVIEW_PENDING",
          "The ScriptVersion still requires durable human approval.",
        );
      }

      if (script.status === "REJECTED") {
        return permanent(
          "SCRIPT_REVIEW_REJECTED",
          "The ScriptVersion was rejected and cannot advance.",
        );
      }

      if (
        script.status !== "APPROVED" ||
        script.approvedBy === null ||
        script.approvedAt === null
      ) {
        return permanent(
          "SCRIPT_REVIEW_APPROVAL_INVALID",
          "The ScriptVersion does not carry consistent durable approval evidence.",
        );
      }

      await this.goldenEvaluations.materialize({
        workspaceId: stepInput.workspaceId,
        storyId: stepInput.storyId,
        authorities: resolved,
        scriptVersion: script,
      });

      return Object.freeze({
        outputRef: Object.freeze({
          schemaVersion: "approved-script-version-ref.v1",
          scriptVersionId: script.id,
          storyId: script.storyId,
          storyVersion: script.storyVersion,
          factsVersion: script.factsVersion,
          promptVersionId: script.promptVersionId,
          inputHash: script.inputHash,
          outputHash: script.outputHash,
          approvedBy: script.approvedBy,
          approvedAt: script.approvedAt.toISOString(),
          status: script.status,
        }),
      });
    } catch (error) {
      return mapFailure(error);
    }
  }
}
