import { readFile } from "node:fs/promises";
import { assertPreparedScriptPromptContextV1, dossierContentHash, editorialTarget, parseEditorialDossier, type EditorialDossier } from "../../packages/application/src/index.js";

const [templatePath,templateContextPath,authorityPath]=process.argv.slice(2);
if(!templatePath||!templateContextPath||!authorityPath||process.argv.length!==5)throw new Error("Usage: tsx ops/editorial/bind-dossier.ts template.json synthetic-context.json core-context-response.json");
const template=JSON.parse(await readFile(templatePath,"utf8")) as EditorialDossier;
const proposed=assertPreparedScriptPromptContextV1(JSON.parse(await readFile(templateContextPath,"utf8")));
const authority=JSON.parse(await readFile(authorityPath,"utf8"));
const context=assertPreparedScriptPromptContextV1(authority.context);
if(!Array.isArray(authority.sources)||typeof authority.target?.correlationId!=="string")throw new Error("Exact Core context and sources are required");
const identities=new Map<string,string>();
for(const fact of proposed.facts){
  const matches=context.facts.filter(item=>item.statement===fact.statement);
  if(matches.length!==1)throw new Error("Every proposed fact must match one durably verified fact verbatim");
  identities.set(fact.id,matches[0]!.id);
}
const script={...template.script,sections:template.script.sections.map(section=>({...section,factIds:section.factIds.map(id=>{
  const actual=identities.get(id);if(!actual)throw new Error("Unresolved fact identity");return actual;
})}))};
const bound={...template,target:editorialTarget(context,authority.target.correlationId),angle:context.payload.angle,audience:context.payload.audience,language:context.language,
  sources:authority.sources,script,validationStatus:"PENDING_REVIEW" as const};
const dossier=parseEditorialDossier({...bound,contentHash:dossierContentHash(bound)},context,authority.target.correlationId);
process.stdout.write(JSON.stringify(dossier,null,2)+"\n");
