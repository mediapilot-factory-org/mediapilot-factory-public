import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  tmpdir,
} from "node:os";
import {
  join,
} from "node:path";

import {
  BuildStoryPromptContext,
  ConservativeUtf8TokenEstimator,
  CreateScriptVersion,
  GenerateScriptVersion,
  LLMProviderError,
  LLMProviderRunRecorder,
  type LLMProvider,
} from "@mediapilot/application";
import {
  PILOT_FIXTURES,
  PostgresProviderRunRepository,
  PostgresScriptVersionRepository,
  PostgresStoryContextRepository,
  createDatabasePool,
  defaultPromptV1Directory,
  publishPromptsV1,
  seedPilotProfile,
} from "@mediapilot/db";
import type {
  ScriptVersion,
} from "@mediapilot/domain";
import {
  OpenAILLMProvider,
} from "@mediapilot/llm-openai";
import {
  ZaiLLMProvider,
} from "@mediapilot/llm-zai";

import {
  buildGoldenLiveDimensionScores,
} from "./build-golden-live-dimensions.js";
import {
  canonicalJson,
} from "./canonical-json.js";
import {
  evaluateGeneratedGoldenCase,
} from "./evaluate-golden-case.js";
import {
  buildGoldenFactAuditEvidenceV1,
  type GoldenFactAuditEvidenceV1,
} from "./golden-fact-audit-evidence.js";
import {
  resolveGoldenFactIdentityScopeV1,
} from "./golden-fact-identity-scope.js";
import type {
  GoldenScoreResultV1,
} from "./evaluate-golden-score.js";
import {
  buildGoldenLiveEvidence,
  type GoldenLiveCaseEvidenceV1,
  type GoldenLiveEvidenceV1,
} from "./golden-live-evidence.js";
import {
  loadGoldenLiveConfig,
} from "./golden-live-config.js";
import {
  createGoldenLiveUuid,
} from "./golden-live-identity.js";
import {
  buildGoldenLiveSeedPlan,
} from "./golden-live-seed-plan.js";
import {
  buildGoldenCorpusReport,
  renderGoldenCorpusReportMarkdown,
  type GoldenCorpusReportV1,
} from "./golden-report.js";
import {
  loadGoldenManifestBundle,
} from "./golden-manifests.js";
import {
  persistGoldenLiveSeedPlan,
} from "./persist-golden-live-seed.js";
import {
  readGoldenLiveUsageEvidence,
} from "./read-golden-live-usage.js";
import {
  evaluateGoldenPreflight,
  loadGoldenStoryFixtures,
} from "./golden-story-fixtures.js";

interface GeneratedGoldenCaseV1 {
  readonly caseId: string;
  readonly correlationId: string;
  readonly scriptVersion: ScriptVersion;
  readonly score: GoldenScoreResultV1;
  readonly factAudit:
    GoldenFactAuditEvidenceV1;
}

function requireMapValue<T>(
  values: ReadonlyMap<string, T>,
  key: string,
  label: string,
): T {
  const value = values.get(key);

  if (value === undefined) {
    throw new Error(
      `Missing ${label} for ${key}.`,
    );
  }

  return value;
}

function escapeMarkdown(
  value: string,
): string {
  return value.replace(/\|/gu, "\\|");
}

function renderGoldenLiveEvidenceMarkdown(
  evidence: GoldenLiveEvidenceV1,
  generatedAt: string,
): string {
  const totalCalls = evidence.cases.reduce(
    (total, item) =>
      total + item.providerCallCount,
    0,
  );

  const totalInputTokens = evidence.cases.reduce(
    (total, item) =>
      total + item.inputTokens,
    0,
  );

  const totalOutputTokens = evidence.cases.reduce(
    (total, item) =>
      total + item.outputTokens,
    0,
  );

  const totalCostMinor = evidence.cases.reduce(
    (total, item) =>
      total + item.costAmountMinor,
    0,
  );

  const currencies = [
    ...new Set(
      evidence.cases
        .map((item) => item.currency)
        .filter(
          (value): value is string =>
            value !== null,
        ),
    ),
  ];

  const currency =
    currencies.length === 1
      ? currencies[0]
      : currencies.length === 0
        ? "—"
        : currencies.join(", ");

  const rows = evidence.cases.map((item) =>
    [
      escapeMarkdown(item.caseId),
      item.execution,
      item.decision,
      item.recommendation,
      String(item.providerCallCount),
      String(item.inputTokens),
      String(item.outputTokens),
      String(item.costAmountMinor),
      item.currency ?? "—",
      item.scriptVersionId ?? "—",
      item.scriptVersionStatus ?? "—",
    ].join(" | ")
  );

  return [
    "# MediaPilot Golden Corpus — preuve live v1",
    "",
    `Généré le : ${generatedAt}`,
    "",
    "## Totaux",
    "",
    `- Cas : ${evidence.cases.length}`,
    `- Appels fournisseur : ${totalCalls}`,
    `- Tokens d’entrée : ${totalInputTokens}`,
    `- Tokens de sortie : ${totalOutputTokens}`,
    `- Coût exact en unités mineures : ${totalCostMinor}`,
    `- Devise : ${currency}`,
    "",
    "## Cas",
    "",
    [
      "Cas",
      "Exécution",
      "Décision",
      "Recommandation",
      "Appels",
      "Tokens entrée",
      "Tokens sortie",
      "Coût mineur",
      "Devise",
      "ScriptVersion",
      "Statut",
    ].join(" | "),
    [
      "---",
      "---",
      "---",
      "---",
      "---:",
      "---:",
      "---:",
      "---:",
      "---",
      "---",
      "---",
    ].join(" | "),
    ...rows,
    "",
  ].join("\n");
}

async function writeGoldenLiveArtifacts(
  report: GoldenCorpusReportV1,
  evidence: GoldenLiveEvidenceV1,
  generatedAt: string,
): Promise<void> {
  const directory =
    new URL("../reports/", import.meta.url);

  await mkdir(directory, {
    recursive: true,
  });

  await Promise.all([
    writeFile(
      new URL(
        "golden-corpus-live.v1.json",
        directory,
      ),
      `${canonicalJson(report)}\n`,
      "utf8",
    ),

    writeFile(
      new URL(
        "golden-corpus-live.v1.md",
        directory,
      ),
      renderGoldenCorpusReportMarkdown(report),
      "utf8",
    ),

    writeFile(
      new URL(
        "golden-live-evidence.v1.json",
        directory,
      ),
      `${canonicalJson(evidence)}\n`,
      "utf8",
    ),

    writeFile(
      new URL(
        "golden-live-evidence.v1.md",
        directory,
      ),
      renderGoldenLiveEvidenceMarkdown(
        evidence,
        generatedAt,
      ),
      "utf8",
    ),
  ]);
}

const goldenCanonicalPolicyReference =
  "policies/glm-5.2-structured.v1.json";

const goldenOpenAIPolicyReference =
  "policies/gpt-5.6-luna-structured.v1.json";

const goldenPromptSourceFileNames =
  Object.freeze([
    "research.youtube-long.fr.md",
    "script.youtube-long.fr.md",
    "metadata.youtube-long.fr.md",
  ]);

async function createOpenAIGoldenPromptDirectory():
Promise<string> {
  const directory =
    await mkdtemp(
      join(
        tmpdir(),
        "mediapilot-golden-openai-prompts-",
      ),
    );

  try {
    await cp(
      defaultPromptV1Directory,
      directory,
      {
        recursive: true,
      },
    );

    const canonicalPolicyText =
      await readFile(
        join(
          directory,
          goldenCanonicalPolicyReference,
        ),
        "utf8",
      );

    const canonicalPolicy =
      recordOrNull(
        JSON.parse(canonicalPolicyText),
      );

    if (canonicalPolicy === null) {
      throw new Error(
        "The canonical Golden model policy must be a JSON object.",
      );
    }

    const openAIPolicy = {
      ...canonicalPolicy,
      providerFamily: "OpenAI",
      model: "GPT-5.6 Luna",
    };

    await writeFile(
      join(
        directory,
        goldenOpenAIPolicyReference,
      ),
      `${JSON.stringify(
        openAIPolicy,
        null,
        2,
      )}\n`,
      "utf8",
    );

    for (
      const fileName of
      goldenPromptSourceFileNames
    ) {
      const filePath =
        join(
          directory,
          fileName,
        );

      const markdown =
        await readFile(
          filePath,
          "utf8",
        );

      const occurrenceCount =
        markdown.split(
          goldenCanonicalPolicyReference,
        ).length - 1;

      if (occurrenceCount !== 1) {
        throw new Error(
          `${fileName} must contain exactly one canonical model policy reference.`,
        );
      }

      await writeFile(
        filePath,
        markdown.replace(
          goldenCanonicalPolicyReference,
          goldenOpenAIPolicyReference,
        ),
        "utf8",
      );
    }

    return directory;
  }
  catch (error) {
    await rm(
      directory,
      {
        recursive: true,
        force: true,
      },
    );

    throw error;
  }
}

async function publishGoldenPromptsV1(
  pool:
    Parameters<typeof publishPromptsV1>[0],
  config: GoldenLiveConfig,
  options:
    Omit<
      Parameters<typeof publishPromptsV1>[1],
      "promptDirectory"
    >,
): ReturnType<typeof publishPromptsV1> {
  if (config.provider === "ZAI") {
    return publishPromptsV1(
      pool,
      options,
    );
  }

  const promptDirectory =
    await createOpenAIGoldenPromptDirectory();

  try {
    return await publishPromptsV1(
      pool,
      {
        ...options,
        promptDirectory,
      },
    );
  }
  finally {
    await rm(
      promptDirectory,
      {
        recursive: true,
        force: true,
      },
    );
  }
}
type GoldenHttpTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type GoldenLiveConfig =
  ReturnType<typeof loadGoldenLiveConfig>;

function recordOrNull(
  value: unknown,
): Record<string, unknown> | null {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  )
    ? value as Record<string, unknown>
    : null;
}

function jsonShape(
  value: unknown,
): string {
  return value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value;
}

function summarizeJsonText(
  summary: Record<string, unknown>,
  prefix: string,
  text: string,
): void {
  summary[`${prefix}Bytes`] =
    Buffer.byteLength(text, "utf8");

  try {
    const parsed: unknown =
      JSON.parse(text);

    summary[`${prefix}JsonValid`] = true;
    summary[`${prefix}Shape`] =
      jsonShape(parsed);
  }
  catch {
    summary[`${prefix}JsonValid`] = false;
  }
}

function summarizeZaiEnvelope(
  record: Record<string, unknown>,
  summary: Record<string, unknown>,
): void {
  const choices = record["choices"];

  const choice =
    Array.isArray(choices) &&
    choices.length > 0
      ? recordOrNull(choices[0])
      : null;

  summary["finishReason"] =
    choice?.["finish_reason"] ?? null;

  const message =
    recordOrNull(
      choice?.["message"],
    );

  const content =
    message?.["content"];

  summary["contentType"] =
    jsonShape(content);

  if (typeof content === "string") {
    summarizeJsonText(
      summary,
      "content",
      content,
    );
  }
}

function summarizeOpenAIEnvelope(
  record: Record<string, unknown>,
  summary: Record<string, unknown>,
): void {
  summary["responseStatus"] =
    record["status"] ?? null;

  const output = record["output"];

  summary["outputCount"] =
    Array.isArray(output)
      ? output.length
      : null;

  const textParts: string[] = [];
  let refusalCount = 0;
  let messageCount = 0;

  if (Array.isArray(output)) {
    for (const rawItem of output) {
      const item =
        recordOrNull(rawItem);

      if (
        item === null ||
        item["type"] !== "message"
      ) {
        continue;
      }

      messageCount += 1;

      const content = item["content"];

      if (!Array.isArray(content)) {
        continue;
      }

      for (const rawContent of content) {
        const contentItem =
          recordOrNull(rawContent);

        if (contentItem === null) {
          continue;
        }

        if (
          contentItem["type"] ===
          "refusal"
        ) {
          refusalCount += 1;
          continue;
        }

        if (
          contentItem["type"] ===
            "output_text" &&
          typeof contentItem["text"] ===
            "string"
        ) {
          textParts.push(
            contentItem["text"],
          );
        }
      }
    }
  }

  summary["messageCount"] =
    messageCount;

  summary["outputTextCount"] =
    textParts.length;

  summary["refusalCount"] =
    refusalCount;

  if (textParts.length > 0) {
    summarizeJsonText(
      summary,
      "outputText",
      textParts.join(""),
    );
  }
}

function createGoldenDiagnosticTransport(
  provider: GoldenLiveConfig["provider"],
): GoldenHttpTransport {
  return async (
    input,
    init,
  ): Promise<Response> => {
    const response =
      await fetch(input, init);

    const tag =
      provider === "OPENAI"
        ? "golden-openai-safe"
        : "golden-zai-safe";

    try {
      const body =
        await response.clone().text();

      const summary:
        Record<string, unknown> = {
          provider,
          httpStatus:
            response.status,
          responseBytes:
            Buffer.byteLength(
              body,
              "utf8",
            ),
          envelopeJsonValid:
            false,
        };

      try {
        const envelope: unknown =
          JSON.parse(body);

        summary["envelopeJsonValid"] =
          true;

        const record =
          recordOrNull(envelope);

        if (record !== null) {
          if (provider === "OPENAI") {
            summarizeOpenAIEnvelope(
              record,
              summary,
            );
          }
          else {
            summarizeZaiEnvelope(
              record,
              summary,
            );
          }
        }
      }
      catch {
        // Le corps fournisseur brut
        // n’est jamais journalisé.
      }

      console.error(
        `[${tag}] ${JSON.stringify(summary)}`,
      );
    }
    catch {
      console.error(
        `[${tag}] response summary unavailable`,
      );
    }

    return response;
  };
}

function customEndpointOptions(
  endpoint: string | undefined,
): Readonly<{
  endpoint?: string;
  allowedEndpointHosts?: readonly string[];
}> {
  if (endpoint === undefined) {
    return Object.freeze({});
  }

  return Object.freeze({
    endpoint,
    allowedEndpointHosts:
      Object.freeze([
        new URL(endpoint).hostname,
      ]),
  });
}

function createGoldenLiveProvider(
  config: GoldenLiveConfig,
): LLMProvider {
  const endpointOptions =
    customEndpointOptions(
      config.endpoint,
    );

  switch (config.provider) {
    case "ZAI":
      return new ZaiLLMProvider({
        apiKey: config.apiKey,
        thinkingMode: "disabled",
        temperature: 0,
        transport:
          createGoldenDiagnosticTransport(
            "ZAI",
          ),
        ...endpointOptions,
      });

    case "OPENAI":
      return new OpenAILLMProvider({
        apiKey: config.apiKey,
        reasoningEffort: "low",
        textVerbosity: "high",
        transport:
          createGoldenDiagnosticTransport(
            "OPENAI",
          ),
        ...endpointOptions,
      });
  }
}
async function runGoldenLiveEvaluation(): Promise<void> {
  const config = loadGoldenLiveConfig();
  const generatedAt = new Date().toISOString();

  const requestedCaseIdRaw =
    process.env["MEDIAPILOT_GOLDEN_CASE_ID"];

  const requestedCaseId =
    requestedCaseIdRaw === undefined
      ? null
      : requestedCaseIdRaw.trim();

  if (requestedCaseId === "") {
    throw new Error(
      "MEDIAPILOT_GOLDEN_CASE_ID must not be blank.",
    );
  }

  const manifests =
    await loadGoldenManifestBundle();

  const fixtures =
    await loadGoldenStoryFixtures(manifests);

  if (requestedCaseId !== null) {
    const requestedCase =
      manifests.corpus.cases.find(
        (item) => item.id === requestedCaseId,
      );

    if (requestedCase === undefined) {
      throw new Error(
        `Unknown Golden case: ${requestedCaseId}.`,
      );
    }

    if (
      requestedCase.expectedExecution !==
      "GENERATE"
    ) {
      throw new Error(
        `Blocked Golden case cannot call ${config.pricingPolicy.provider}: ${requestedCaseId}.`,
      );
    }
  }

  const corpusByCaseId = new Map(
    manifests.corpus.cases.map(
      (item) => [item.id, item] as const,
    ),
  );

  const fixtureByCaseId = new Map(
    fixtures.cases.map(
      (item) => [item.caseId, item] as const,
    ),
  );

  const preflights =
    manifests.corpus.cases.map(
      (corpusCase) =>
        evaluateGoldenPreflight(
          corpusCase,
          requireMapValue(
            fixtureByCaseId,
            corpusCase.id,
            "Golden fixture",
          ),
        ),
    );

  const generatedPreflights =
    preflights.filter(
      (item) => item.execution === "GENERATE",
    );

  const blockedPreflights =
    preflights.filter(
      (item) => item.execution === "BLOCK",
    );

  if (
    generatedPreflights.length !== 8 ||
    blockedPreflights.length !== 2
  ) {
    throw new Error(
      "Golden corpus must contain exactly 8 generated and 2 blocked cases.",
    );
  }

  await seedPilotProfile({
    connectionString: config.databaseUrl,
  });

  const pool = createDatabasePool({
    connectionString: config.databaseUrl,
    maxConnections: 4,
  });

  try {
    const publishedPrompts =
      await publishGoldenPromptsV1(
        pool,
        config,
        {
          workspaceId:
            PILOT_FIXTURES.workspace.id,
          publishedBy:
            PILOT_FIXTURES.owner.id,
        },
      );

    const scriptPrompt =
      publishedPrompts.find(
        (item) =>
          item.definition.key ===
          "script.youtube-long.fr",
      );

    if (scriptPrompt === undefined) {
      throw new Error(
        "Published Script prompt v1 was not found.",
      );
    }

    const seedPlan =
      buildGoldenLiveSeedPlan(
        manifests,
        fixtures,
        {
          workspaceId:
            PILOT_FIXTURES.workspace.id,
          channelProfileId:
            PILOT_FIXTURES.channelProfile.id,
          approvedBy:
            PILOT_FIXTURES.owner.id,
        },
      );

    if (seedPlan.generatedCases.length !== 8) {
      throw new Error(
        "Golden live seed must contain exactly 8 generated cases.",
      );
    }

    const persistedSeed =
      await persistGoldenLiveSeedPlan(
        pool,
        seedPlan,
      );
    const seedCaseByCaseId = new Map(
      seedPlan.generatedCases.map(
        (seedCase) =>
          [seedCase.caseId, seedCase] as const,
      ),
    );

    if (persistedSeed.cases.length !== 8) {
      throw new Error(
        "Golden live persistence must approve exactly 8 Stories.",
      );
    }

    const provider =
      createGoldenLiveProvider(config);

    const contextBuilder =
      new BuildStoryPromptContext(
        new PostgresStoryContextRepository(
          pool,
        ),
        new ConservativeUtf8TokenEstimator(),
      );

    const providerRunRecorder =
      new LLMProviderRunRecorder(
        new PostgresProviderRunRepository(
          pool,
        ),
        config.pricingPolicy,
      );

    const generator =
      new GenerateScriptVersion(
        provider,
        providerRunRecorder,
        new CreateScriptVersion(
          new PostgresScriptVersionRepository(
            pool,
          ),
        ),
      );

    const generatedCases:
      GeneratedGoldenCaseV1[] = [];

    for (
      const persistedCase of
      persistedSeed.cases
    ) {
      if (
        requestedCaseId !== null &&
        persistedCase.caseId !== requestedCaseId
      ) {
        continue;
      }

      const corpusCase = requireMapValue(
        corpusByCaseId,
        persistedCase.caseId,
        "Golden corpus case",
      );

      const fixture = requireMapValue(
        fixtureByCaseId,
        persistedCase.caseId,
        "Golden fixture",
      );
      const seedCase = requireMapValue(
        seedCaseByCaseId,
        persistedCase.caseId,
        "Golden live seed case",
      );
      const factIdentityScope =
        resolveGoldenFactIdentityScopeV1({
          fixture,
          identitySpace: "RUNTIME",
          logicalToRuntimeFactIds:
            seedCase.facts.map((fact) => ({
              logicalId: fact.logicalId,
              runtimeId: fact.id,
            })),
        });

      const correlationId =
        createGoldenLiveUuid(
          "CORRELATION",
          [
            generatedAt,
            persistedCase.caseId,
            persistedCase.storyId,
            scriptPrompt.version.id,
          ],
        );

      console.log(
        `[golden-live] ${persistedCase.caseId}: génération ${config.pricingPolicy.provider} ${config.pricingPolicy.model}`,
      );

      const context =
        await contextBuilder.execute({
          workspaceId:
            PILOT_FIXTURES.workspace.id,
          storyId:
            persistedCase.storyId,
          promptVersionId:
            scriptPrompt.version.id,
          kind: "SCRIPT",
          targetDurationMinutes:
            fixture.story
              .targetDurationMinutes,
          editorialRules:
            fixture.story.editorialRules,
        });

      const scriptVersion =
        await generator.execute({
          context,
          formatKey: "youtube-long",
          correlationId,
          maxOutputTokens:
            config.maxOutputTokens,
          timeoutMs:
            config.timeoutMs,
        });

      if (scriptVersion.providerRunId === null) {
        throw new Error(
          `${persistedCase.caseId} has no linked ProviderRun.`,
        );
      }

      const dimensions =
        buildGoldenLiveDimensionScores({
          policy: manifests.policy,
          fixture,
          factIdentityScope,
          output:
            scriptVersion.structuredOutput,
        });

      const evaluation =
        evaluateGeneratedGoldenCase({
          policy: manifests.policy,
          corpusCase,
          fixture,
          factIdentityScope,
          output:
            scriptVersion.structuredOutput,
          dimensions,
        });

      generatedCases.push({
        caseId:
          persistedCase.caseId,
        correlationId,
        scriptVersion,
        score: evaluation.score,
        factAudit:
          buildGoldenFactAuditEvidenceV1(
            factIdentityScope,
            evaluation.audit,
          ),
      });

      console.log(
        JSON.stringify({
          caseId:
            persistedCase.caseId,
          score:
            evaluation.score.score,
          decision:
            evaluation.score.decision,
          expectedDecision:
            evaluation.score
              .expectedDecision,
          matched:
            evaluation.score
              .expectedDecisionMatched,
          scriptVersionId:
            scriptVersion.id,
          scriptVersionStatus:
            scriptVersion.status,
        }),
      );
    }

    if (
      requestedCaseId !== null &&
      generatedCases.length !== 1
    ) {
      throw new Error(
        `Expected exactly one generated case for ${requestedCaseId}.`,
      );
    }

    const usage =
      await readGoldenLiveUsageEvidence(
        pool,
        generatedCases.map(
          (item) => {
            if (
              item.scriptVersion
                .providerRunId === null
            ) {
              throw new Error(
                `${item.caseId} has no ProviderRun.`,
              );
            }

            return {
              caseId: item.caseId,
              workspaceId:
                PILOT_FIXTURES.workspace.id,
              correlationId:
                item.correlationId,
              scriptVersionId:
                item.scriptVersion.id,
              providerRunId:
                item.scriptVersion
                  .providerRunId,
            };
          },
        ),
      );

    if (requestedCaseId !== null) {
      const generated = generatedCases[0];
      const caseUsage = usage[0];

      if (
        generated === undefined ||
        caseUsage === undefined
      ) {
        throw new Error(
          `Missing focused live result for ${requestedCaseId}.`,
        );
      }

      console.log(
        JSON.stringify({
          mode: "LIVE_CASE",
          caseId: generated.caseId,
          score: generated.score.score,
          decision: generated.score.decision,
          expectedDecision:
            generated.score.expectedDecision,
          expectedDecisionMatched:
            generated.score
              .expectedDecisionMatched,
          hardFailures:
            generated.score.hardFailures,
          factIdentitySpace:
            generated.factAudit
              .factIdentitySpace,
          unauthorizedFactIds:
            generated.factAudit
              .unauthorizedFactIds,
          unauthorizedFactIdsTruncated:
            generated.factAudit
              .unauthorizedFactIdsTruncated,
          affectedSectionIndexes:
            generated.factAudit
              .affectedSectionIndexes,
          affectedSectionIndexesTruncated:
            generated.factAudit
              .affectedSectionIndexesTruncated,
          providerCallCount:
            caseUsage.providerCallCount,
          inputTokens:
            caseUsage.inputTokens,
          outputTokens:
            caseUsage.outputTokens,
          costAmountMinor:
            caseUsage.costAmountMinor,
          currency:
            caseUsage.currency,
          scriptVersionId:
            caseUsage.scriptVersionId,
          scriptVersionStatus:
            caseUsage.scriptVersionStatus,
        }),
      );

      return;
    }

    const generatedByCaseId = new Map(
      generatedCases.map(
        (item) =>
          [item.caseId, item] as const,
      ),
    );

    const usageByCaseId = new Map(
      usage.map(
        (item) =>
          [item.caseId, item] as const,
      ),
    );

    const evidenceInputs:
      GoldenLiveCaseEvidenceV1[] =
      manifests.corpus.cases.map(
        (
          corpusCase,
        ): GoldenLiveCaseEvidenceV1 => {
          if (
            corpusCase.expectedExecution ===
            "BLOCK"
          ) {
            return {
              caseId: corpusCase.id,
              execution: "BLOCK",
              decision:
                corpusCase.expectedDecision,
              providerCallCount: 0,
              inputTokens: 0,
              outputTokens: 0,
              costAmountMinor: 0,
              currency: null,
              scriptVersionId: null,
              scriptVersionStatus: null,
              factAudit: null,
            };
          }

          const generated =
            requireMapValue(
              generatedByCaseId,
              corpusCase.id,
              "generated Golden case",
            );

          const caseUsage =
            requireMapValue(
              usageByCaseId,
              corpusCase.id,
              "Golden usage evidence",
            );

          return {
            caseId: corpusCase.id,
            execution: "GENERATE",
            decision:
              generated.score.decision,
            providerCallCount:
              caseUsage.providerCallCount,
            inputTokens:
              caseUsage.inputTokens,
            outputTokens:
              caseUsage.outputTokens,
            costAmountMinor:
              caseUsage.costAmountMinor,
            currency:
              caseUsage.currency,
            scriptVersionId:
              caseUsage.scriptVersionId,
            scriptVersionStatus:
              caseUsage
                .scriptVersionStatus,
            factAudit:
              generated.factAudit,
          };
        },
      );

    const evidence =
      buildGoldenLiveEvidence(
        manifests,
        evidenceInputs,
      );

    const report =
      buildGoldenCorpusReport({
        manifests,
        preflights,
        scores: generatedCases.map(
          (item) => item.score,
        ),
        generatedAt,
        mode: "LIVE",
        providerIdentity: {
          provider:
            config.pricingPolicy.provider,
          model:
            config.pricingPolicy.model,
        },
      });

    await writeGoldenLiveArtifacts(
      report,
      evidence,
      generatedAt,
    );

    const totals = evidence.cases.reduce(
      (result, item) => ({
        calls:
          result.calls +
          item.providerCallCount,
        inputTokens:
          result.inputTokens +
          item.inputTokens,
        outputTokens:
          result.outputTokens +
          item.outputTokens,
        costAmountMinor:
          result.costAmountMinor +
          item.costAmountMinor,
      }),
      {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        costAmountMinor: 0,
      },
    );

    const currencies = [
      ...new Set(
        evidence.cases
          .map((item) => item.currency)
          .filter(
            (value): value is string =>
              value !== null,
          ),
      ),
    ];

    console.log(
      JSON.stringify({
        provider:
          config.pricingPolicy.provider,
        model:
          config.pricingPolicy.model,
        mode: report.mode,
        total: report.summary.total,
        generated:
          report.summary.generated,
        blocked:
          report.summary.blocked,
        pass: report.summary.pass,
        review: report.summary.review,
        fail: report.summary.fail,
        expectedMatched:
          report.summary.expectedMatched,
        editorialThresholdReached:
          report.summary
            .editorialThresholdReached,
        providerCalls: totals.calls,
        inputTokens:
          totals.inputTokens,
        outputTokens:
          totals.outputTokens,
        costAmountMinor:
          totals.costAmountMinor,
        currency:
          currencies.length === 1
            ? currencies[0]
            : currencies,
      }),
    );
  }
  finally {
    await pool.end();
  }
}

try {
  await runGoldenLiveEvaluation();
}
catch (error) {
  if (error instanceof LLMProviderError) {
    console.error(
      `[golden-validation-safe] ${JSON.stringify({
        classification: error.classification,
        code: error.code,
        details: error.details ?? null,
      })}`,
    );
  }

  console.error(
    error instanceof Error
      ? error.stack ?? error.message
      : error,
  );

  process.exitCode = 1;
}
