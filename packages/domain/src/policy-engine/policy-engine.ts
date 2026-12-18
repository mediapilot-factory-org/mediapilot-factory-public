import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const policyRuleImpacts = Object.freeze(["WARNING", "BLOCKING"] as const);
export const policyRuleOutcomes = Object.freeze(["PASS", "FAIL"] as const);
export const policyEvaluationVerdicts = Object.freeze(["PASS", "WARNING", "FAIL"] as const);

export type PolicyRuleImpact = (typeof policyRuleImpacts)[number];
export type PolicyRuleOutcome = (typeof policyRuleOutcomes)[number];
export type PolicyEvaluationVerdict = (typeof policyEvaluationVerdicts)[number];

export type CanonicalJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalJsonValue[]
  | { readonly [key: string]: CanonicalJsonValue };

export interface PolicyRuleDefinitionV1 {
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly impact: PolicyRuleImpact;
  readonly config: CanonicalJsonValue;
}

export interface PolicyVersionV1 {
  readonly schemaVersion: "policy-version.v1";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly status: "PUBLISHED";
  readonly rules: readonly PolicyRuleDefinitionV1[];
  readonly contentHash: string;
}

export interface PublishPolicyVersionV1Input {
  readonly schemaVersion: "policy-version.v1";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly status: "PUBLISHED";
  readonly rules: readonly PolicyRuleDefinitionV1[];
}

export interface PolicyRuleEvaluationV1 {
  readonly outcome: PolicyRuleOutcome;
  readonly explanationCode: string;
  readonly explanation: string;
  readonly correctiveAction: string | null;
  readonly evidence: CanonicalJsonValue;
}

export interface PolicyRuleResultV1 extends PolicyRuleEvaluationV1 {
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly impact: PolicyRuleImpact;
}

export interface PolicyRuleEvaluatorContextV1<TInput> {
  readonly input: TInput;
  readonly config: CanonicalJsonValue;
}

export interface PolicyRuleEvaluatorV1<TInput> {
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly evaluate: (
    context: Readonly<PolicyRuleEvaluatorContextV1<TInput>>,
  ) => PolicyRuleEvaluationV1;
}

export interface EvaluatePolicyV1Input<TInput> {
  readonly policy: PolicyVersionV1;
  readonly input: TInput;
  readonly evaluators: readonly PolicyRuleEvaluatorV1<TInput>[];
}

export interface PolicyEvaluationReportV1 {
  readonly schemaVersion: "policy-evaluation-report.v1";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyContentHash: string;
  readonly verdict: PolicyEvaluationVerdict;
  readonly ruleResults: readonly PolicyRuleResultV1[];
  readonly reportHash: string;
}

type JsonRecord = Record<string, unknown>;
type Invalid = (message: string) => never;

const MAX_IDENTIFIER_LENGTH = 128;
const MAX_VERSION_LENGTH = 64;
const MAX_EXPLANATION_LENGTH = 4_096;
const MAX_RULES = 1_000;
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

function invalidPolicy(message: string): never {
  throw new DomainError("POLICY_ENGINE_POLICY_INVALID", message);
}

function invalidEvaluation(message: string): never {
  throw new DomainError("POLICY_ENGINE_EVALUATION_INVALID", message);
}

function compareCanonicalText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: CanonicalJsonValue): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((child) => canonical(child)).join(",")}]`;
  }
  const objectValue = value as { readonly [key: string]: CanonicalJsonValue };
  return `{${Object.keys(objectValue)
    .sort(compareCanonicalText)
    .map((key) => `${JSON.stringify(key)}:${canonical(objectValue[key]!)}`)
    .join(",")}}`;
}

function hash(value: CanonicalJsonValue): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

function plainRecord(value: unknown, field: string, fail: Invalid): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return fail(`${field} must be a plain object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return fail(`${field} must be a plain object.`);
  }
  return value as JsonRecord;
}

function exactKeys(
  value: JsonRecord,
  expected: readonly string[],
  field: string,
  fail: Invalid,
): void {
  const keys = Reflect.ownKeys(value);
  const wanted = [...expected].sort(compareCanonicalText);
  if (keys.some((key) => typeof key !== "string")) {
    return fail(`${field} properties are invalid.`);
  }
  const actual = (keys as string[]).sort(compareCanonicalText);
  if (
    actual.length !== wanted.length ||
    actual.some((key, index) => key !== wanted[index])
  ) {
    return fail(`${field} properties are invalid.`);
  }
  for (const key of actual) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      return fail(`${field} must contain enumerable data properties only.`);
    }
  }
}

function denseArray(value: unknown, field: string, fail: Invalid): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return fail(`${field} must be an array.`);
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) {
    return fail(`${field} must be a dense canonical array.`);
  }
  const ownNames = keys as string[];
  if (
    ownNames.length !== value.length + 1 ||
    !ownNames.includes("length") ||
    Array.from({ length: value.length }, (_, index) => String(index)).some(
      (key) => !ownNames.includes(key),
    )
  ) {
    return fail(`${field} must be a dense canonical array.`);
  }
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      return fail(`${field} must contain enumerable data items only.`);
    }
  }
  return value;
}

function normalizeCanonicalJsonValue(
  value: unknown,
  field: string,
  fail: Invalid,
  ancestors = new WeakSet<object>(),
): CanonicalJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return fail(`${field} numbers must be finite.`);
    }
    return value;
  }
  if (typeof value !== "object") {
    return fail(`${field} must contain JSON values only.`);
  }
  if (ancestors.has(value)) {
    return fail(`${field} must not contain circular references.`);
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const input = denseArray(value, field, fail);
      return deepFreeze(
        input.map((child, index) =>
          normalizeCanonicalJsonValue(child, `${field}[${index}]`, fail, ancestors),
        ),
      );
    }
    const input = plainRecord(value, field, fail);
    const keys = Reflect.ownKeys(input);
    if (keys.some((key) => typeof key !== "string")) {
      return fail(`${field} must not contain symbol properties.`);
    }
    const normalized: Record<string, CanonicalJsonValue> = {};
    for (const key of (keys as string[]).sort(compareCanonicalText)) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
        return fail(`${field} must contain enumerable data properties only.`);
      }
      const normalizedValue = normalizeCanonicalJsonValue(
        descriptor.value,
        `${field}.${key}`,
        fail,
        ancestors,
      );
      Object.defineProperty(normalized, key, {
        value: normalizedValue,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return deepFreeze(normalized);
  } finally {
    ancestors.delete(value);
  }
}

function identifier(
  value: unknown,
  field: string,
  maximumLength: number,
  fail: Invalid,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximumLength ||
    !identifierPattern.test(value)
  ) {
    return fail(
      `${field} must be a bounded identifier containing only letters, numbers, dot, underscore, colon, or hyphen.`,
    );
  }
  return value;
}

function explanationText(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > MAX_EXPLANATION_LENGTH
  ) {
    return invalidEvaluation(`${field} must be canonical non-blank text.`);
  }
  return value;
}

function normalizeRuleDefinition(
  value: unknown,
  index: number,
): PolicyRuleDefinitionV1 {
  const field = `PolicyVersion rules[${index}]`;
  const input = plainRecord(value, field, invalidPolicy);
  exactKeys(input, ["ruleId", "ruleVersion", "impact", "config"], field, invalidPolicy);
  const impact = input.impact;
  if (impact !== "WARNING" && impact !== "BLOCKING") {
    return invalidPolicy(`${field} impact is invalid.`);
  }
  return deepFreeze({
    ruleId: identifier(
      input.ruleId,
      `${field} ruleId`,
      MAX_IDENTIFIER_LENGTH,
      invalidPolicy,
    ),
    ruleVersion: identifier(
      input.ruleVersion,
      `${field} ruleVersion`,
      MAX_VERSION_LENGTH,
      invalidPolicy,
    ),
    impact,
    config: normalizeCanonicalJsonValue(input.config, `${field} config`, invalidPolicy),
  });
}

function normalizePolicyPayload(value: unknown): PublishPolicyVersionV1Input {
  const input = plainRecord(value, "PolicyVersion", invalidPolicy);
  exactKeys(
    input,
    ["schemaVersion", "policyId", "policyVersion", "status", "rules"],
    "PolicyVersion",
    invalidPolicy,
  );
  if (input.schemaVersion !== "policy-version.v1") {
    return invalidPolicy("PolicyVersion schemaVersion is invalid.");
  }
  if (input.status !== "PUBLISHED") {
    return invalidPolicy("PolicyVersion status must be PUBLISHED.");
  }
  const ruleInputs = denseArray(input.rules, "PolicyVersion rules", invalidPolicy);
  if (ruleInputs.length === 0 || ruleInputs.length > MAX_RULES) {
    return invalidPolicy("PolicyVersion must contain a bounded non-empty rules array.");
  }
  const rules = ruleInputs.map((rule, index) => normalizeRuleDefinition(rule, index));
  const ruleIds = new Set<string>();
  for (const rule of rules) {
    if (ruleIds.has(rule.ruleId)) {
      return invalidPolicy(`PolicyVersion contains duplicate ruleId ${rule.ruleId}.`);
    }
    ruleIds.add(rule.ruleId);
  }
  return deepFreeze({
    schemaVersion: "policy-version.v1",
    policyId: identifier(
      input.policyId,
      "PolicyVersion policyId",
      MAX_IDENTIFIER_LENGTH,
      invalidPolicy,
    ),
    policyVersion: identifier(
      input.policyVersion,
      "PolicyVersion policyVersion",
      MAX_VERSION_LENGTH,
      invalidPolicy,
    ),
    status: "PUBLISHED",
    rules: deepFreeze(rules),
  });
}

function policyPayload(value: PublishPolicyVersionV1Input): CanonicalJsonValue {
  return {
    schemaVersion: value.schemaVersion,
    policyId: value.policyId,
    policyVersion: value.policyVersion,
    status: value.status,
    rules: value.rules.map((rule) => ({
      ruleId: rule.ruleId,
      ruleVersion: rule.ruleVersion,
      impact: rule.impact,
      config: rule.config,
    })),
  };
}

export function publishPolicyVersionV1(
  value: PublishPolicyVersionV1Input,
): PolicyVersionV1 {
  const payload = normalizePolicyPayload(value);
  return deepFreeze({
    ...payload,
    contentHash: hash(policyPayload(payload)),
  });
}

export function rehydratePolicyVersionV1(value: unknown): PolicyVersionV1 {
  const input = plainRecord(value, "PolicyVersion", invalidPolicy);
  exactKeys(
    input,
    ["schemaVersion", "policyId", "policyVersion", "status", "rules", "contentHash"],
    "PolicyVersion",
    invalidPolicy,
  );
  if (typeof input.contentHash !== "string" || !sha256Pattern.test(input.contentHash)) {
    return invalidPolicy("PolicyVersion contentHash must be a lowercase SHA-256.");
  }
  const payload = normalizePolicyPayload({
    schemaVersion: input.schemaVersion,
    policyId: input.policyId,
    policyVersion: input.policyVersion,
    status: input.status,
    rules: input.rules,
  });
  const contentHash = hash(policyPayload(payload));
  if (contentHash !== input.contentHash) {
    return invalidPolicy("PolicyVersion contentHash does not match its canonical payload.");
  }
  return deepFreeze({ ...payload, contentHash });
}

function evaluatorKey(ruleId: string, ruleVersion: string): string {
  return `${ruleId}\u0000${ruleVersion}`;
}

function evaluatorRegistry<TInput>(
  value: unknown,
): ReadonlyMap<string, PolicyRuleEvaluatorV1<TInput>> {
  const inputs = denseArray(value, "Policy evaluators", invalidEvaluation);
  const registry = new Map<string, PolicyRuleEvaluatorV1<TInput>>();
  for (const [index, valueAtIndex] of inputs.entries()) {
    const field = `Policy evaluators[${index}]`;
    const input = plainRecord(valueAtIndex, field, invalidEvaluation);
    exactKeys(input, ["ruleId", "ruleVersion", "evaluate"], field, invalidEvaluation);
    const ruleId = identifier(
      input.ruleId,
      `${field} ruleId`,
      MAX_IDENTIFIER_LENGTH,
      invalidEvaluation,
    );
    const ruleVersion = identifier(
      input.ruleVersion,
      `${field} ruleVersion`,
      MAX_VERSION_LENGTH,
      invalidEvaluation,
    );
    if (typeof input.evaluate !== "function") {
      return invalidEvaluation(`${field} evaluate must be a function.`);
    }
    const key = evaluatorKey(ruleId, ruleVersion);
    if (registry.has(key)) {
      return invalidEvaluation(`${field} duplicates evaluator ${ruleId}@${ruleVersion}.`);
    }
    registry.set(key, {
      ruleId,
      ruleVersion,
      evaluate: input.evaluate as PolicyRuleEvaluatorV1<TInput>["evaluate"],
    });
  }
  return registry;
}

function normalizeRuleEvaluation(
  value: unknown,
  rule: PolicyRuleDefinitionV1,
): PolicyRuleResultV1 {
  const field = `Evaluator result for ${rule.ruleId}@${rule.ruleVersion}`;
  const input = plainRecord(value, field, invalidEvaluation);
  exactKeys(
    input,
    ["outcome", "explanationCode", "explanation", "correctiveAction", "evidence"],
    field,
    invalidEvaluation,
  );
  if (input.outcome !== "PASS" && input.outcome !== "FAIL") {
    return invalidEvaluation(`${field} outcome is invalid.`);
  }
  const explanationCode = identifier(
    input.explanationCode,
    `${field} explanationCode`,
    MAX_IDENTIFIER_LENGTH,
    invalidEvaluation,
  );
  const explanation = explanationText(input.explanation, `${field} explanation`);
  let correctiveAction: string | null;
  if (input.correctiveAction === null) {
    correctiveAction = null;
  } else {
    correctiveAction = explanationText(
      input.correctiveAction,
      `${field} correctiveAction`,
    );
  }
  if (input.outcome === "FAIL" && correctiveAction === null) {
    return invalidEvaluation(`${field} FAIL must provide a correctiveAction.`);
  }
  return deepFreeze({
    ruleId: rule.ruleId,
    ruleVersion: rule.ruleVersion,
    impact: rule.impact,
    outcome: input.outcome,
    explanationCode,
    explanation,
    correctiveAction,
    evidence: normalizeCanonicalJsonValue(input.evidence, `${field} evidence`, invalidEvaluation),
  });
}

function aggregateVerdict(results: readonly PolicyRuleResultV1[]): PolicyEvaluationVerdict {
  if (results.some((result) => result.outcome === "FAIL" && result.impact === "BLOCKING")) {
    return "FAIL";
  }
  if (results.some((result) => result.outcome === "FAIL" && result.impact === "WARNING")) {
    return "WARNING";
  }
  return "PASS";
}

function reportPayload(
  value: Omit<PolicyEvaluationReportV1, "reportHash">,
): CanonicalJsonValue {
  return {
    schemaVersion: value.schemaVersion,
    policyId: value.policyId,
    policyVersion: value.policyVersion,
    policyContentHash: value.policyContentHash,
    verdict: value.verdict,
    ruleResults: value.ruleResults.map((result) => ({
      ruleId: result.ruleId,
      ruleVersion: result.ruleVersion,
      impact: result.impact,
      outcome: result.outcome,
      explanationCode: result.explanationCode,
      explanation: result.explanation,
      correctiveAction: result.correctiveAction,
      evidence: result.evidence,
    })),
  };
}

export function evaluatePolicyV1<TInput>(
  value: EvaluatePolicyV1Input<TInput>,
): PolicyEvaluationReportV1 {
  const input = plainRecord(value, "Policy evaluation", invalidEvaluation);
  exactKeys(input, ["policy", "input", "evaluators"], "Policy evaluation", invalidEvaluation);
  const policy = rehydratePolicyVersionV1(input.policy);
  const registry = evaluatorRegistry<TInput>(input.evaluators);
  const ruleResults = policy.rules.map((rule) => {
    const evaluator = registry.get(evaluatorKey(rule.ruleId, rule.ruleVersion));
    if (evaluator === undefined) {
      return invalidEvaluation(
        `Policy evaluator ${rule.ruleId}@${rule.ruleVersion} is missing.`,
      );
    }
    const rawResult = evaluator.evaluate(
      Object.freeze({ input: input.input as TInput, config: rule.config }),
    );
    return normalizeRuleEvaluation(rawResult, rule);
  });
  const report = deepFreeze({
    schemaVersion: "policy-evaluation-report.v1" as const,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    policyContentHash: policy.contentHash,
    verdict: aggregateVerdict(ruleResults),
    ruleResults: deepFreeze(ruleResults),
  });
  return deepFreeze({
    ...report,
    reportHash: hash(reportPayload(report)),
  });
}

/** Rehydrates a persisted report and verifies its complete canonical hash without re-evaluating rules. */
export function rehydratePolicyEvaluationReportV1(
  value: unknown,
): PolicyEvaluationReportV1 {
  const input = plainRecord(value, "Policy evaluation report", invalidEvaluation);
  exactKeys(
    input,
    ["schemaVersion", "policyId", "policyVersion", "policyContentHash", "verdict", "ruleResults", "reportHash"],
    "Policy evaluation report",
    invalidEvaluation,
  );
  if (input.schemaVersion !== "policy-evaluation-report.v1") {
    return invalidEvaluation("Policy evaluation report schemaVersion is invalid.");
  }
  if (
    input.verdict !== "PASS" &&
    input.verdict !== "WARNING" &&
    input.verdict !== "FAIL"
  ) {
    return invalidEvaluation("Policy evaluation report verdict is invalid.");
  }
  const verdict = input.verdict as PolicyEvaluationVerdict;
  if (
    typeof input.policyContentHash !== "string" ||
    !sha256Pattern.test(input.policyContentHash) ||
    typeof input.reportHash !== "string" ||
    !sha256Pattern.test(input.reportHash)
  ) {
    return invalidEvaluation("Policy evaluation report hashes are invalid.");
  }
  const rawResults = denseArray(
    input.ruleResults,
    "Policy evaluation report ruleResults",
    invalidEvaluation,
  );
  if (rawResults.length === 0) {
    return invalidEvaluation("Policy evaluation report must contain rule results.");
  }
  const ruleIds = new Set<string>();
  const ruleResults = rawResults.map((rawResult, index) => {
    const field = `Policy evaluation report ruleResults[${index}]`;
    const raw = plainRecord(rawResult, field, invalidEvaluation);
    exactKeys(
      raw,
      ["ruleId", "ruleVersion", "impact", "outcome", "explanationCode", "explanation", "correctiveAction", "evidence"],
      field,
      invalidEvaluation,
    );
    const ruleId = identifier(
      raw.ruleId,
      `${field} ruleId`,
      MAX_IDENTIFIER_LENGTH,
      invalidEvaluation,
    );
    if (ruleIds.has(ruleId)) {
      return invalidEvaluation(`Policy evaluation report duplicates ruleId ${ruleId}.`);
    }
    ruleIds.add(ruleId);
    const ruleVersion = identifier(
      raw.ruleVersion,
      `${field} ruleVersion`,
      MAX_VERSION_LENGTH,
      invalidEvaluation,
    );
    if (raw.impact !== "WARNING" && raw.impact !== "BLOCKING") {
      return invalidEvaluation(`${field} impact is invalid.`);
    }
    return normalizeRuleEvaluation(
      {
        outcome: raw.outcome,
        explanationCode: raw.explanationCode,
        explanation: raw.explanation,
        correctiveAction: raw.correctiveAction,
        evidence: raw.evidence,
      },
      { ruleId, ruleVersion, impact: raw.impact, config: null },
    );
  });
  const report = deepFreeze({
    schemaVersion: "policy-evaluation-report.v1" as const,
    policyId: identifier(
      input.policyId,
      "Policy evaluation report policyId",
      MAX_IDENTIFIER_LENGTH,
      invalidEvaluation,
    ),
    policyVersion: identifier(
      input.policyVersion,
      "Policy evaluation report policyVersion",
      MAX_VERSION_LENGTH,
      invalidEvaluation,
    ),
    policyContentHash: input.policyContentHash,
    verdict,
    ruleResults: deepFreeze(ruleResults),
  });
  if (hash(reportPayload(report)) !== input.reportHash) {
    return invalidEvaluation(
      "Policy evaluation report reportHash does not match its canonical payload.",
    );
  }
  return deepFreeze({ ...report, reportHash: input.reportHash });
}
