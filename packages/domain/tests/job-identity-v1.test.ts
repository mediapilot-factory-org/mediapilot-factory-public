import assert from "node:assert/strict";
import test from "node:test";

import {
  JOB_IDENTITY_V1_PREFIX,
  JobIdentityV1,
  type JobIdentityV1Input,
} from "../src/index.js";

const referenceInput: JobIdentityV1Input = {
  queueName: "editorial",
  jobType: "editorial.generate_script",
  stepRunId:
    "81000000-0000-4000-8000-000000000001",
  idempotencyKey:
    "story-81000000-0000-4000-8000-000000000010",
  attemptNumber: 1,
};

test(
  "JobIdentityV1 is deterministic with a stable canonical fixture",
  () => {
    const first = JobIdentityV1.derive(referenceInput);
    const second = JobIdentityV1.derive({
      ...referenceInput,
    });

    assert.equal(first, second);
    assert.equal(
      first,
      "mpj-v1-298c8e98d7f6e0e0942de0b3df41e3c9d89f27c7838052c2584fc6794f934b28",
    );
    assert.equal(
      JobIdentityV1.canonicalize(referenceInput),
      '["editorial","editorial.generate_script","81000000-0000-4000-8000-000000000001","story-81000000-0000-4000-8000-000000000010",1]',
    );
    assert.match(
      first,
      /^mpj-v1-[a-f0-9]{64}$/,
    );
    assert.equal(first.length, 71);
    assert.equal(first.includes(":"), false);
    assert.equal(
      first.startsWith(JOB_IDENTITY_V1_PREFIX),
      true,
    );
  },
);

for (const [name, value] of [
  ["queueName", "rendering"],
  ["jobType", "editorial.fact_check"],
  [
    "stepRunId",
    "81000000-0000-4000-8000-000000000099",
  ],
  ["idempotencyKey", "different-key"],
  ["attemptNumber", 2],
] as const) {
  test(`JobIdentityV1 changes when ${name} changes`, () => {
    assert.notEqual(
      JobIdentityV1.derive(referenceInput),
      JobIdentityV1.derive({
        ...referenceInput,
        [name]: value,
      }),
    );
  });
}

test(
  "JobIdentityV1 rejects invalid identity components",
  () => {
    assert.throws(
      () => JobIdentityV1.derive({
        ...referenceInput,
        queueName: " ",
      }),
      /queueName must not be blank/,
    );
    assert.throws(
      () => JobIdentityV1.derive({
        ...referenceInput,
        attemptNumber: 0,
      }),
      /attemptNumber must be a positive safe integer/,
    );
    assert.equal(
      JobIdentityV1.matches(
        JobIdentityV1.derive(referenceInput),
        {
          ...referenceInput,
          attemptNumber: 0,
        },
      ),
      false,
    );
  },
);
