import {
  Buffer,
} from "node:buffer";
import {
  createHash,
} from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import {
  join,
} from "node:path";
import {
  fileURLToPath,
} from "node:url";

import {
  createVoiceSynthesisRequest,
} from "@mediapilot/application";

import {
  GoogleVoiceProvider,
} from "../src/index.js";

interface ComparisonCorpus {
  readonly schemaVersion: 1;
  readonly corpusVersion: string;
  readonly languageCode: "fr-FR";
  readonly plainText: string;
  readonly ssml: string;
}

interface Candidate {
  readonly blindId: "candidate-a" | "candidate-b" | "candidate-c";
  readonly profileKey: string;
  readonly voiceName: string;
}

const candidates: readonly Candidate[] = Object.freeze([
  Object.freeze({
    blindId: "candidate-a",
    profileKey: "s6-002-candidate-a",
    voiceName: "fr-FR-Polyglot-1",
  }),
  Object.freeze({
    blindId: "candidate-b",
    profileKey: "s6-002-candidate-b",
    voiceName: "fr-FR-Neural2-G",
  }),
  Object.freeze({
    blindId: "candidate-c",
    profileKey: "s6-002-candidate-c",
    voiceName: "fr-FR-Neural2-F",
  }),
]);

const corpusPath = fileURLToPath(
  new URL(
    "../data/french-voice-comparison-corpus.v1.json",
    import.meta.url,
  ),
);

const outputDirectory = fileURLToPath(
  new URL(
    "../../../tmp/s6-002-google-voices/",
    import.meta.url,
  ),
);

function requiredEnvironment(name: string): string {
  const value = process.env[name];

  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(`${name} is required`);
  }

  return value;
}

function comparisonTimeoutMs(): number {
  const raw = process.env[
    "MEDIAPILOT_GOOGLE_TTS_LIVE_TIMEOUT_MS"
  ];

  if (raw === undefined) {
    return 30_000;
  }

  const value = Number(raw);

  if (
    !Number.isInteger(value) ||
    value < 1_000 ||
    value > 60_000
  ) {
    throw new Error(
      "MEDIAPILOT_GOOGLE_TTS_LIVE_TIMEOUT_MS must be an integer between 1000 and 60000",
    );
  }

  return value;
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

function parseCorpus(value: unknown): ComparisonCorpus {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw new Error("The comparison corpus must be an object");
  }

  const record = value as Readonly<Record<string, unknown>>;

  if (
    record["schemaVersion"] !== 1 ||
    typeof record["corpusVersion"] !== "string" ||
    record["corpusVersion"].trim() === "" ||
    record["languageCode"] !== "fr-FR" ||
    typeof record["plainText"] !== "string" ||
    record["plainText"].trim() === "" ||
    typeof record["ssml"] !== "string" ||
    record["ssml"].trim() === ""
  ) {
    throw new Error("The comparison corpus is invalid");
  }

  return Object.freeze({
    schemaVersion: 1,
    corpusVersion: record["corpusVersion"],
    languageCode: "fr-FR",
    plainText: record["plainText"],
    ssml: record["ssml"],
  });
}

function scorecardMarkdown(
  corpus: ComparisonCorpus,
): string {
  return `# S6-002 — Grille d’écoute aveugle

Corpus : \`${corpus.corpusVersion}\`

Écouter les six fichiers sans ouvrir le fichier de mapping privé. Noter chaque candidat sur la synthèse de ses deux exécutions.

| Critère | Maximum | Candidate A | Candidate B | Candidate C |
|---|---:|---:|---:|---:|
| Naturel général | 15 |  |  |  |
| Intelligibilité | 10 |  |  |  |
| Français de France | 5 |  |  |  |
| Nombres, dates, heures et montants | 10 |  |  |  |
| Acronymes et noms propres | 10 |  |  |  |
| Rythme et ponctuation | 8 |  |  |  |
| Expressivité sans surjeu | 7 |  |  |  |
| Fatigue auditive | 5 |  |  |  |
| Deux générations réussies | 5 |  |  |  |
| Audio conforme et décodable | 5 |  |  |  |
| Stabilité entre les appels | 5 |  |  |  |
| Timepoints exploitables | 5 |  |  |  |
| Compatibilité future du pipeline | 5 |  |  |  |
| Rapport qualité/coût attendu | 5 |  |  |  |
| **Total** | **100** |  |  |  |

## Commentaires

### Candidate A

- Points forts :
- Défauts :
- Prononciations problématiques :
- Fatigue perçue :

### Candidate B

- Points forts :
- Défauts :
- Prononciations problématiques :
- Fatigue perçue :

### Candidate C

- Points forts :
- Défauts :
- Prononciations problématiques :
- Fatigue perçue :

## Décision après révélation du mapping

- Voix MVP :
- Voix de secours :
- Voix rejetée :
- Justification mesurable :
`;
}

async function main(): Promise<void> {
  if (
    process.env["MEDIAPILOT_GOOGLE_TTS_LIVE_COMPARE"] !== "1"
  ) {
    throw new Error(
      "Set MEDIAPILOT_GOOGLE_TTS_LIVE_COMPARE=1 to run the live comparison",
    );
  }

  const corpusRaw = await readFile(corpusPath, "utf8");
  const corpus = parseCorpus(JSON.parse(corpusRaw));
  const inputBytes = Buffer.byteLength(corpus.ssml, "utf8");

  if (inputBytes > 5_000) {
    throw new Error(
      `The corpus exceeds the 5000-byte Google limit: ${inputBytes}`,
    );
  }

  const voiceNameByProfileKey = Object.freeze(
    Object.fromEntries(
      candidates.map((candidate) => [
        candidate.profileKey,
        candidate.voiceName,
      ]),
    ),
  );

  const provider = new GoogleVoiceProvider({
    accessToken: requiredEnvironment(
      "GOOGLE_TTS_ACCESS_TOKEN",
    ),
    quotaProjectId: requiredEnvironment(
      "GOOGLE_CLOUD_QUOTA_PROJECT",
    ),
    voiceNameByProfileKey,
  });

  await mkdir(outputDirectory, { recursive: true });

  const inputHash = sha256(corpus.ssml);
  const generatedAt = new Date().toISOString();
  const results: Array<Readonly<Record<string, unknown>>> = [];

  for (const candidate of candidates) {
    for (const runNumber of [1, 2] as const) {
      const request = createVoiceSynthesisRequest({
        input: {
          kind: "SSML",
          content: corpus.ssml,
        },
        config: {
          version: "s6-002-comparison-v2",
          profileKey: candidate.profileKey,
          languageCode: "fr-FR",
          speakingRate: 1,
          pitchSemitones: 0,
          volumeGainDb: 0,
          audioEncoding: "WAV_PCM_S16LE",
          sampleRateHertz: 24_000,
        },
        limits: {
          maxInputCharacters: 5_000,
          maxAudioBytes: 16 * 1024 * 1024,
          timeoutMs: comparisonTimeoutMs(),
          attemptNumber: 1,
          maxAttempts: 1,
        },
        trace: {
          operationName: "CompareFrenchGoogleVoices",
          correlationId:
            `s6-002-${candidate.blindId}-run-${runNumber}`,
          inputHash,
          scriptVersionId: corpus.corpusVersion,
          voiceConfigVersion: "s6-002-comparison-v2",
        },
      });

      const result = await provider.synthesize(request);
      const fileName =
        `${candidate.blindId}-run-${runNumber}.wav`;

      await writeFile(
        join(outputDirectory, fileName),
        result.audio.bytes,
      );

      results.push(Object.freeze({
        blindId: candidate.blindId,
        runNumber,
        fileName,
        profileKey: candidate.profileKey,
        corpusVersion: corpus.corpusVersion,
        inputHash,
        inputCharacters: result.usage.inputCharacters,
        billableCharacters:
          result.usage.billableCharacters,
        inputBytes,
        encoding: result.audio.encoding,
        sampleRateHertz:
          result.audio.sampleRateHertz,
        audioBytes: result.audio.bytes.byteLength,
        durationMs: result.audio.durationMs,
        audioSha256: sha256(result.audio.bytes),
        timepoints: result.timepoints,
        provider: result.metadata.provider,
      }));
    }
  }

  const candidateByAudioHash = new Map<string, string>();

  for (const result of results) {
    const blindId = result["blindId"];
    const audioHash = result["audioSha256"];

    if (
      typeof blindId !== "string" ||
      typeof audioHash !== "string"
    ) {
      throw new Error(
        "The comparison result is invalid",
      );
    }

    const existingCandidate =
      candidateByAudioHash.get(audioHash);

    if (
      existingCandidate !== undefined &&
      existingCandidate !== blindId
    ) {
      throw new Error(
        "Google TTS returned identical audio for different candidates",
      );
    }

    candidateByAudioHash.set(audioHash, blindId);
  }
  const technicalManifest = Object.freeze({
    schemaVersion: 1,
    status: "GENERATED_PENDING_OPERATOR_REVIEW",
    generatedAt,
    corpusVersion: corpus.corpusVersion,
    inputHash,
    comparisonProtocol: Object.freeze({
      languageCode: "fr-FR",
      speakingRate: 1,
      pitchSemitones: 0,
      volumeGainDb: 0,
      audioEncoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
      runsPerCandidate: 2,
    }),
    results: Object.freeze(results),
  });

  const privateMapping = Object.freeze({
    schemaVersion: 1,
    warning:
      "Do not open before the blind listening scores are complete.",
    mappings: Object.freeze(
      candidates.map((candidate) => Object.freeze({
        blindId: candidate.blindId,
        profileKey: candidate.profileKey,
        voiceName: candidate.voiceName,
      })),
    ),
  });

  await Promise.all([
    writeFile(
      join(outputDirectory, "comparison-manifest.v1.json"),
      `${JSON.stringify(technicalManifest, null, 2)}\n`,
      "utf8",
    ),
    writeFile(
      join(outputDirectory, "candidate-mapping.private.v1.json"),
      `${JSON.stringify(privateMapping, null, 2)}\n`,
      "utf8",
    ),
    writeFile(
      join(outputDirectory, "operator-scorecard.md"),
      scorecardMarkdown(corpus),
      "utf8",
    ),
  ]);

  console.log(
    JSON.stringify({
      status: "generated",
      outputDirectory,
      files: results.length,
      corpusVersion: corpus.corpusVersion,
      inputBytes,
    }),
  );
}

await main();
