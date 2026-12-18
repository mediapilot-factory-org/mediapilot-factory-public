import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SHA = /^[0-9a-f]{40}$/iu;

const MEDIA_PREFIXES = Object.freeze([
  "packages/video-ffmpeg/",
  "packages/audio-ffmpeg/",
  "packages/application/src/audio-master/",
  "packages/application/src/object-storage/",
  "packages/application/src/render-plan/",
  "packages/application/src/video-rendering/",
  "packages/domain/src/asset/",
  "packages/domain/src/asset-ingestion/",
  "packages/domain/src/asset-usage/",
  "packages/domain/src/audio-master/",
  "packages/domain/src/audio-quality/",
  "packages/domain/src/narrative-timing/",
  "packages/domain/src/render-plan/",
  "packages/domain/src/rights/",
  "packages/domain/src/scene-plan/",
  "packages/domain/src/template/",
  "packages/domain/src/variety/",
  "packages/domain/src/video-rendering/",
  "scripts/video-",
  "docs/evidence/s8-007/",
  "docs/evidence/s9-",
]);

const MEDIA_FILES = new Set([
  ".github/workflows/ci.yml",
  "package.json",
  "pnpm-lock.yaml",
  "packages/application/src/index.ts",
  "packages/application/tests/audio-mixing-test-fixtures.ts",
  "packages/application/tests/s9-009-result-recorder.ts",
  "packages/domain/src/index.ts",
  "scripts/ci-media-scope.mjs",
  "scripts/ci-media-scope.test.mjs",
  "scripts/generate-s9-exit-evidence.mts",
  "scripts/run-s9-exit-evidence.mts",
  "scripts/s9-exit-runtime-selection.ts",
]);

const NON_MEDIA_PREFIXES = Object.freeze([
  "apps/golden-evaluator/",
  "packages/application/src/quality-control/",
  "packages/application/tests/",
  "packages/domain/src/editorial-quality/",
  "packages/domain/src/policy-engine/",
  "packages/domain/src/quality-control/",
  "packages/domain/tests/",
  "docs/",
]);

const NON_MEDIA_FILES = new Set(["README.md"]);

/**
 * These files are shared Domain API bridges. They are only non-media when a
 * diff also proves it is carrying an explicitly non-media change; alone, each
 * remains ambiguous and therefore runs the physical qualification.
 */
const CONTEXTUAL_NON_MEDIA_FILES = new Set([
  "packages/domain/src/errors.ts",
  "packages/domain/src/index.ts",
]);

function isSha(value) {
  return typeof value === "string" && SHA.test(value);
}

function isRepositoryPath(value) {
  return typeof value === "string" && value.length > 0 && !value.startsWith("/") && !value.includes("\\") && !value.split("/").some((part) => part === "" || part === "." || part === "..");
}

/**
 * Returns true for media and for every path whose non-media status is not
 * explicitly established. This is intentionally an allowlist of non-media
 * paths, not a broad media-name glob.
 */
export function isMediaPath(path) {
  if (!isRepositoryPath(path)) return true;
  if (MEDIA_FILES.has(path) || MEDIA_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if (isExplicitNonMediaPath(path)) return false;
  return true;
}

function isExplicitNonMediaPath(path) {
  return NON_MEDIA_FILES.has(path) || NON_MEDIA_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isContextualNonMediaPath(path) {
  return CONTEXTUAL_NON_MEDIA_FILES.has(path);
}

function commandGit() {
  return {
    isCommit(sha) {
      execFileSync("git", ["rev-parse", "--verify", `${sha}^{commit}`], { encoding: "utf8", stdio: ["ignore", "ignore", "ignore"] });
      return true;
    },
    changedPaths(baseSha, headSha) {
      const output = execFileSync("git", ["diff", "--name-only", "-z", "--diff-filter=ACDMRTUXB", baseSha, headSha], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      if (output === "") return [];
      if (!output.endsWith("\0")) throw new Error("git diff returned an invalid NUL-delimited path list");
      return output.slice(0, -1).split("\0");
    },
  };
}

/** Returns true unless the supplied range is proven to be exclusively non-media. */
export function evaluateMediaScope({ baseSha, headSha, git = commandGit() }) {
  try {
    if (!isSha(baseSha) || !isSha(headSha)) return true;
    if (!git.isCommit(baseSha) || !git.isCommit(headSha)) return true;
    const paths = git.changedPaths(baseSha, headSha);
    if (!Array.isArray(paths) || paths.some((path) => !isRepositoryPath(path))) return true;
    if (paths.some((path) => isMediaPath(path) && !isContextualNonMediaPath(path))) return true;
    return !paths.some(isExplicitNonMediaPath);
  } catch {
    return true;
  }
}

function cliArguments(argv) {
  if (argv.length !== 4 || argv[0] !== "--base" || argv[2] !== "--head") return null;
  return { baseSha: argv[1], headSha: argv[3] };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argumentsValue = cliArguments(process.argv.slice(2));
  const runMedia = argumentsValue === null ? true : evaluateMediaScope(argumentsValue);
  process.stdout.write(`RUN_MEDIA=${runMedia ? "true" : "false"}\n`);
}
