import { appendFileSync, readFileSync } from "node:fs";

const exactSha = /^[0-9a-f]{40}$/u;

export function extractPullRequestNumber(message) {
  if (typeof message !== "string") return null;
  const firstLine = message.split("\n", 1)[0] ?? "";
  const match = /\(#([1-9][0-9]*)\)\s*$/u.exec(firstLine);
  return match === null ? null : Number.parseInt(match[1], 10);
}

export function canReuseProvenPrCi({
  repository,
  pushSha,
  pr,
  pushCommit,
  prHeadCommit,
  workflowRuns,
}) {
  if (typeof repository !== "string" || repository.length === 0) return false;
  if (!exactSha.test(pushSha)) return false;
  if (pr?.merged !== true) return false;
  if (pr?.merge_commit_sha !== pushSha) return false;
  if (pr?.head?.repo?.full_name !== repository) return false;
  if (!exactSha.test(pr?.head?.sha ?? "")) return false;
  if (pushCommit?.tree?.sha !== prHeadCommit?.tree?.sha) return false;

  return Array.isArray(workflowRuns) && workflowRuns.some((run) =>
    run?.name === "CI"
    && run?.path === ".github/workflows/ci.yml"
    && run?.event === "pull_request"
    && run?.head_sha === pr.head.sha
    && run?.status === "completed"
    && run?.conclusion === "success"
  );
}

async function fetchJson(url, token) {
  const response = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url}`);
  }
  return response.json();
}

function writeOutput(value, reason) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (typeof outputPath === "string" && outputPath.length > 0) {
    appendFileSync(outputPath, `reuse_pr_ci=${value}\n`, "utf8");
  }
  console.log(`REUSE_PR_CI=${value} (${reason})`);
}

async function main() {
  if (process.env.GITHUB_EVENT_NAME !== "push") {
    writeOutput("false", "not a push event");
    return;
  }

  const eventPath = process.env.GITHUB_EVENT_PATH;
  const repository = process.env.GITHUB_REPOSITORY;
  const pushSha = process.env.GITHUB_SHA;
  const apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const token = process.env.GITHUB_TOKEN;
  if (!eventPath || !repository || !pushSha || !token) {
    writeOutput("false", "required GitHub runtime context is absent");
    return;
  }

  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  const prNumber = extractPullRequestNumber(event?.head_commit?.message);
  if (prNumber === null) {
    writeOutput("false", "push commit does not name one merged PR");
    return;
  }

  try {
    const encodedRepo = repository.split("/").map(encodeURIComponent).join("/");
    const pr = await fetchJson(`${apiUrl}/repos/${encodedRepo}/pulls/${prNumber}`, token);
    if (pr?.merged !== true || pr?.merge_commit_sha !== pushSha || pr?.head?.repo?.full_name !== repository) {
      writeOutput("false", "PR merge identity does not match the push");
      return;
    }

    const prHeadSha = pr?.head?.sha;
    if (!exactSha.test(prHeadSha ?? "")) {
      writeOutput("false", "PR head SHA is invalid");
      return;
    }

    const [pushCommit, prHeadCommit, runs] = await Promise.all([
      fetchJson(`${apiUrl}/repos/${encodedRepo}/git/commits/${pushSha}`, token),
      fetchJson(`${apiUrl}/repos/${encodedRepo}/git/commits/${prHeadSha}`, token),
      fetchJson(`${apiUrl}/repos/${encodedRepo}/actions/runs?head_sha=${prHeadSha}&event=pull_request&status=completed&per_page=100`, token),
    ]);

    const reusable = canReuseProvenPrCi({
      repository,
      pushSha,
      pr,
      pushCommit,
      prHeadCommit,
      workflowRuns: runs?.workflow_runs,
    });
    writeOutput(reusable ? "true" : "false", reusable
      ? "merged PR has an identical tree and a successful exact-head PR CI"
      : "tree or PR CI proof is not sufficient");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    writeOutput("false", "proof lookup failed closed");
  }
}

if (process.argv[1]?.endsWith("ci-post-merge-reuse.mjs")) {
  await main();
}
