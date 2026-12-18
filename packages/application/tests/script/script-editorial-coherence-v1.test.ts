import assert from "node:assert/strict";
import test from "node:test";

import type { ScriptOutputV1 } from "@mediapilot/domain";

import {
  maximumScriptFactNarrativeSpansV1,
  scriptEditorialCoherenceIssuesV1,
} from "../../src/script/script-editorial-coherence-v1.js";

function output(
  sections: ScriptOutputV1["sections"],
): ScriptOutputV1 {
  return Object.freeze({
    titleCandidate: "Titre",
    hook: "Pourquoi ce phénomène mérite-t-il une explication complète aujourd'hui ?",
    sections: Object.freeze([...sections]),
    conclusion: "La progression explique finalement le phénomène sans revenir en arrière inutilement.",
    metadata: Object.freeze({
      wordCount: 900,
      estimatedDurationSeconds: 420,
    }),
    warnings: Object.freeze([]),
  });
}

function section(
  narration: string,
  factIds: readonly string[],
): ScriptOutputV1["sections"][number] {
  return Object.freeze({
    heading: "Partie",
    narration,
    factIds: Object.freeze([...factIds]),
    visualIntent: "Illustration éditoriale distincte",
  });
}

test("rejects normalized duplicate narrated sections", () => {
  const issues = scriptEditorialCoherenceIssuesV1(
    output([
      section("La lumière bleue traverse ici une atmosphère calme et visible.", ["fact-1"]),
      section("La lumière bleue traverse ici une atmosphère calme et visible !", ["fact-1"]),
    ]),
    new Set(["fact-1"]),
  );

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.code, "SCRIPT_NARRATION_DUPLICATE");
  assert.equal(issues[0]?.path, "$.sections[1].narration");
});

test("allows one fact to support many contiguous narrated sections", () => {
  const sections = Array.from({ length: 12 }, (_, index) =>
    section(
      `Cette phrase numéro ${index + 1} développe le même fait dans un cluster continu.`,
      ["fact-1"],
    ),
  );

  assert.deepEqual(
    scriptEditorialCoherenceIssuesV1(output(sections), new Set(["fact-1"])),
    [],
  );
});

test("allows four disjoint fact clusters but rejects the fifth re-entry", () => {
  const sections: ScriptOutputV1["sections"][number][] = [];

  for (let span = 1; span <= maximumScriptFactNarrativeSpansV1 + 1; span += 1) {
    sections.push(
      section(
        `Le cluster ${span} apporte une explication factuelle distincte et correctement ordonnée.`,
        ["fact-1"],
      ),
    );
    if (span <= maximumScriptFactNarrativeSpansV1) {
      sections.push(
        section(
          `La transition ${span} développe maintenant une autre idée avant la suite du récit.`,
          ["fact-2"],
        ),
      );
    }
  }

  const issues = scriptEditorialCoherenceIssuesV1(
    output(sections),
    new Set(["fact-1", "fact-2"]),
  );

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.code, "SCRIPT_FACT_FRAGMENTED");
  assert.equal(issues[0]?.path, "$.sections[8].factIds");
});

test("ignores unknown fact ids because authority validation owns that error", () => {
  const issues = scriptEditorialCoherenceIssuesV1(
    output([
      section("Une première phrase référence un identifiant qui sera rejeté ailleurs.", ["unknown"]),
      section("Une seconde phrase reste différente et ne crée aucune fausse fragmentation.", ["unknown"]),
    ]),
    new Set(["fact-1"]),
  );

  assert.deepEqual(issues, []);
});

test("requires provenance for the production factual narration that Golden rejects", () => {
  const issues = scriptEditorialCoherenceIssuesV1(
    output([
      section(
        "Selon la direction, la diffusion supplémentaire peut aussi rendre le ciel plus pâle ou blanchâtre.",
        [],
      ),
    ]),
    new Set(["fact-1"]),
  );

  assert.deepEqual(issues, [{
    path: "$.sections[0].factIds",
    code: "SCRIPT_FACT_TRACEABILITY_REQUIRED",
    message: "A narration with a factual signal must reference at least one approved fact.",
  }]);
});

test("allows neutral narration without provenance and factual narration with an approved fact", () => {
  const issues = scriptEditorialCoherenceIssuesV1(
    output([
      section(
        "Le récit prend ici le temps d'installer une atmosphère calme avant la suite.",
        [],
      ),
      section(
        "Selon la direction, cette évolution peut aussi rendre le ciel plus pâle.",
        ["fact-1"],
      ),
    ]),
    new Set(["fact-1"]),
  );

  assert.deepEqual(issues, []);
});

