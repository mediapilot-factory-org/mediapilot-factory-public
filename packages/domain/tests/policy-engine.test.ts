import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  evaluatePolicyV1,
  publishPolicyVersionV1,
  rehydratePolicyVersionV1,
  type CanonicalJsonValue,
  type PolicyRuleDefinitionV1,
  type PolicyRuleEvaluationV1,
  type PolicyRuleEvaluatorV1,
  type PolicyRuleImpact,
  type PolicyVersionV1,
  type PublishPolicyVersionV1Input,
} from "../src/index.js";

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function rule(
  ruleId: string,
  ruleVersion: string,
  impact: PolicyRuleImpact,
  config: CanonicalJsonValue = {},
): PolicyRuleDefinitionV1 {
  return { ruleId, ruleVersion, impact, config };
}

function policyInput(
  rules: readonly PolicyRuleDefinitionV1[] = [
    rule("generic.required-evidence", "1.0.0", "BLOCKING", { required: true }),
  ],
  policyVersion = "1.0.0",
  policyId = "mediapilot.generic-quality",
): PublishPolicyVersionV1Input {
  return {
    schemaVersion: "policy-version.v1",
    policyId,
    policyVersion,
    status: "PUBLISHED",
    rules,
  };
}

function publish(
  rules?: readonly PolicyRuleDefinitionV1[],
  policyVersion?: string,
  policyId?: string,
): PolicyVersionV1 {
  return publishPolicyVersionV1(policyInput(rules, policyVersion, policyId));
}

function passResult(
  evidence: CanonicalJsonValue = { observed: true },
): PolicyRuleEvaluationV1 {
  return {
    outcome: "PASS",
    explanationCode: "RULE_PASSED",
    explanation: "The generic condition passed.",
    correctiveAction: null,
    evidence,
  };
}

function failResult(
  explanationCode = "GENERIC_RULE_FAILED",
  evidence: CanonicalJsonValue = { observed: false },
): PolicyRuleEvaluationV1 {
  return {
    outcome: "FAIL",
    explanationCode,
    explanation: "The generic condition failed.",
    correctiveAction: "Provide valid generic evidence and evaluate again.",
    evidence,
  };
}

function evaluator(
  ruleId: string,
  ruleVersion: string,
  evaluate: PolicyRuleEvaluatorV1<unknown>["evaluate"] = () => passResult(),
): PolicyRuleEvaluatorV1<unknown> {
  return { ruleId, ruleVersion, evaluate };
}

function evaluate(
  policy: PolicyVersionV1,
  evaluators: readonly PolicyRuleEvaluatorV1<unknown>[],
  input: unknown = {},
) {
  return evaluatePolicyV1({ policy, input, evaluators });
}

function assertDomainError(
  code: "POLICY_ENGINE_POLICY_INVALID" | "POLICY_ENGINE_EVALUATION_INVALID",
  operation: () => unknown,
): void {
  assert.throws(
    operation,
    (error: unknown) => error instanceof DomainError && error.code === code,
  );
}

test("publishes an identified and versioned immutable PolicyVersion with immutable rules", () => {
  const sourceConfig = { nested: { threshold: 2 }, labels: ["a", "b"] };
  const policy = publish([
    rule("generic.threshold", "2.1.0", "WARNING", sourceConfig),
  ]);

  assert.equal(policy.schemaVersion, "policy-version.v1");
  assert.equal(policy.policyId, "mediapilot.generic-quality");
  assert.equal(policy.policyVersion, "1.0.0");
  assert.equal(policy.status, "PUBLISHED");
  assert.deepEqual(policy.rules[0], {
    ruleId: "generic.threshold",
    ruleVersion: "2.1.0",
    impact: "WARNING",
    config: { labels: ["a", "b"], nested: { threshold: 2 } },
  });
  assert.match(policy.contentHash, /^[0-9a-f]{64}$/u);
  assert(Object.isFrozen(policy));
  assert(Object.isFrozen(policy.rules));
  assert(Object.isFrozen(policy.rules[0]));
  assert(Object.isFrozen(policy.rules[0]!.config));
  assert(Object.isFrozen((policy.rules[0]!.config as { nested: object }).nested));

  sourceConfig.nested.threshold = 99;
  sourceConfig.labels.push("c");
  assert.deepEqual(policy.rules[0]!.config, {
    labels: ["a", "b"],
    nested: { threshold: 2 },
  });
});

test("rejects duplicate ruleId values independently of ruleVersion", () => {
  assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
    publish([
      rule("generic.same", "1.0.0", "WARNING"),
      rule("generic.same", "2.0.0", "BLOCKING"),
    ]),
  );
});

test("rejects invalid policyId", () => {
  assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
    publish(undefined, undefined, " invalid policy "),
  );
});

test("rejects invalid policyVersion", () => {
  assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
    publish(undefined, "1.0.0 dirty"),
  );
});

test("rejects invalid ruleId", () => {
  assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
    publish([rule("generic rule", "1.0.0", "WARNING")]),
  );
});

test("rejects invalid ruleVersion", () => {
  assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
    publish([rule("generic.rule", "", "WARNING")]),
  );
});

test("rejects non-canonical configuration values fail-closed", () => {
  class ForeignConfig {
    public readonly value = 1;
  }
  const sparse = new Array<unknown>(2);
  sparse[1] = true;
  const accessor = {};
  Object.defineProperty(accessor, "value", { enumerable: true, get: () => 1 });
  const circular: { self?: unknown } = {};
  circular.self = circular;
  const invalidConfigs: unknown[] = [
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    () => true,
    new Date("2026-01-01T00:00:00.000Z"),
    new Map(),
    new Set(),
    new ForeignConfig(),
    sparse,
    accessor,
    circular,
  ];

  for (const config of invalidConfigs) {
    assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
      publish([
        {
          ruleId: "generic.config",
          ruleVersion: "1.0.0",
          impact: "BLOCKING",
          config: config as CanonicalJsonValue,
        },
      ]),
    );
  }
});

test("canonical object key order produces the same policy contentHash", () => {
  const first = publish([
    rule("generic.config", "1.0.0", "WARNING", {
      alpha: 1,
      nested: { beta: 2, gamma: 3 },
    }),
  ]);
  const second = publish([
    rule("generic.config", "1.0.0", "WARNING", {
      nested: { gamma: 3, beta: 2 },
      alpha: 1,
    }),
  ]);

  assert.equal(first.contentHash, second.contentHash);
});

test("preserves __proto__ config as deeply immutable own data that affects contentHash", () => {
  const empty = publish([
    rule("generic.config", "1.0.0", "WARNING", {}),
  ]);
  const withProto = publish([
    rule(
      "generic.config",
      "1.0.0",
      "WARNING",
      JSON.parse('{"__proto__":{"threshold":42}}') as CanonicalJsonValue,
    ),
  ]);
  const normalizedConfig = withProto.rules[0]!.config as Record<
    string,
    CanonicalJsonValue
  >;
  const protoValue = normalizedConfig["__proto__"] as { threshold: number };

  assert(Object.hasOwn(normalizedConfig, "__proto__"));
  assert.deepEqual(protoValue, { threshold: 42 });
  assert.strictEqual(Object.getPrototypeOf(normalizedConfig), Object.prototype);
  assert(Object.isFrozen(normalizedConfig));
  assert(Object.isFrozen(protoValue));
  assert.throws(() => {
    protoValue.threshold = 99;
  }, TypeError);
  assert.equal(protoValue.threshold, 42);
  assert.notEqual(withProto.contentHash, empty.contentHash);
});

test("rule identity, version, impact, config, and declared order affect policy contentHash", () => {
  const orderedRules = [
    rule("generic.first", "1.0.0", "WARNING", { threshold: 1 }),
    rule("generic.second", "1.0.0", "BLOCKING", { enabled: true }),
  ];
  const base = publish(orderedRules);
  const changedConfig = publish([
    rule("generic.first", "1.0.0", "WARNING", { threshold: 2 }),
    orderedRules[1]!,
  ]);
  const changedRuleVersion = publish([
    rule("generic.first", "1.1.0", "WARNING", { threshold: 1 }),
    orderedRules[1]!,
  ]);
  const changedRuleId = publish([
    rule("generic.renamed", "1.0.0", "WARNING", { threshold: 1 }),
    orderedRules[1]!,
  ]);
  const changedImpact = publish([
    rule("generic.first", "1.0.0", "BLOCKING", { threshold: 1 }),
    orderedRules[1]!,
  ]);
  const changedOrder = publish([...orderedRules].reverse());

  assert.notEqual(changedConfig.contentHash, base.contentHash);
  assert.notEqual(changedRuleVersion.contentHash, base.contentHash);
  assert.notEqual(changedRuleId.contentHash, base.contentHash);
  assert.notEqual(changedImpact.contentHash, base.contentHash);
  assert.notEqual(changedOrder.contentHash, base.contentHash);
});

test("rehydrates a valid snapshot and rejects a tampered snapshot", () => {
  const original = publish();
  const rehydrated = rehydratePolicyVersionV1(json(original));
  assert.deepEqual(rehydrated, original);
  assert(Object.isFrozen(rehydrated));
  assert(Object.isFrozen(rehydrated.rules[0]!.config));

  const tampered = json(original) as {
    rules: { config: { required: boolean } }[];
  } & PolicyVersionV1;
  tampered.rules[0]!.config.required = false;
  assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
    rehydratePolicyVersionV1(tampered),
  );
});

test("all PASS results produce PASS regardless of declared impact", () => {
  const policy = publish([
    rule("generic.warning", "1.0.0", "WARNING"),
    rule("generic.blocking", "1.0.0", "BLOCKING"),
  ]);
  const report = evaluate(policy, [
    evaluator("generic.blocking", "1.0.0"),
    evaluator("generic.warning", "1.0.0"),
  ]);

  assert.equal(report.verdict, "PASS");
  assert.deepEqual(
    report.ruleResults.map(({ ruleId, ruleVersion, impact, outcome }) => ({
      ruleId,
      ruleVersion,
      impact,
      outcome,
    })),
    [
      {
        ruleId: "generic.warning",
        ruleVersion: "1.0.0",
        impact: "WARNING",
        outcome: "PASS",
      },
      {
        ruleId: "generic.blocking",
        ruleVersion: "1.0.0",
        impact: "BLOCKING",
        outcome: "PASS",
      },
    ],
  );
  assert.equal(report.policyId, policy.policyId);
  assert.equal(report.policyVersion, policy.policyVersion);
  assert.equal(report.policyContentHash, policy.contentHash);
  assert(Object.isFrozen(report));
  assert(Object.isFrozen(report.ruleResults));
  assert(Object.isFrozen(report.ruleResults[0]!.evidence));
});

test("a failed WARNING rule produces WARNING", () => {
  const policy = publish([rule("generic.warning", "1.0.0", "WARNING")]);
  const report = evaluate(policy, [
    evaluator("generic.warning", "1.0.0", () => failResult()),
  ]);
  assert.equal(report.verdict, "WARNING");
});

test("a failed BLOCKING rule produces FAIL", () => {
  const policy = publish([rule("generic.blocking", "1.0.0", "BLOCKING")]);
  const report = evaluate(policy, [
    evaluator("generic.blocking", "1.0.0", () => failResult()),
  ]);
  assert.equal(report.verdict, "FAIL");
});

test("BLOCKING FAIL takes priority over WARNING FAIL", () => {
  const policy = publish([
    rule("generic.warning", "1.0.0", "WARNING"),
    rule("generic.blocking", "1.0.0", "BLOCKING"),
  ]);
  const report = evaluate(policy, [
    evaluator("generic.warning", "1.0.0", () => failResult()),
    evaluator("generic.blocking", "1.0.0", () => failResult()),
  ]);
  assert.equal(report.verdict, "FAIL");
});

test("an evaluator cannot falsify rule identity, version, or impact", () => {
  const policy = publish([rule("generic.actual", "3.0.0", "BLOCKING")]);
  const forged = {
    ...passResult(),
    ruleId: "generic.forged",
    ruleVersion: "999.0.0",
    impact: "WARNING",
  } as unknown as PolicyRuleEvaluationV1;

  assertDomainError("POLICY_ENGINE_EVALUATION_INVALID", () =>
    evaluate(policy, [
      evaluator("generic.actual", "3.0.0", () => forged),
    ]),
  );
});

test("rejects FAIL without a machine-readable explanationCode", () => {
  const policy = publish();
  const result = { ...failResult(), explanationCode: "" };
  assertDomainError("POLICY_ENGINE_EVALUATION_INVALID", () =>
    evaluate(policy, [
      evaluator("generic.required-evidence", "1.0.0", () => result),
    ]),
  );
});

test("rejects FAIL without a human explanation", () => {
  const policy = publish();
  const result = { ...failResult(), explanation: "   " };
  assertDomainError("POLICY_ENGINE_EVALUATION_INVALID", () =>
    evaluate(policy, [
      evaluator("generic.required-evidence", "1.0.0", () => result),
    ]),
  );
});

test("rejects FAIL without a corrective action", () => {
  const policy = publish();
  const result = { ...failResult(), correctiveAction: null };
  assertDomainError("POLICY_ENGINE_EVALUATION_INVALID", () =>
    evaluate(policy, [
      evaluator("generic.required-evidence", "1.0.0", () => result),
    ]),
  );
});

test("a missing evaluator cannot produce an implicit PASS", () => {
  assertDomainError("POLICY_ENGINE_EVALUATION_INVALID", () =>
    evaluate(publish(), []),
  );
});

test("an invalid evaluator result cannot produce an implicit PASS", () => {
  const invalidResult = { outcome: "PASS" } as unknown as PolicyRuleEvaluationV1;
  assertDomainError("POLICY_ENGINE_EVALUATION_INVALID", () =>
    evaluate(publish(), [
      evaluator("generic.required-evidence", "1.0.0", () => invalidResult),
    ]),
  );
});

test("an asynchronous evaluator is rejected instead of becoming PASS", () => {
  const asynchronous = (async () => passResult()) as unknown as
    PolicyRuleEvaluatorV1<unknown>["evaluate"];
  assertDomainError("POLICY_ENGINE_EVALUATION_INVALID", () =>
    evaluate(publish(), [
      evaluator("generic.required-evidence", "1.0.0", asynchronous),
    ]),
  );
});

test("an unexpected evaluator exception aborts the complete evaluation", () => {
  const technicalFailure = new Error("technical evaluator failure");
  assert.throws(
    () =>
      evaluate(publish(), [
        evaluator("generic.required-evidence", "1.0.0", () => {
          throw technicalFailure;
        }),
      ]),
    (error: unknown) => error === technicalFailure,
  );
});

test("a sample rule turns missing required business evidence into an explainable FAIL", () => {
  const policy = publish();
  const requiredEvidenceEvaluator = evaluator(
    "generic.required-evidence",
    "1.0.0",
    ({ input, config }) => {
      const businessInput = input as { evidence?: string };
      const ruleConfig = config as { readonly required: boolean };
      if (ruleConfig.required && businessInput.evidence === undefined) {
        return {
          outcome: "FAIL",
          explanationCode: "MISSING_REQUIRED_EVIDENCE",
          explanation: "The required generic evidence is missing.",
          correctiveAction: "Attach the required evidence and evaluate again.",
          evidence: { evidencePresent: false },
        };
      }
      return passResult({ evidencePresent: true });
    },
  );
  const report = evaluate(policy, [requiredEvidenceEvaluator], {});

  assert.equal(report.verdict, "FAIL");
  assert.equal(report.ruleResults[0]!.explanationCode, "MISSING_REQUIRED_EVIDENCE");
  assert.notEqual(report.ruleResults[0]!.explanation, "");
  assert.notEqual(report.ruleResults[0]!.correctiveAction, "");
});

test("creating and evaluating v2 cannot mutate a historical v1 report", () => {
  const v1 = publish(undefined, "1.0.0");
  const v1Report = evaluate(v1, [
    evaluator("generic.required-evidence", "1.0.0"),
  ]);
  const v1Snapshot = json(v1Report);

  const v2 = publish(
    [rule("generic.required-evidence", "2.0.0", "BLOCKING", { required: true })],
    "2.0.0",
  );
  const v2Report = evaluate(v2, [
    evaluator("generic.required-evidence", "2.0.0", () => failResult()),
  ]);

  assert.notEqual(v2.contentHash, v1.contentHash);
  assert.equal(v2Report.policyVersion, "2.0.0");
  assert.deepEqual(v1Report, v1Snapshot);
  assert.equal(v1Report.policyVersion, "1.0.0");
  assert.equal(v1Report.policyContentHash, v1.contentHash);
});

test("the same deterministic synchronous evaluation produces the same reportHash", () => {
  const policy = publish();
  const evaluators = [
    evaluator("generic.required-evidence", "1.0.0", () =>
      passResult({ alpha: 1, nested: { beta: 2 } }),
    ),
  ];
  const first = evaluate(policy, evaluators, { stable: true });
  const second = evaluate(policy, evaluators, { stable: true });

  assert.equal(first.reportHash, second.reportHash);
  assert.match(first.reportHash, /^[0-9a-f]{64}$/u);
  assert.equal(typeof (first as { then?: unknown }).then, "undefined");
});

test("a significant rule result change produces a different reportHash", () => {
  const policy = publish();
  const first = evaluate(policy, [
    evaluator("generic.required-evidence", "1.0.0", () =>
      passResult({ observed: 1 }),
    ),
  ]);
  const second = evaluate(policy, [
    evaluator("generic.required-evidence", "1.0.0", () =>
      passResult({ observed: 2 }),
    ),
  ]);

  assert.notEqual(first.reportHash, second.reportHash);
});

test("preserves __proto__ evidence as deeply immutable own data that affects reportHash", () => {
  const policy = publish();
  const withoutProto = evaluate(policy, [
    evaluator("generic.required-evidence", "1.0.0", () => passResult({})),
  ]);
  const withProto = evaluate(policy, [
    evaluator("generic.required-evidence", "1.0.0", () =>
      passResult(
        JSON.parse('{"__proto__":{"threshold":42}}') as CanonicalJsonValue,
      ),
    ),
  ]);
  const normalizedEvidence = withProto.ruleResults[0]!.evidence as Record<
    string,
    CanonicalJsonValue
  >;
  const protoValue = normalizedEvidence["__proto__"] as { threshold: number };

  assert(Object.hasOwn(normalizedEvidence, "__proto__"));
  assert.deepEqual(protoValue, { threshold: 42 });
  assert.strictEqual(Object.getPrototypeOf(normalizedEvidence), Object.prototype);
  assert(Object.isFrozen(normalizedEvidence));
  assert(Object.isFrozen(protoValue));
  assert.throws(() => {
    protoValue.threshold = 99;
  }, TypeError);
  assert.equal(protoValue.threshold, 42);
  assert.notEqual(withProto.reportHash, withoutProto.reportHash);
});

test("evaluation rejects a policy whose declared snapshot was tampered", () => {
  const tampered = json(publish()) as PolicyVersionV1 & {
    rules: { impact: PolicyRuleImpact }[];
  };
  tampered.rules[0]!.impact = "WARNING";

  assertDomainError("POLICY_ENGINE_POLICY_INVALID", () =>
    evaluate(tampered, [
      evaluator("generic.required-evidence", "1.0.0"),
    ]),
  );
});
