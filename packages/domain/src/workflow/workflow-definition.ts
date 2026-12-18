export const workflowDefinitionStatuses = [
  "DRAFT",
  "PUBLISHED",
  "RETIRED",
] as const;

export type WorkflowDefinitionStatus =
  (typeof workflowDefinitionStatuses)[number];

export const workflowStepKinds = [
  "SYNC",
  "ASYNC",
  "HUMAN",
  "TIMER",
  "GATE",
] as const;

export type WorkflowStepKind =
  (typeof workflowStepKinds)[number];

export interface WorkflowStepDefinition {
  readonly order: number;
  readonly key: string;
  readonly kind: WorkflowStepKind;
  readonly dependencies: readonly string[];
  readonly expectedOutput: string;
  readonly maxAttempts?: number;
}

export interface WorkflowDefinitionGraph {
  readonly steps: readonly WorkflowStepDefinition[];
}

export interface WorkflowDefinition {
  readonly key: string;
  readonly versionNumber: number;
  readonly status: WorkflowDefinitionStatus;
  readonly graph: WorkflowDefinitionGraph;
}

function deepFreeze<T extends object>(value: T): T {
  Object.freeze(value);

  for (const child of Object.values(value)) {
    if (
      child !== null &&
      typeof child === "object" &&
      !Object.isFrozen(child)
    ) {
      deepFreeze(child);
    }
  }

  return value;
}

export const youtubeLongformWorkflowV1 = deepFreeze({
  key: "youtube-longform",
  versionNumber: 1,
  status: "PUBLISHED",
  graph: {
    steps: [
      {
        order: 1,
        key: "editorial.ensure_story",
        kind: "SYNC",
        dependencies: [],
        expectedOutput: "Story APPROVED.",
      },
      {
        order: 2,
        key: "editorial.generate_script",
        kind: "ASYNC",
        dependencies: ["editorial.ensure_story"],
        expectedOutput: "ScriptVersion REVIEW/APPROVED.",
      },
      {
        order: 3,
        key: "review.script",
        kind: "HUMAN",
        dependencies: ["editorial.generate_script"],
        expectedOutput: "Script APPROVED.",
      },
      {
        order: 4,
        key: "media.generate_voice",
        kind: "ASYNC",
        dependencies: ["review.script"],
        expectedOutput: "Audio + timing.",
      },
      {
        order: 5,
        key: "media.resolve_assets",
        kind: "ASYNC",
        dependencies: ["review.script"],
        expectedOutput: "Asset selections autorisées.",
      },
      {
        order: 6,
        key: "render.build_plan",
        kind: "ASYNC",
        dependencies: [
          "media.generate_voice",
          "media.resolve_assets",
        ],
        expectedOutput: "RenderPlan VALIDATED/FROZEN.",
      },
      {
        order: 7,
        key: "render.video",
        kind: "ASYNC",
        dependencies: ["render.build_plan"],
        expectedOutput: "Video master + manifest.",
      },
      {
        order: 8,
        key: "quality.run",
        kind: "ASYNC",
        dependencies: ["render.video"],
        expectedOutput: "QualityChecks.",
      },
      {
        order: 9,
        key: "media.thumbnail",
        kind: "ASYNC",
        dependencies: [
          "review.script",
          "media.resolve_assets",
        ],
        expectedOutput: "Thumbnail READY.",
      },
      {
        order: 10,
        key: "review.production",
        kind: "HUMAN",
        dependencies: [
          "quality.run",
          "media.thumbnail",
        ],
        expectedOutput: "Production APPROVED.",
      },
      {
        order: 11,
        key: "platform.publish",
        kind: "ASYNC",
        dependencies: ["review.production"],
        expectedOutput: "Publication PUBLISHED.",
      },
      {
        order: 12,
        key: "analytics.bootstrap",
        kind: "ASYNC",
        dependencies: ["platform.publish"],
        expectedOutput: "Premier snapshot/plan de collecte.",
      },
    ],
  },
} as const satisfies WorkflowDefinition);

export const youtubeLongformPreS11WorkflowV2 = deepFreeze({
  key: "youtube-longform",
  versionNumber: 2,
  status: "PUBLISHED",
  graph: {
    steps: [
      {
        order: 1,
        key: "editorial.ensure_story",
        kind: "SYNC",
        dependencies: [],
        expectedOutput: "Story APPROVED.",
        maxAttempts: 1,
      },
      {
        order: 2,
        key: "editorial.generate_script",
        kind: "ASYNC",
        dependencies: ["editorial.ensure_story"],
        expectedOutput: "ScriptVersion REVIEW/APPROVED.",
        maxAttempts: 1,
      },
      {
        order: 3,
        key: "review.script",
        kind: "HUMAN",
        dependencies: ["editorial.generate_script"],
        expectedOutput: "Script APPROVED.",
        maxAttempts: 1,
      },
      {
        order: 4,
        key: "media.generate_voice",
        kind: "ASYNC",
        dependencies: ["review.script"],
        expectedOutput: "Audio + timing.",
        maxAttempts: 1,
      },
      {
        order: 5,
        key: "media.resolve_assets",
        kind: "ASYNC",
        dependencies: ["review.script"],
        expectedOutput: "Asset selections autorisées.",
        maxAttempts: 1,
      },
      {
        order: 6,
        key: "render.build_plan",
        kind: "ASYNC",
        dependencies: [
          "media.generate_voice",
          "media.resolve_assets",
        ],
        expectedOutput: "RenderPlan VALIDATED/FROZEN.",
        maxAttempts: 1,
      },
      {
        order: 7,
        key: "render.video",
        kind: "ASYNC",
        dependencies: ["render.build_plan"],
        expectedOutput: "Video master + manifest.",
        maxAttempts: 1,
      },
      {
        order: 8,
        key: "quality.run",
        kind: "ASYNC",
        dependencies: ["render.video"],
        expectedOutput: "QualityChecks.",
        maxAttempts: 1,
      },
      {
        order: 9,
        key: "media.thumbnail",
        kind: "ASYNC",
        dependencies: [
          "review.script",
          "media.resolve_assets",
        ],
        expectedOutput: "Thumbnail READY.",
        maxAttempts: 1,
      },
      {
        order: 10,
        key: "review.production",
        kind: "HUMAN",
        dependencies: [
          "quality.run",
          "media.thumbnail",
        ],
        expectedOutput: "Production APPROVED.",
        maxAttempts: 1,
      },
    ],
  },
} as const satisfies WorkflowDefinition);

/** New runs only; historical PRE-S11 definitions and their ten steps remain frozen. */
export const youtubeLongformS11PrivateWorkflowV1 = deepFreeze({
  key: "youtube-longform-private",
  versionNumber: 1,
  status: "PUBLISHED",
  graph: { steps: [
    ...youtubeLongformPreS11WorkflowV2.graph.steps,
    { order: 11, key: "platform.upload", kind: "ASYNC", dependencies: ["review.production"],
      expectedOutput: "Confirmed private YouTube video.", maxAttempts: 1 },
  ] },
} as const satisfies WorkflowDefinition);

/** G05: a distinct immutable authority; private v1 above is never reinterpreted. */
export const youtubeLongformS11UploadWorkflowV2 = deepFreeze({
  key: "youtube-longform-authorized",
  versionNumber: 2,
  status: "PUBLISHED",
  graph: { steps: [
    ...youtubeLongformPreS11WorkflowV2.graph.steps,
    { order: 11, key: "platform.upload", kind: "ASYNC", dependencies: ["review.production"],
      expectedOutput: "Confirmed explicitly authorized YouTube upload.", maxAttempts: 1 },
  ] },
} as const satisfies WorkflowDefinition);
