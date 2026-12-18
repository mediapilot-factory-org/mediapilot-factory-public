import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SHA = /^[0-9a-f]{40}$/iu;
const CI_ROUTING_FILES = new Set([
  ".github/workflows/ci.yml",
  "scripts/ci-quality-scope.mjs",
  "scripts/ci-quality-scope.test.mjs",
]);

const G03_VPS_FILES = new Set([
  "ops/g03/vps/backup.sh", "ops/g03/vps/README.md",
  "ops/g03/README.md", "docs/operations/S11-G03-simplification-2026-10-27.md",
  "scripts/g03-vps-backup.test.mjs", "scripts/g03-vps-restore-qualification.mjs",
  "scripts/ci-self-hosted-runner.test.mjs", ...CI_ROUTING_FILES,
]);

const FULL_QUALITY = Object.freeze({ ciRoutingOnly: false, g03VpsOnly: false });
const CI_ROUTING_ONLY = Object.freeze({ ciRoutingOnly: true, g03VpsOnly: false });

function isSha(value) {
  return typeof value === "string" && SHA.test(value);
}

function isRepositoryPath(value) {
  return typeof value === "string"
    && value.length > 0
    && !value.startsWith("/")
    && !value.includes("\\")
    && !value.split("/").some((part) => part === "" || part === "." || part === "..");
}

function commandGit() {
  return {
    isCommit(sha) {
      execFileSync("git", ["rev-parse", "--verify", `${sha}^{commit}`], {
        encoding: "utf8",
        stdio: ["ignore", "ignore", "ignore"],
      });
      return true;
    },
    changedPaths(baseSha, headSha) {
      const output = execFileSync(
        "git",
        ["diff", "--no-renames", "--name-only", "-z", "--diff-filter=ACDMRTUXB", baseSha, headSha],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
      if (output === "") return [];
      if (!output.endsWith("\0")) throw new Error("git diff returned an invalid NUL-delimited path list");
      return output.slice(0, -1).split("\0");
    },
  };
}

/**
 * Selects a reduced quality route only when every changed path is proven to
 * belong to one exact allowlisted surface. Every ambiguity runs full quality.
 */
export function evaluateQualityScope({ baseSha, headSha, git = commandGit() }) {
  try {
    if (!isSha(baseSha) || !isSha(headSha)) return FULL_QUALITY;
    if (!git.isCommit(baseSha) || !git.isCommit(headSha)) return FULL_QUALITY;
    const paths = git.changedPaths(baseSha, headSha);
    if (!Array.isArray(paths) || paths.length === 0 || paths.some((path) => !isRepositoryPath(path))) {
      return FULL_QUALITY;
    }
    if (paths.every((path) => CI_ROUTING_FILES.has(path))) return CI_ROUTING_ONLY;
    if (paths.every((path) => G03_VPS_FILES.has(path))
      && paths.some((path) => path.startsWith("ops/g03/vps/") || path.startsWith("scripts/g03-vps-"))) {
      return { ciRoutingOnly: false, g03VpsOnly: true };
    }
    return FULL_QUALITY;
  } catch {
    return FULL_QUALITY;
  }
}

function cliArguments(argv) {
  if (argv.length !== 4 || argv[0] !== "--base" || argv[2] !== "--head") return null;
  return { baseSha: argv[1], headSha: argv[3] };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argumentsValue = cliArguments(process.argv.slice(2));
  const verdict = argumentsValue === null
    ? FULL_QUALITY
    : evaluateQualityScope(argumentsValue);
  process.stdout.write(`CI_ROUTING_ONLY=${verdict.ciRoutingOnly ? "true" : "false"}\n`);
  process.stdout.write(`G03_VPS_ONLY=${verdict.g03VpsOnly ? "true" : "false"}\n`);
}
