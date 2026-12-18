import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  assertStoryCanBeApproved,
  assertStoryCanBeMarkedReadyForReview,
  assertChannelProfileAllowsStoryResearch,
  assertStoryCanStartResearch,
  type Story,
} from "../src/index.js";

function createStory(
  overrides: Partial<Story> = {},
): Story {
  const now = new Date("2026-07-15T10:00:00.000Z");

  return {
    id: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    channelProfileId: "33333333-3333-4333-8333-333333333333",
    topicCandidateId: null,
    title: "Example Story",
    angle: "Explain the impact clearly.",
    promise: "Deliver a useful explanation.",
    whyNow: "The event was just confirmed.",
    viewerValue: "Understand the verified impact.",
    editorialOpportunityRef: null,
    differentiationStatement: null,
    audience: "French technology viewers",
    summary: "A documented Story ready for editorial review.",
    status: "READY_FOR_REVIEW",
    riskLevel: "LOW",
    factsVersion: 1,
    frozenStrategyVersionId: null,
    frozenTemplateVersionId: null,
    approvedBy: null,
    approvedAt: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
    ...overrides,
  };
}

test("a Story ready for review with valid evidence can be approved", () => {
  assert.doesNotThrow(() => {
    assertStoryCanBeApproved(createStory(), {
      hasVerifiedPrimarySource: true,
      verifiedFactCount: 1,
      unresolvedFactCount: 0,
    });
  });
});

test("a researching Story with complete evidence can be marked ready without approval", () => {
  const story = createStory({ status: "RESEARCHING" });
  assert.doesNotThrow(() => assertStoryCanBeMarkedReadyForReview(story, {
    hasVerifiedPrimarySource: true,
    verifiedFactCount: 1,
    unresolvedFactCount: 0,
  }));
  assert.equal(story.status, "RESEARCHING");
  assert.equal(story.approvedBy, null);
});

test("ready-for-review rejects missing or unresolved editorial evidence", () => {
  assert.throws(
    () => assertStoryCanBeMarkedReadyForReview(createStory({ status: "RESEARCHING" }), {
      hasVerifiedPrimarySource: false,
      verifiedFactCount: 1,
      unresolvedFactCount: 0,
    }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_MISSING_PRIMARY_SOURCE",
  );
  assert.throws(
    () => assertStoryCanBeMarkedReadyForReview(createStory({ status: "RESEARCHING" }), {
      hasVerifiedPrimarySource: true,
      verifiedFactCount: 0,
      unresolvedFactCount: 0,
    }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_MISSING_VERIFIED_FACT",
  );
  assert.throws(
    () => assertStoryCanBeMarkedReadyForReview(createStory({ status: "RESEARCHING" }), {
      hasVerifiedPrimarySource: true,
      verifiedFactCount: 1,
      unresolvedFactCount: 1,
    }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_HAS_UNRESOLVED_FACTS",
  );
});

test("research starts only from DRAFT and review cannot skip RESEARCHING", () => {
  assert.doesNotThrow(() => assertStoryCanStartResearch(createStory({ status: "DRAFT" })));
  assert.throws(
    () => assertStoryCanStartResearch(createStory({ status: "RESEARCHING" })),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_INVALID_STATE",
  );
  assert.throws(
    () => assertStoryCanBeMarkedReadyForReview(createStory({ status: "DRAFT" }), {
      hasVerifiedPrimarySource: true,
      verifiedFactCount: 1,
      unresolvedFactCount: 0,
    }),
    (error: unknown) => error instanceof DomainError && error.code === "STORY_INVALID_STATE",
  );
});

test("research rejects blocked and archived Channel Profiles", () => {
  for (const status of ["BLOCKED", "ARCHIVED"]) {
    assert.throws(
      () => assertChannelProfileAllowsStoryResearch(status),
      (error: unknown) => error instanceof DomainError &&
        error.code === "STORY_INVALID_STATE" &&
        error.details?.["channelProfileStatus"] === status,
    );
  }
  assert.doesNotThrow(() => assertChannelProfileAllowsStoryResearch("ACTIVE"));
});

test("a Story in an invalid state is rejected", () => {
  assert.throws(
    () => {
      assertStoryCanBeApproved(
        createStory({ status: "DRAFT" }),
        {
          hasVerifiedPrimarySource: true,
          verifiedFactCount: 1,
          unresolvedFactCount: 0,
        },
      );
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "STORY_INVALID_STATE");
      return true;
    },
  );
});

test("a blocked Story is rejected", () => {
  assert.throws(
    () => {
      assertStoryCanBeApproved(
        createStory({ riskLevel: "BLOCKED" }),
        {
          hasVerifiedPrimarySource: true,
          verifiedFactCount: 1,
          unresolvedFactCount: 0,
        },
      );
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.code, "STORY_BLOCKED");
      return true;
    },
  );
});

test("a Story without a verified primary source is rejected", () => {
  assert.throws(
    () => {
      assertStoryCanBeApproved(createStory(), {
        hasVerifiedPrimarySource: false,
        verifiedFactCount: 1,
        unresolvedFactCount: 0,
      });
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "STORY_MISSING_PRIMARY_SOURCE",
      );
      return true;
    },
  );
});

test("a Story without a verified fact is rejected", () => {
  assert.throws(
    () => {
      assertStoryCanBeApproved(createStory(), {
        hasVerifiedPrimarySource: true,
        verifiedFactCount: 0,
        unresolvedFactCount: 0,
      });
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "STORY_MISSING_VERIFIED_FACT",
      );
      return true;
    },
  );
});

test("a Story with unresolved facts is rejected", () => {
  assert.throws(
    () => {
      assertStoryCanBeApproved(createStory(), {
        hasVerifiedPrimarySource: true,
        verifiedFactCount: 1,
        unresolvedFactCount: 2,
      });
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "STORY_HAS_UNRESOLVED_FACTS",
      );
      return true;
    },
  );
});

for (const field of [
  "promise",
  "whyNow",
  "viewerValue",
] as const) {
  test(`a Story without ${field} is rejected`, () => {
    assert.throws(
      () => {
        assertStoryCanBeApproved(
          createStory({ [field]: null }),
          {
            hasVerifiedPrimarySource: true,
            verifiedFactCount: 1,
            unresolvedFactCount: 0,
          },
        );
      },
      (error: unknown) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.code, "STORY_INVALID_INPUT");
        assert.equal(error.details?.["field"], field);
        return true;
      },
    );
  });
}

test("an opportunity Story without differentiation is rejected", () => {
  assert.throws(
    () => {
      assertStoryCanBeApproved(
        createStory({
          editorialOpportunityRef: "opportunity-1",
          differentiationStatement: null,
        }),
        {
          hasVerifiedPrimarySource: true,
          verifiedFactCount: 1,
          unresolvedFactCount: 0,
        },
      );
    },
    (error: unknown) => {
      assert.ok(error instanceof DomainError);
      assert.equal(
        error.code,
        "STORY_CONTEXT_DIFFERENTIATION_REQUIRED",
      );
      return true;
    },
  );
});
