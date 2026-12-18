import assert from "node:assert/strict";
import test from "node:test";

import { evaluateMediaScope, isMediaPath } from "./ci-media-scope.mjs";

const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);

function gitFor(paths, { baseExists = true, headExists = true, error = null, result = paths } = {}) {
  return {
    isCommit(sha) {
      if (error === "verify") throw new Error("git rev-parse failed");
      return sha === baseSha ? baseExists : sha === headSha ? headExists : false;
    },
    changedPaths() {
      if (error === "diff") throw new Error("git diff failed");
      if (error === "internal") throw new Error("unexpected internal error");
      return result;
    },
  };
}

function verdict(paths, options) {
  return evaluateMediaScope({ baseSha, headSha, git: gitFor(paths, options) });
}

test("editorial-quality change is non-media", () => assert.equal(verdict(["packages/domain/src/editorial-quality/editorial-quality-policy.ts"]), false));
test("Golden evaluator change is non-media", () => assert.equal(verdict(["apps/golden-evaluator/src/evaluate-golden.ts"]), false));
test("generic policy-engine change is non-media", () => assert.equal(verdict(["packages/domain/src/policy-engine/policy-engine.ts"]), false));
test("non-runtime documentation is non-media", () => assert.equal(verdict(["docs/reports/editorial-validation.md"]), false));
test("Application and Domain tests outside physical qualification are non-media", () => assert.equal(verdict([
  "packages/application/tests/story/build-story-prompt-context.test.ts",
  "packages/domain/tests/editorial-gates.test.ts",
]), false));
test("S9-009 result recorder used by physical smokes runs media qualification", () => assert.equal(verdict(["packages/application/tests/s9-009-result-recorder.ts"]), true));
test("audio mixing fixture used by physical smoke runs media qualification", () => assert.equal(verdict(["packages/application/tests/audio-mixing-test-fixtures.ts"]), true));
test("ordinary Application test remains non-media", () => assert.equal(verdict(["packages/application/tests/story/build-story-prompt-context.test.ts"]), false));
test("PR #129's exact historical diff is non-media", () => assert.equal(verdict([
  "apps/golden-evaluator/src/build-editorial-quality-measurement.ts",
  "apps/golden-evaluator/src/build-editorial-source-readiness.ts",
  "apps/golden-evaluator/src/index.ts",
  "apps/golden-evaluator/tests/build-editorial-quality-measurement.test.ts",
  "packages/domain/src/editorial-quality/editorial-gates.ts",
  "packages/domain/src/editorial-quality/editorial-quality-measurement.ts",
  "packages/domain/src/editorial-quality/editorial-source-readiness.ts",
  "packages/domain/src/errors.ts",
  "packages/domain/src/index.ts",
  "packages/domain/tests/editorial-gates.test.ts",
]), false));
test("Domain index alone fails closed", () => assert.equal(verdict(["packages/domain/src/index.ts"]), true));
test("Domain index plus media input runs media qualification", () => assert.equal(verdict(["packages/domain/src/index.ts", "packages/domain/src/video-rendering/video-concat-policy.ts"]), true));
test("Quality Control change plus Domain index is non-media", () => assert.equal(verdict([
  "packages/domain/src/index.ts",
  "packages/domain/src/quality-control/quality-control-override.ts",
]), false));

test("Quality Control change plus media input still runs media qualification", () => assert.equal(verdict([
  "packages/domain/src/quality-control/quality-control-override.ts",
  "packages/domain/src/video-rendering/video-concat-policy.ts",
]), true));


test("video-ffmpeg change runs media qualification", () => assert.equal(verdict(["packages/video-ffmpeg/src/ffmpeg-segment-renderer.ts"]), true));
test("audio-ffmpeg change runs media qualification", () => assert.equal(verdict(["packages/audio-ffmpeg/src/ffmpeg-audio-quality.ts"]), true));
test("video runtime shell change runs media qualification", () => assert.equal(verdict(["scripts/video-runtime-docker.sh"]), true));
test("Application media runtime change runs media qualification", () => assert.equal(verdict(["packages/application/src/video-rendering/concatenate-video-master.ts"]), true));
test("Domain media dependency change runs media qualification", () => assert.equal(verdict(["packages/domain/src/video-rendering/video-concat-policy.ts"]), true));
test("authoritative S9 evidence change runs media qualification", () => assert.equal(verdict(["docs/evidence/s9-007/video-master.mp4"]), true));
test("package manifest change runs media qualification", () => assert.equal(verdict(["package.json"]), true));
test("lockfile change runs media qualification", () => assert.equal(verdict(["pnpm-lock.yaml"]), true));
test("workflow change runs media qualification", () => assert.equal(verdict([".github/workflows/ci.yml"]), true));
test("router change runs media qualification", () => assert.equal(verdict(["scripts/ci-media-scope.mjs"]), true));

test("invalid base SHA fails closed", () => assert.equal(evaluateMediaScope({ baseSha: "invalid", headSha, git: gitFor([]) }), true));
test("invalid head SHA fails closed", () => assert.equal(evaluateMediaScope({ baseSha, headSha: "invalid", git: gitFor([]) }), true));
test("unresolvable range fails closed", () => assert.equal(verdict([], { baseExists: false }), true));
test("git diff error fails closed", () => assert.equal(verdict([], { error: "diff" }), true));
test("internal exception fails closed", () => assert.equal(verdict([], { error: "internal" }), true));
test("ambiguous path fails closed", () => assert.equal(verdict(["packages/domain/src/story/story.ts"]), true));
test("malformed diff path fails closed", () => assert.equal(verdict([], { result: ["../outside"] }), true));
test("documented non-media path stays explicit", () => assert.equal(isMediaPath("docs/adr/ADR-026.md"), false));
