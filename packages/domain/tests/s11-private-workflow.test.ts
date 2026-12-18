import assert from "node:assert/strict";
import test from "node:test";
import * as domain from "../src/index.js";
import type { WorkflowDefinition } from "../src/index.js";

test("S11 creates a distinct immutable private-only graph while retaining both human barriers and PRE-S11", () => {
  const definition = (domain as unknown as Record<string, unknown>).youtubeLongformS11PrivateWorkflowV1 as WorkflowDefinition | undefined;
  assert.ok(definition, "The separately governed S11 private workflow must exist.");
  domain.assertWorkflowDefinitionIsValid(definition);
  assert.equal(definition.key, "youtube-longform-private");
  assert.equal(definition.versionNumber, 1);
  assert.equal(definition.graph.steps.length, 11);
  assert.deepEqual(definition.graph.steps.slice(0, 10), domain.youtubeLongformPreS11WorkflowV2.graph.steps);
  assert.deepEqual(definition.graph.steps[10], {
    order: 11, key: "platform.upload", kind: "ASYNC",
    dependencies: ["review.production"], expectedOutput: "Confirmed private YouTube video.", maxAttempts: 1,
  });
  assert.equal(definition.graph.steps[2]?.kind, "HUMAN");
  assert.equal(definition.graph.steps[9]?.kind, "HUMAN");
  assert.equal(Object.isFrozen(definition.graph.steps), true);
  assert.equal(domain.youtubeLongformPreS11WorkflowV2.graph.steps.length, 10);
  assert.equal(domain.youtubeLongformPreS11WorkflowV2.graph.steps.at(-1)?.key, "review.production");
  assert.equal(definition.graph.steps.some(step => /publish|analytics|metadata/.test(step.key)), false);
});

test("G05 versioned authorized workflow keeps the exact PRE-S11 steps and private v1 immutable", () => {
  const definition = domain.youtubeLongformS11UploadWorkflowV2;
  domain.assertWorkflowDefinitionIsValid(definition);
  assert.equal(definition.key, "youtube-longform-authorized");
  assert.equal(definition.versionNumber, 2);
  assert.deepEqual(definition.graph.steps.slice(0, 10), domain.youtubeLongformPreS11WorkflowV2.graph.steps);
  assert.deepEqual(definition.graph.steps[10], {
    order: 11, key: "platform.upload", kind: "ASYNC", dependencies: ["review.production"],
    expectedOutput: "Confirmed explicitly authorized YouTube upload.", maxAttempts: 1,
  });
  assert.equal(Object.isFrozen(definition.graph.steps[10].dependencies), true);
  assert.equal(domain.youtubeLongformS11PrivateWorkflowV1.graph.steps[10].expectedOutput, "Confirmed private YouTube video.");
  assert.equal(definition.graph.steps.some(step => /publish|analytics|metadata/.test(step.key)), false);
});
