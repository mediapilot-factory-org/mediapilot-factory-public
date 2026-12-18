import assert from "node:assert/strict";
import test from "node:test";

import {
  canReuseProvenPrCi,
  extractPullRequestNumber,
} from "./ci-post-merge-reuse.mjs";

const repository = "mediapilot-factory-org/mediapilot-factory-public";
const pushSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const prHeadSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const treeSha = "cccccccccccccccccccccccccccccccccccccccc";

function fixture() {
  return {
    repository,
    pushSha,
    pr: {
      merged: true,
      merge_commit_sha: pushSha,
      head: {
        sha: prHeadSha,
        repo: { full_name: repository },
      },
    },
    pushCommit: { tree: { sha: treeSha } },
    prHeadCommit: { tree: { sha: treeSha } },
    workflowRuns: [{
      name: "CI",
      path: ".github/workflows/ci.yml",
      event: "pull_request",
      head_sha: prHeadSha,
      status: "completed",
      conclusion: "success",
    }],
  };
}

test("extracts only a terminal PR number from a squash merge title", () => {
  assert.equal(extractPullRequestNumber("Feature title (#217)\n\nBody"), 217);
  assert.equal(extractPullRequestNumber("Feature title #217"), null);
  assert.equal(extractPullRequestNumber("Feature (#0)"), null);
  assert.equal(extractPullRequestNumber(undefined), null);
});

test("reuses CI only for an exact merged PR, identical tree, and successful exact-head CI", () => {
  assert.equal(canReuseProvenPrCi(fixture()), true);
});

test("fails closed when merge identity, tree, repository, or CI proof differs", () => {
  const cases = [
    { mutate: (value) => { value.pr.merged = false; } },
    { mutate: (value) => { value.pr.merge_commit_sha = "dddddddddddddddddddddddddddddddddddddddd"; } },
    { mutate: (value) => { value.pr.head.repo.full_name = "other/repo"; } },
    { mutate: (value) => { value.prHeadCommit.tree.sha = "dddddddddddddddddddddddddddddddddddddddd"; } },
    { mutate: (value) => { value.workflowRuns[0].head_sha = "dddddddddddddddddddddddddddddddddddddddd"; } },
    { mutate: (value) => { value.workflowRuns[0].conclusion = "failure"; } },
    { mutate: (value) => { value.workflowRuns[0].path = ".github/workflows/other.yml"; } },
  ];

  for (const { mutate } of cases) {
    const value = fixture();
    mutate(value);
    assert.equal(canReuseProvenPrCi(value), false);
  }
});
