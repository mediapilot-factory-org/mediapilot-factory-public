import { assertPreparedScriptPromptContextV1 } from "../story/build-story-prompt-context.js";
import type { ScriptVersion } from "@mediapilot/domain";
import { calculateLLMTokenCost, type LLMPricingPolicyV1 } from "../llm/llm-pricing-policy.js";
import type { CreateScriptVersion } from "../script/create-script-version.js";
import type { GenerateScriptVersion, GenerateScriptVersionInput } from "../script/generate-script-version.js";
import { dossierContentHash, editorialInvalid, editorialTarget, parseEditorialDossier, type EditorialDossier, type EditorialTarget } from "./editorial-dossier.js";

export interface EditorialFallbackAuthorization {
  readonly target: EditorialTarget;
  readonly maximumMinor: number;
  readonly currency: string;
  readonly actorId: string;
}
export interface EditorialDossierRepository {
  put(dossier: EditorialDossier, actorId: string): Promise<"CREATED" | "EXISTING">;
  /** Separate immutable revision; the original canonical import remains untouched. */
  putRevision?(dossier: EditorialDossier, parentContentHash: string, actorId: string): Promise<"CREATED" | "EXISTING">;
  load(target: EditorialTarget): Promise<unknown | null>;
  sources(target: EditorialTarget): Promise<EditorialDossier["sources"]>;
  initialKickoffCorrelation?(scope: Pick<EditorialTarget, "workspaceId" | "channelProfileId" | "storyId" |
    "storyVersion" | "factsVersion">): Promise<string | null>;
  authorizeFallback(input: EditorialFallbackAuthorization): Promise<void>;
  // Atomic across both routes; refuses any existing claim or generation lineage.
  claim(input: Readonly<{ target: EditorialTarget; route: "IMPORT" | "OPENAI_API"; reason: string;
    maximumMinor: number; currency: string; contentHash: string | null }>): Promise<string>;
  recordImport(target: EditorialTarget, dossier: EditorialDossier, claimId: string): Promise<string>;
  revisionKeyForClaim?(claimId: string): Promise<string | null>;
  finish(claimId: string, scriptVersionId: string, dossier: EditorialDossier): Promise<void>;
  block(claimId: string): Promise<void>;
}
export interface EditorialFallbackPolicy {
  readonly maximumMinor: number;
  readonly currency: string;
}
export class ImportEditorialDossier {
  public constructor(private readonly repository: EditorialDossierRepository) {}
  public async execute(input: GenerateScriptVersionInput & Readonly<{ dossier: unknown; actorId: string; parentContentHash?: string }>) {
    const dossier = parseEditorialDossier(input.dossier, input.context, input.correlationId);
    if (dossier.provenance.origin === "OPENAI_API") return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "import.provenance");
    if (input.parentContentHash !== undefined) {
      if (!/^[0-9a-f]{64}$/u.test(input.parentContentHash) || !this.repository.putRevision) return editorialInvalid("EDITORIAL_DOSSIER_INVALID", "parentContentHash");
      return this.repository.putRevision(dossier, input.parentContentHash, input.actorId);
    }
    return this.repository.put(dossier, input.actorId);
  }
}
/** Existing handler owns authority, lineage replay and review. This owns route selection only. */
export class SelectEditorialScriptVersion {
  public constructor(private readonly repository: EditorialDossierRepository,
    private readonly create: Pick<CreateScriptVersion, "execute">,
    private readonly fallback: Pick<GenerateScriptVersion, "execute">,
    private readonly pricing: LLMPricingPolicyV1,
    private readonly policy: EditorialFallbackPolicy) {}

  public async execute(input: GenerateScriptVersionInput): Promise<ScriptVersion> {
    const context = assertPreparedScriptPromptContextV1(input.context);
    const target = editorialTarget(context, input.correlationId);
    const candidate = await this.repository.load(target);
    let dossier: EditorialDossier | null = null;
    let reason = "PRIORITY_ABSENT";
    if (candidate !== null) {
      try { dossier = parseEditorialDossier(candidate, input.context, input.correlationId); }
      catch {
        // Missing human validation is never reclassified as a technical failure.
        if (typeof candidate === "object" && candidate !== null && "validationStatus" in candidate && candidate.validationStatus === "PENDING_REVIEW") {
          return editorialInvalid("EDITORIAL_DOSSIER_PENDING", "priority");
        }
        reason = "PRIORITY_INVALID";
      }
    }
    let maximumMinor = 0;
    let sources: EditorialDossier["sources"] = [];
    if (!dossier) {
      if (context.documentaryDuration !== undefined ||
          !Number.isSafeInteger(this.policy.maximumMinor) || this.policy.maximumMinor <= 0 ||
          this.policy.currency !== this.pricing.currency || this.pricing.provider.toLowerCase() !== "openai" ||
          input.context.modelPolicy["providerFamily"] !== this.pricing.provider || input.context.modelPolicy["model"] !== this.pricing.model) {
        return editorialInvalid("EDITORIAL_FALLBACK_NOT_AUTHORIZED", "fallback.policy");
      }
      maximumMinor = calculateLLMTokenCost({ provider: this.pricing.provider, model: this.pricing.model,
        inputTokens: input.context.maxTokens, outputTokens: input.maxOutputTokens, policy: this.pricing }).amountMinor;
      if (maximumMinor > this.policy.maximumMinor) return editorialInvalid("EDITORIAL_FALLBACK_BUDGET_EXCEEDED", "fallback.maximumMinor");
      sources = await this.repository.sources(target);
      if (sources.length < 1) return editorialInvalid("EDITORIAL_DOSSIER_SOURCE_MISMATCH", "fallback.sources");
    }
    if(dossier) reason="PRIORITY_PRESENT";
    const claimId = await this.repository.claim({ target, route: dossier ? "IMPORT" : "OPENAI_API", reason,
      maximumMinor, currency: this.pricing.currency, contentHash: dossier?.contentHash ?? null });
    try {
      let script: ScriptVersion;
      if (dossier) {
        const providerRunId = await this.repository.recordImport(target, dossier, claimId);
        const editorialRevisionKey = await this.repository.revisionKeyForClaim?.(claimId) ?? null;
        script = await this.create.execute({ context: input.context, formatKey: input.formatKey,
          rawOutput: dossier.script, providerRunId, ...(editorialRevisionKey === null ? {} : {editorialRevisionKey}) });
      } else {
        script = await this.fallback.execute({ ...input, singleAttempt: true });
        // Preserve an API dossier with the same envelope/validator; no human approval is inferred.
        const generated = { schemaVersion: "editorial-dossier.v1" as const, editorialId: claimId, revision: 1,
          target, subject: script.titleCandidate, angle: context.payload.angle, audience: context.payload.audience,
          language: input.context.language, sources,
          script: script.structuredOutput, youtube: { titles: [script.titleCandidate], description: script.titleCandidate,
            thumbnailIdeas: [...new Set(script.structuredOutput.sections.map(section => section.visualIntent))].slice(0, 3) }, provenance: { origin: "OPENAI_API" as const,
            model: this.pricing.model, reference: script.providerRunId ?? claimId }, validationStatus: "PENDING_REVIEW" as const };
        // URLs come from PostgreSQL; metadata are proposals only. Human review remains mandatory.
        dossier = parseEditorialDossier({ ...generated, contentHash: dossierContentHash(generated) }, input.context, input.correlationId);
      }
      await this.repository.finish(claimId, script.id, dossier);
      return script;
    } catch (error) {
      await this.repository.block(claimId);
      // A transport retry must not become a second editorial generation job.
      return editorialInvalid("EDITORIAL_GENERATION_RECONCILIATION_REQUIRED", "generation.outcome");
    }
  }
}
