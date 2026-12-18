import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  assertWorkflowDefinitionIsValid,
  youtubeLongformPreS11WorkflowV2,
  youtubeLongformWorkflowV1,
  type WorkflowDefinition,
  type WorkflowStepDefinition,
} from "../src/index.js";

function createWorkflowWithModifiedStep(
  index: number,
  modify: (
    step: WorkflowStepDefinition,
  ) => WorkflowStepDefinition,
): WorkflowDefinition {
  return {
    ...youtubeLongformWorkflowV1,
    graph: {
      steps: youtubeLongformWorkflowV1.graph.steps.map(
        (step, currentIndex) => {
          const clonedStep: WorkflowStepDefinition = {
            ...step,
            dependencies: [...step.dependencies],
          };

          return currentIndex === index
            ? modify(clonedStep)
            : clonedStep;
        },
      ),
    },
  };
}

test("youtube-longform v1 contains the twelve official steps", () => {
  assert.equal(
    youtubeLongformWorkflowV1.key,
    "youtube-longform",
  );
  assert.equal(youtubeLongformWorkflowV1.versionNumber, 1);
  assert.equal(youtubeLongformWorkflowV1.status, "PUBLISHED");
  assert.equal(
    youtubeLongformWorkflowV1.graph.steps.length,
    12,
  );

  assert.deepEqual(
    youtubeLongformWorkflowV1.graph.steps.map(
      (step) => step.key,
    ),
    [
      "editorial.ensure_story",
      "editorial.generate_script",
      "review.script",
      "media.generate_voice",
      "media.resolve_assets",
      "render.build_plan",
      "render.video",
      "quality.run",
      "media.thumbnail",
      "review.production",
      "platform.publish",
      "analytics.bootstrap",
    ],
  );
});

test("youtube-longform v1 has the official dependencies", () => {
  const dependencies = Object.fromEntries(
    youtubeLongformWorkflowV1.graph.steps.map(
      (step) => [step.key, step.dependencies],
    ),
  );

  assert.deepEqual(dependencies, {
    "editorial.ensure_story": [],
    "editorial.generate_script": [
      "editorial.ensure_story",
    ],
    "review.script": [
      "editorial.generate_script",
    ],
    "media.generate_voice": [
      "review.script",
    ],
    "media.resolve_assets": [
      "review.script",
    ],
    "render.build_plan": [
      "media.generate_voice",
      "media.resolve_assets",
    ],
    "render.video": [
      "render.build_plan",
    ],
    "quality.run": [
      "render.video",
    ],
    "media.thumbnail": [
      "review.script",
      "media.resolve_assets",
    ],
    "review.production": [
      "quality.run",
      "media.thumbnail",
    ],
    "platform.publish": [
      "review.production",
    ],
    "analytics.bootstrap": [
      "platform.publish",
    ],
  });
});

test("youtube-longform v1 is a valid workflow definition", () => {
  assert.doesNotThrow(() => {
    assertWorkflowDefinitionIsValid(
      youtubeLongformWorkflowV1,
    );
  });
});

test("the published workflow constant is deeply immutable", () => {
  assert.equal(
    Object.isFrozen(youtubeLongformWorkflowV1),
    true,
  );
  assert.equal(
    Object.isFrozen(youtubeLongformWorkflowV1.graph),
    true,
  );
  assert.equal(
    Object.isFrozen(
      youtubeLongformWorkflowV1.graph.steps,
    ),
    true,
  );

  for (const step of youtubeLongformWorkflowV1.graph.steps) {
    assert.equal(Object.isFrozen(step), true);
    assert.equal(Object.isFrozen(step.dependencies), true);
  }
});

test("PRE-S11 v2 contains exactly the ten authorized steps", () => {
  assert.equal(
    youtubeLongformPreS11WorkflowV2.key,
    "youtube-longform",
  );
  assert.equal(
    youtubeLongformPreS11WorkflowV2.versionNumber,
    2,
  );
  assert.equal(
    youtubeLongformPreS11WorkflowV2.status,
    "PUBLISHED",
  );
  assert.deepEqual(
    youtubeLongformPreS11WorkflowV2.graph.steps.map(
      (step) => step.key,
    ),
    [
      "editorial.ensure_story",
      "editorial.generate_script",
      "review.script",
      "media.generate_voice",
      "media.resolve_assets",
      "render.build_plan",
      "render.video",
      "quality.run",
      "media.thumbnail",
      "review.production",
    ],
  );
  assert.equal(
    youtubeLongformPreS11WorkflowV2.graph.steps.some(
      (step) =>
        [
          "platform.publish",
          "analytics.bootstrap",
        ].includes(step.key),
    ),
    false,
  );
});

test("PRE-S11 v2 preserves fan-out, joins, reviews, and bounded retries", () => {
  const steps = Object.fromEntries(
    youtubeLongformPreS11WorkflowV2.graph.steps.map(
      (step) => [step.key, step],
    ),
  );

  assert.deepEqual(
    steps["media.generate_voice"]?.dependencies,
    ["review.script"],
  );
  assert.deepEqual(
    steps["media.resolve_assets"]?.dependencies,
    ["review.script"],
  );
  assert.deepEqual(
    steps["render.build_plan"]?.dependencies,
    ["media.generate_voice", "media.resolve_assets"],
  );
  assert.deepEqual(
    steps["review.production"]?.dependencies,
    ["quality.run", "media.thumbnail"],
  );
  assert.equal(steps["review.script"]?.kind, "HUMAN");
  assert.equal(steps["review.production"]?.kind, "HUMAN");

  for (
    const step of
      youtubeLongformPreS11WorkflowV2.graph.steps
  ) {
    assert.equal(step.maxAttempts, 1);
  }

  assert.doesNotThrow(() => {
    assertWorkflowDefinitionIsValid(
      youtubeLongformPreS11WorkflowV2,
    );
  });
});

test("PRE-S11 v2 is deeply immutable while historical v1 stays unchanged", () => {
  assert.equal(
    Object.isFrozen(youtubeLongformPreS11WorkflowV2),
    true,
  );
  assert.equal(
    Object.isFrozen(
      youtubeLongformPreS11WorkflowV2.graph,
    ),
    true,
  );
  assert.equal(
    Object.isFrozen(
      youtubeLongformPreS11WorkflowV2.graph.steps,
    ),
    true,
  );

  for (
    const step of
      youtubeLongformPreS11WorkflowV2.graph.steps
  ) {
    assert.equal(Object.isFrozen(step), true);
    assert.equal(Object.isFrozen(step.dependencies), true);
  }

  assert.equal(youtubeLongformWorkflowV1.versionNumber, 1);
  assert.equal(youtubeLongformWorkflowV1.graph.steps.length, 12);
  assert.equal(
    youtubeLongformWorkflowV1.graph.steps[10]?.key,
    "platform.publish",
  );
  assert.equal(
    youtubeLongformWorkflowV1.graph.steps[11]?.key,
    "analytics.bootstrap",
  );
});

test("an invalid workflow retry budget is rejected", () => {
  const invalid: WorkflowDefinition = {
    ...youtubeLongformPreS11WorkflowV2,
    graph: {
      steps:
        youtubeLongformPreS11WorkflowV2.graph.steps.map(
          (step) =>
            step.key === "media.generate_voice"
              ? { ...step, maxAttempts: 0 }
              : step,
        ),
    },
  };

  assert.throws(
    () => assertWorkflowDefinitionIsValid(invalid),
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "WORKFLOW_INVALID_DEFINITION");
      return true;
    },
  );
});

test("a duplicated workflow step is rejected", () => {
  const workflow = createWorkflowWithModifiedStep(
    1,
    (step) => ({
      ...step,
      key: "editorial.ensure_story",
    }),
  );

  assert.throws(
    () => {
      assertWorkflowDefinitionIsValid(workflow);
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "WORKFLOW_DUPLICATE_STEP");
      return true;
    },
  );
});

test("an unknown workflow dependency is rejected", () => {
  const workflow = createWorkflowWithModifiedStep(
    1,
    (step) => ({
      ...step,
      dependencies: ["missing.step"],
    }),
  );

  assert.throws(
    () => {
      assertWorkflowDefinitionIsValid(workflow);
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "WORKFLOW_UNKNOWN_DEPENDENCY",
      );
      return true;
    },
  );
});

test("a dependency on a later step is rejected", () => {
  const workflow = createWorkflowWithModifiedStep(
    1,
    (step) => ({
      ...step,
      dependencies: ["analytics.bootstrap"],
    }),
  );

  assert.throws(
    () => {
      assertWorkflowDefinitionIsValid(workflow);
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "WORKFLOW_INVALID_DEPENDENCY_ORDER",
      );
      return true;
    },
  );
});

test("non-sequential step orders are rejected", () => {
  const workflow = createWorkflowWithModifiedStep(
    1,
    (step) => ({
      ...step,
      order: 8,
    }),
  );

  assert.throws(
    () => {
      assertWorkflowDefinitionIsValid(workflow);
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "WORKFLOW_INVALID_STEP_ORDER",
      );
      return true;
    },
  );
});
