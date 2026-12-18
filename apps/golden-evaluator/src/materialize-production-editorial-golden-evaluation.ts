import type {
  CanonicalEditorialScriptContextBuilder,
  EditorialGoldenEvaluationMaterializer,
  EditorialGoldenEvaluationWriter,
  MaterializeEditorialGoldenEvaluationInput,
} from "@mediapilot/application";
import {
  assertPreparedScriptPromptContextV1,
} from "@mediapilot/application";

import {
  buildEditorialQualityMeasurementV1,
} from "./build-editorial-quality-measurement.js";
import {
  buildEditorialSourceReadinessV1,
} from "./build-editorial-source-readiness.js";
import {
  buildGoldenLiveDimensionScores,
} from "./build-golden-live-dimensions.js";
import {
  auditScriptOutput,
} from "./audit-script-output.js";
import {
  measureGoldenQuality,
} from "./evaluate-golden-score.js";
import {
  resolveGoldenFactIdentityScopeV1,
} from "./golden-fact-identity-scope.js";
import {
  loadGoldenManifestBundle,
} from "./golden-manifests.js";
import type {
  GoldenStoryFixtureV1,
} from "./golden-story-fixtures.js";
import {
  evaluateGoldenSourcePreflight,
} from "./golden-story-fixtures.js";

function productionCaseId(
  scriptVersionId: string,
): string {
  return `production-script:${scriptVersionId}`;
}

/**
 * Executes the existing Golden preflight, audit, dimension scoring, and score
 * policy against exact production authorities. The adapter never accepts a
 * score, measurement, or policy report from its caller.
 */
export class MaterializeProductionEditorialGoldenEvaluation
  implements EditorialGoldenEvaluationMaterializer {
  public constructor(
    private readonly canonicalContext:
      CanonicalEditorialScriptContextBuilder,
    private readonly evaluations:
      EditorialGoldenEvaluationWriter,
  ) {}

  public async materialize(
    input: MaterializeEditorialGoldenEvaluationInput,
  ): Promise<void> {
    const context = assertPreparedScriptPromptContextV1(
      await this.canonicalContext.execute({
        workspaceId: input.workspaceId,
        storyId: input.storyId,
        authorities: input.authorities,
      }),
    );
    const script = input.scriptVersion;
    const editorialEligible =
      input.authorities.story.status === "APPROVED" &&
      input.authorities.story.riskLevel !== "BLOCKED";
    if (
      input.authorities.story.id !== input.storyId ||
      input.authorities.story.workspaceId !== input.workspaceId ||
      input.authorities.story.status !== "APPROVED" ||
      input.authorities.story.riskLevel === "BLOCKED" ||
      script.storyId !== input.storyId ||
      script.status !== "APPROVED" ||
      script.approvedBy === null ||
      script.approvedAt === null ||
      script.storyVersion !== context.storyVersion ||
      script.factsVersion !== context.factsVersion ||
      script.promptVersionId !== context.promptVersionId
    ) {
      throw new Error(
        "Golden production evaluation requires the exact approved ScriptVersion and canonical source authority.",
      );
    }

    const manifests = await loadGoldenManifestBundle();
    const fixture: GoldenStoryFixtureV1 = Object.freeze({
      caseId: productionCaseId(script.id),
      referenceProfileId:
        input.authorities.template.templateVersionId,
      editorialEligible,
      story: Object.freeze({
        angle: context.payload.angle,
        promise: context.payload.promise,
        whyNow: context.payload.whyNow,
        viewerValue: context.payload.viewerValue,
        audience: context.payload.audience,
        targetDurationMinutes: context.documentaryDuration === undefined
          ? context.targetDurationMinutes
          : context.documentaryDuration.targetMs / 60_000,
        editorialRules: Object.freeze({
          tone:
            context.payload.editorialRules?.tone ??
            input.authorities.strategy.content.editorialStyle,
          forbiddenPatterns: Object.freeze([
            ...(context.payload.editorialRules
              ?.forbiddenPatterns ?? []),
          ]),
        }),
      }),
      // Production category has no corpus-only review gate; these values are
      // structurally required by the existing evaluator and never scored.
      controls: Object.freeze({
        freshness: "STANDARD",
        visualAvailability: "NORMAL",
        redundancyRisk: "NONE",
      }),
      facts: Object.freeze(
        context.facts.map((fact) => Object.freeze({
          id: fact.id,
          statement: fact.statement,
          verificationStatus: "VERIFIED" as const,
          sourceIds: Object.freeze([...fact.sourceIds]),
        })),
      ),
      authorizedSources: Object.freeze([
        ...context.snapshot.authorizedSources,
      ]),
    });
    const factIdentityScope =
      resolveGoldenFactIdentityScopeV1({
        fixture,
        identitySpace: "LOGICAL",
      });
    const dimensions = buildGoldenLiveDimensionScores({
      policy: manifests.policy,
      fixture,
      factIdentityScope,
      output: script.structuredOutput,
    });
    const preflight = evaluateGoldenSourcePreflight(fixture);
    if (preflight.execution !== "GENERATE") {
      throw new Error(
        "Golden source preflight blocked the production ScriptVersion.",
      );
    }
    const audit = auditScriptOutput({
      output: script.structuredOutput,
      allowedFactIds: factIdentityScope.allowedFactIds,
      rejectedFactIds: factIdentityScope.rejectedFactIds,
    });
    const score = measureGoldenQuality(manifests.policy, {
      caseId: fixture.caseId,
      dimensions,
      hardFailures: audit.hardFailures,
    });

    await this.evaluations.record({
      workspaceId: input.workspaceId,
      storyId: input.storyId,
      scriptVersionId: script.id,
      sourceReadiness: buildEditorialSourceReadinessV1({
        storyId: input.storyId,
        preflight,
      }),
      measurement: buildEditorialQualityMeasurementV1({
        scriptVersionId: script.id,
        policy: manifests.policy,
        score,
      }),
    });
  }
}
