import { randomUUID } from "node:crypto";
import type { ScriptOutputV1 } from "@mediapilot/domain";
import { BuildCanonicalEditorialScriptContext, BuildStoryPromptContext, ConservativeUtf8TokenEstimator,
  assertPreparedScriptPromptContextV1, ResolveApprovedStoryAuthorities, ImportEditorialDossier, dossierContentHash, editorialTarget } from "@mediapilot/application";
import { PostgresEditorialRuntimeAuthorityReader, PostgresStoryRepository, PostgresStrategyVersionRepository,
  PostgresTemplateVersionAuthorityRepository, PostgresStoryContextRepository, PostgresEditorialDossierRepository } from "@mediapilot/db";

// Nominal integration scenarios enter through the same canonical context and durable import as an OWNER dossier.
export async function seedEditorialDossier(input: {
  pool: ConstructorParameters<typeof PostgresStoryRepository>[0]; workspaceId: string; storyId: string;
  actorId: string; correlationId: string; promptVersionNumber: number; script: ScriptOutputV1;
}): Promise<void> {
  const stories = new PostgresStoryRepository(input.pool);
  const story = await stories.findById(input.workspaceId, input.storyId);
  if (!story?.frozenStrategyVersionId || !story.frozenTemplateVersionId) throw Error("Fixture requires frozen Story authorities");
  const authorities = await new ResolveApprovedStoryAuthorities(new PostgresEditorialRuntimeAuthorityReader(input.pool),
    stories, new PostgresStrategyVersionRepository(input.pool), new PostgresTemplateVersionAuthorityRepository(input.pool)).resolve({
      workspaceId: input.workspaceId, storyId: input.storyId, strategyVersionId: story.frozenStrategyVersionId,
      templateVersionId: story.frozenTemplateVersionId });
  const context = assertPreparedScriptPromptContextV1(await new BuildCanonicalEditorialScriptContext(new BuildStoryPromptContext(
    new PostgresStoryContextRepository(input.pool), new ConservativeUtf8TokenEstimator()), 7, false, input.promptVersionNumber)
    .execute({ workspaceId: input.workspaceId, storyId: input.storyId, authorities }));
  const target = editorialTarget(context, input.correlationId);
  const repository = new PostgresEditorialDossierRepository(input.pool);
  const dossier = { schemaVersion: "editorial-dossier.v1", editorialId: randomUUID(), revision: 1, target,
    subject: input.script.titleCandidate, angle: context.payload.angle, audience: context.payload.audience, language: context.language,
    sources: await repository.sources(target), script: input.script,
    youtube: { titles: [input.script.titleCandidate], description: input.script.hook,
      thumbnailIdeas: [...new Set(input.script.sections.map(section => section.visualIntent))].slice(0, 3) },
    provenance: { origin: "CODEX", model: null, reference: "synthetic-integration-fixture" }, validationStatus: "PENDING_REVIEW" };
  await new ImportEditorialDossier(repository).execute({ context, correlationId: input.correlationId,
    formatKey: "youtube-long", maxOutputTokens: 4096, timeoutMs: 60000,
    dossier: { ...dossier, contentHash: dossierContentHash(dossier) }, actorId: input.actorId });
}
