import { readFile } from "node:fs/promises";
import { deriveScriptVersionContent, parseEditorialDossier, assertPreparedScriptPromptContextV1 } from "../../packages/application/src/index.js";

const [contextPath,dossierPath]=process.argv.slice(2);
if(!contextPath||!dossierPath||process.argv.length!==4)throw new Error("Usage: tsx ops/editorial/validate-dossier.ts context.json dossier.json");
const loaded=JSON.parse(await readFile(contextPath,"utf8"));
const context=assertPreparedScriptPromptContextV1(loaded.context??loaded);
const raw=JSON.parse(await readFile(dossierPath,"utf8"));
const dossier=parseEditorialDossier(raw,context,raw.target?.correlationId);
const script=deriveScriptVersionContent({workspaceId:context.snapshot.workspaceId,storyId:context.snapshot.story.id,promptVersionId:context.promptVersionId,
  formatKey:"youtube-long",inputHash:context.inputHash,output:dossier.script});
process.stdout.write(JSON.stringify({schemaVersion:"editorial-dossier-dry-run.v1",editorialId:dossier.editorialId,contentHash:dossier.contentHash,
  scriptOutputHash:script.outputHash,wordCount:script.wordCount,estimatedDurationMs:script.estimatedDurationMs,units:script.units.length,
  validationStatus:dossier.validationStatus,apiCalls:0,productionRunsCreated:0,rightsDecisionsCreated:0,humanApprovalCreated:false},null,2)+"\n");
