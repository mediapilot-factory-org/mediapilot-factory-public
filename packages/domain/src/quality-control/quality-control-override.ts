import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";
import {
  evaluatePolicyV1,
  publishPolicyVersionV1,
  rehydratePolicyEvaluationReportV1,
  type CanonicalJsonValue,
  type PolicyEvaluationReportV1,
  type PolicyRuleEvaluatorV1,
} from "../policy-engine/policy-engine.js";
import {
  assertQualityControlReportMatchesProductionRunV1,
  type ProductionRunQualityControlBindingV1,
  type QualityControlReportV1,
  type QualityControlReportVerdictV1,
} from "./quality-control-report.js";

export const qualityControlOverridePermissionsV1 = Object.freeze([
  "QUALITY_CONTROL_OVERRIDE_CREATE",
] as const);

export type QualityControlOverridePermissionV1 =
  (typeof qualityControlOverridePermissionsV1)[number];

export const qualityControlOverrideDecisionsV1 = Object.freeze([
  "AUTHORIZE_EXCEPTION",
] as const);

export type QualityControlOverrideDecisionV1 =
  (typeof qualityControlOverrideDecisionsV1)[number];

export interface QualityControlOverrideAuditV1 {
  readonly actorType: "USER";
  readonly actorId: string;
  readonly action: "QUALITY_CONTROL_OVERRIDE_AUTHORIZED";
  readonly resourceType: "QUALITY_CONTROL_REPORT";
  readonly resourceId: string;
  readonly occurredAt: string;
}

export interface QualityControlOverrideV1 {
  readonly schemaVersion: "quality-control-override.v1";
  readonly overrideVersion: "1.0.0";
  readonly overrideId: string;
  readonly overrideHash: string;
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly qcReportId: string;
  readonly qcReportHash: string;
  readonly originalQcVerdict: "FAIL";
  readonly operatorId: string;
  readonly authorizationEvidence: PolicyEvaluationReportV1;
  readonly justification: string;
  readonly decision: "AUTHORIZE_EXCEPTION";
  readonly audit: QualityControlOverrideAuditV1;
}

export interface EvaluateQualityControlOverrideAuthorizationV1Input {
  readonly schemaVersion: "evaluate-quality-control-override-authorization.v1";
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly qcReport: unknown;
  readonly operatorId: string;
  readonly evaluatedAt: string;
  readonly explicitPermissions: readonly string[];
}

export interface CreateQualityControlOverrideV1Input {
  readonly schemaVersion: "create-quality-control-override.v1";
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly qcReport: unknown;
  readonly operatorId: string;
  readonly authorizationEvidence: unknown;
  readonly justification: string;
  readonly decidedAt: string;
}

export type QualityControlPlanningDecisionV1 = "PLANIFIABLE" | "NOT_PLANIFIABLE";
export type QualityControlPlanningBasisV1 =
  | "QC_PASS"
  | "VALID_CONTROLLED_OVERRIDE"
  | "QC_WARNING"
  | "QC_FAIL_OVERRIDE_REQUIRED";

export interface QualityControlPlanningAuthorizationV1 {
  readonly schemaVersion: "quality-control-planning-authorization.v1";
  readonly authorizationVersion: "1.0.0";
  readonly authorizationId: string;
  readonly authorizationHash: string;
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly qcReportId: string;
  readonly qcReportHash: string;
  readonly qcVerdict: QualityControlReportVerdictV1;
  readonly decision: QualityControlPlanningDecisionV1;
  readonly basis: QualityControlPlanningBasisV1;
  readonly overrideId: string | null;
  readonly overrideHash: string | null;
  readonly explanationCode:
    | "QUALITY_CONTROL_PASS"
    | "QUALITY_CONTROL_OVERRIDE_VALID"
    | "QUALITY_CONTROL_WARNING_NOT_PLANIFIABLE"
    | "QUALITY_CONTROL_FAIL_OVERRIDE_REQUIRED";
  readonly explanation: string;
}

export interface EvaluateQualityControlPlanningAuthorizationV1Input {
  readonly schemaVersion: "evaluate-quality-control-planning-authorization.v1";
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly qcReport: unknown;
  readonly override: unknown | null;
}

type Json = CanonicalJsonValue;
type JsonRecord = Record<string, Json>;
type Invalid = (message: string) => never;

interface AuthorizationPolicyInputV1 {
  readonly operatorId: string;
  readonly evaluatedAt: string;
  readonly explicitPermissions: readonly string[];
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly qcReportId: string;
  readonly qcReportHash: string;
  readonly qcVerdict: QualityControlReportVerdictV1;
}

const requiredPermission: QualityControlOverridePermissionV1 =
  "QUALITY_CONTROL_OVERRIDE_CREATE";
const sha256Pattern = /^[0-9a-f]{64}$/u;
const permissionPattern = /^[A-Z][A-Z0-9_:-]{0,127}$/u;
const compare = (left: string, right: string): -1 | 0 | 1 =>
  left < right ? -1 : left > right ? 1 : 0;

function invalid(message: string): never {
  throw new DomainError("QUALITY_CONTROL_OVERRIDE_INVALID", message);
}

function canonical(value: Json): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? JSON.stringify(value)
      : invalid("QualityControlOverride contains a non-finite number.");
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  const recordValue = value as { readonly [key: string]: Json };
  return `{${Object.keys(recordValue)
    .sort(compare)
    .map((key) => `${JSON.stringify(key)}:${canonical(recordValue[key]!)}`)
    .join(",")}}`;
}

function hash(value: Json): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Copies enumerable JSON data properties without invoking caller accessors. */
function safeJson(
  value: unknown,
  field: string,
  fail: Invalid = invalid,
  ancestors = new WeakSet<object>(),
): Json {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? value
      : fail(`${field} contains a non-finite number.`);
  }
  if (typeof value !== "object") {
    return fail(`${field} must contain JSON values only.`);
  }
  if (ancestors.has(value)) return fail(`${field} must not contain a cycle.`);
  ancestors.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string")) {
      return fail(`${field} must not contain symbol properties.`);
    }
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        return fail(`${field} must be a canonical array.`);
      }
      const names = keys as string[];
      if (
        names.length !== value.length + 1 ||
        !names.includes("length") ||
        Array.from({ length: value.length }, (_, index) => String(index)).some(
          (key) => !names.includes(key),
        )
      ) {
        return fail(`${field} must be a dense canonical array.`);
      }
      const copy: Json[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (
          descriptor === undefined ||
          !("value" in descriptor) ||
          !descriptor.enumerable
        ) {
          return fail(`${field}[${index}] must be an enumerable data item.`);
        }
        copy.push(safeJson(descriptor.value, `${field}[${index}]`, fail, ancestors));
      }
      return freeze(copy);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return fail(`${field} must be a plain object.`);
    }
    const copy: JsonRecord = Object.create(null) as JsonRecord;
    for (const key of (keys as string[]).sort(compare)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable
      ) {
        return fail(`${field}.${key} must be an enumerable data property.`);
      }
      Object.defineProperty(copy, key, {
        value: safeJson(descriptor.value, `${field}.${key}`, fail, ancestors),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return freeze(copy);
  } finally {
    ancestors.delete(value);
  }
}

function record(value: Json, keys: readonly string[], field: string): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return invalid(`${field} must be an object.`);
  }
  const actual = Object.keys(value).sort(compare);
  const expected = [...keys].sort(compare);
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    return invalid(`${field} properties are invalid.`);
  }
  return value as JsonRecord;
}

function text(value: Json, field: string, maximum = 128): string {
  return typeof value === "string" &&
    value.trim() !== "" &&
    value === value.trim() &&
    value.length <= maximum &&
    !/\p{Cc}/u.test(value)
    ? value
    : invalid(`${field} must be canonical bounded text without control characters.`);
}

function instant(value: Json, field: string): string {
  if (typeof value !== "string") return invalid(`${field} must be an instant.`);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    return invalid(`${field} must be a canonical UTC instant.`);
  }
  return value;
}

function justification(value: Json): string {
  return text(value, "QualityControlOverride justification", 2_048);
}

function permissionList(value: Json): readonly string[] {
  if (!Array.isArray(value) || value.length > 128) {
    return invalid("Explicit permissions must be a bounded array.");
  }
  const permissions = value.map((candidate) => {
    if (typeof candidate !== "string" || !permissionPattern.test(candidate)) {
      return invalid(
        "Each explicit permission must be a canonical permission identifier; wildcards are forbidden.",
      );
    }
    return candidate;
  });
  if (new Set(permissions).size !== permissions.length) {
    return invalid("Explicit permissions must not contain duplicates.");
  }
  return freeze([...permissions].sort(compare));
}

export const officialQualityControlOverrideAuthorizationPolicyV1 =
  publishPolicyVersionV1({
    schemaVersion: "policy-version.v1",
    policyId: "mediapilot.quality-control-override-authorization",
    policyVersion: "1.0.0",
    status: "PUBLISHED",
    rules: [
      {
        ruleId: "quality-control.override.explicit-permission",
        ruleVersion: "1.0.0",
        impact: "BLOCKING",
        config: { requiredPermission },
      },
    ],
  });

function authorizationEvidencePayload(
  input: AuthorizationPolicyInputV1,
  granted: boolean,
): Json {
  return {
    evaluatedAt: input.evaluatedAt,
    operatorId: input.operatorId,
    permission: requiredPermission,
    granted,
    productionRun: input.productionRun as unknown as Json,
    qcReportId: input.qcReportId,
    qcReportHash: input.qcReportHash,
    qcVerdict: input.qcVerdict,
  };
}

const authorizationEvaluatorV1: PolicyRuleEvaluatorV1<AuthorizationPolicyInputV1> =
  freeze({
    ruleId: "quality-control.override.explicit-permission",
    ruleVersion: "1.0.0",
    evaluate: ({ input, config }) => {
      const policyConfig = record(
        safeJson(config, "QualityControlOverride authorization policy config"),
        ["requiredPermission"],
        "QualityControlOverride authorization policy config",
      );
      if (policyConfig.requiredPermission !== requiredPermission) {
        return invalid("QualityControlOverride authorization policy permission is invalid.");
      }
      const granted = input.explicitPermissions.includes(requiredPermission);
      return {
        outcome: granted ? "PASS" : "FAIL",
        explanationCode: granted
          ? "QUALITY_CONTROL_OVERRIDE_PERMISSION_GRANTED"
          : "QUALITY_CONTROL_OVERRIDE_PERMISSION_REQUIRED",
        explanation: granted
          ? "The operator held the exact controlled-override permission for this ProductionRun and QC report at decision time."
          : "The operator did not hold the exact controlled-override permission for this ProductionRun and QC report at decision time.",
        correctiveAction: granted
          ? null
          : "Obtain an explicit QUALITY_CONTROL_OVERRIDE_CREATE permission for this exact ProductionRun and QC report.",
        evidence: authorizationEvidencePayload(input, granted),
      };
    },
  });

export function evaluateQualityControlOverrideAuthorizationV1(
  value: EvaluateQualityControlOverrideAuthorizationV1Input,
): PolicyEvaluationReportV1 {
  const root = record(
    safeJson(value, "QualityControlOverride authorization request"),
    [
      "schemaVersion",
      "productionRun",
      "qcReport",
      "operatorId",
      "evaluatedAt",
      "explicitPermissions",
    ],
    "QualityControlOverride authorization request",
  );
  if (
    root.schemaVersion !==
    "evaluate-quality-control-override-authorization.v1"
  ) {
    return invalid("QualityControlOverride authorization schemaVersion is invalid.");
  }
  const report = assertQualityControlReportMatchesProductionRunV1(
    root.qcReport,
    root.productionRun as unknown as ProductionRunQualityControlBindingV1,
  );
  const input = freeze({
    operatorId: text(root.operatorId!, "QualityControlOverride operatorId"),
    evaluatedAt: instant(
      root.evaluatedAt!,
      "QualityControlOverride authorization evaluatedAt",
    ),
    explicitPermissions: permissionList(root.explicitPermissions!),
    productionRun: report.productionRun,
    qcReportId: report.reportId,
    qcReportHash: report.reportHash,
    qcVerdict: report.verdict,
  });
  return evaluatePolicyV1({
    policy: officialQualityControlOverrideAuthorizationPolicyV1,
    input,
    evaluators: [authorizationEvaluatorV1],
  });
}

function assertAuthorizationEvidence(
  value: Json,
  report: QualityControlReportV1,
  operatorId: string,
  decidedAt: string,
): PolicyEvaluationReportV1 {
  let authorization: PolicyEvaluationReportV1;
  try {
    authorization = rehydratePolicyEvaluationReportV1(value);
  } catch {
    return invalid("QualityControlOverride authorization evidence is invalid.");
  }
  const policy = officialQualityControlOverrideAuthorizationPolicyV1;
  if (
    authorization.policyId !== policy.policyId ||
    authorization.policyVersion !== policy.policyVersion ||
    authorization.policyContentHash !== policy.contentHash ||
    authorization.verdict !== "PASS" ||
    authorization.ruleResults.length !== 1
  ) {
    return invalid(
      "QualityControlOverride requires a PASS from the exact published authorization policy.",
    );
  }
  const rule = authorization.ruleResults[0]!;
  if (
    rule.ruleId !== "quality-control.override.explicit-permission" ||
    rule.ruleVersion !== "1.0.0" ||
    rule.impact !== "BLOCKING" ||
    rule.outcome !== "PASS" ||
    rule.explanationCode !== "QUALITY_CONTROL_OVERRIDE_PERMISSION_GRANTED"
  ) {
    return invalid("QualityControlOverride authorization rule result is invalid.");
  }
  const expected = authorizationEvidencePayload(
    {
      operatorId,
      evaluatedAt: decidedAt,
      explicitPermissions: [requiredPermission],
      productionRun: report.productionRun,
      qcReportId: report.reportId,
      qcReportHash: report.reportHash,
      qcVerdict: report.verdict,
    },
    true,
  );
  if (canonical(rule.evidence) !== canonical(expected)) {
    return invalid(
      "QualityControlOverride authorization evidence is bound to a different operator, time, ProductionRun, or QC report.",
    );
  }
  return authorization;
}

function overridePayload(
  value: Omit<QualityControlOverrideV1, "overrideId" | "overrideHash">,
): Json {
  return {
    schemaVersion: value.schemaVersion,
    overrideVersion: value.overrideVersion,
    productionRun: value.productionRun as unknown as Json,
    qcReportId: value.qcReportId,
    qcReportHash: value.qcReportHash,
    originalQcVerdict: value.originalQcVerdict,
    operatorId: value.operatorId,
    authorizationEvidence: value.authorizationEvidence as unknown as Json,
    justification: value.justification,
    decision: value.decision,
    audit: value.audit as unknown as Json,
  };
}

function buildOverride(
  report: QualityControlReportV1,
  operatorId: string,
  authorizationEvidence: PolicyEvaluationReportV1,
  reason: string,
  decidedAt: string,
): QualityControlOverrideV1 {
  const base = freeze({
    schemaVersion: "quality-control-override.v1" as const,
    overrideVersion: "1.0.0" as const,
    productionRun: report.productionRun,
    qcReportId: report.reportId,
    qcReportHash: report.reportHash,
    originalQcVerdict: "FAIL" as const,
    operatorId,
    authorizationEvidence,
    justification: reason,
    decision: "AUTHORIZE_EXCEPTION" as const,
    audit: freeze({
      actorType: "USER" as const,
      actorId: operatorId,
      action: "QUALITY_CONTROL_OVERRIDE_AUTHORIZED" as const,
      resourceType: "QUALITY_CONTROL_REPORT" as const,
      resourceId: report.reportId,
      occurredAt: decidedAt,
    }),
  });
  const overrideHash = hash(overridePayload(base));
  return freeze({
    ...base,
    overrideId: `quality-control-override.v1:${overrideHash}`,
    overrideHash,
  });
}

export function createQualityControlOverrideV1(
  value: CreateQualityControlOverrideV1Input,
): QualityControlOverrideV1 {
  const root = record(
    safeJson(value, "QualityControlOverride creation input"),
    [
      "schemaVersion",
      "productionRun",
      "qcReport",
      "operatorId",
      "authorizationEvidence",
      "justification",
      "decidedAt",
    ],
    "QualityControlOverride creation input",
  );
  if (root.schemaVersion !== "create-quality-control-override.v1") {
    return invalid("QualityControlOverride creation schemaVersion is invalid.");
  }
  const report = assertQualityControlReportMatchesProductionRunV1(
    root.qcReport,
    root.productionRun as unknown as ProductionRunQualityControlBindingV1,
  );
  if (report.verdict !== "FAIL") {
    return invalid("Only an authoritative QC FAIL report is eligible for override.");
  }
  const operatorId = text(root.operatorId!, "QualityControlOverride operatorId");
  const decidedAt = instant(root.decidedAt!, "QualityControlOverride decidedAt");
  const reason = justification(root.justification!);
  const authorizationEvidence = assertAuthorizationEvidence(
    root.authorizationEvidence!,
    report,
    operatorId,
    decidedAt,
  );
  return buildOverride(
    report,
    operatorId,
    authorizationEvidence,
    reason,
    decidedAt,
  );
}

/** Revalidates the stored override against the separate immutable QC authority. */
export function rehydrateQualityControlOverrideV1(
  value: unknown,
  qcReport: unknown,
): QualityControlOverrideV1 {
  const root = record(
    safeJson(value, "QualityControlOverride"),
    [
      "schemaVersion",
      "overrideVersion",
      "overrideId",
      "overrideHash",
      "productionRun",
      "qcReportId",
      "qcReportHash",
      "originalQcVerdict",
      "operatorId",
      "authorizationEvidence",
      "justification",
      "decision",
      "audit",
    ],
    "QualityControlOverride",
  );
  if (
    root.schemaVersion !== "quality-control-override.v1" ||
    root.overrideVersion !== "1.0.0"
  ) {
    return invalid("QualityControlOverride version is invalid.");
  }
  const report = assertQualityControlReportMatchesProductionRunV1(
    qcReport,
    root.productionRun as unknown as ProductionRunQualityControlBindingV1,
  );
  if (report.verdict !== "FAIL") {
    return invalid("Stored QualityControlOverride does not reference a QC FAIL.");
  }
  if (
    root.qcReportId !== report.reportId ||
    root.qcReportHash !== report.reportHash ||
    root.originalQcVerdict !== report.verdict
  ) {
    return invalid("QualityControlOverride QC binding is invalid.");
  }
  const operatorId = text(root.operatorId!, "QualityControlOverride operatorId");
  const audit = record(
    root.audit!,
    [
      "actorType",
      "actorId",
      "action",
      "resourceType",
      "resourceId",
      "occurredAt",
    ],
    "QualityControlOverride audit",
  );
  const decidedAt = instant(
    audit.occurredAt!,
    "QualityControlOverride audit occurredAt",
  );
  const authorizationEvidence = assertAuthorizationEvidence(
    root.authorizationEvidence!,
    report,
    operatorId,
    decidedAt,
  );
  const expected = buildOverride(
    report,
    operatorId,
    authorizationEvidence,
    justification(root.justification!),
    decidedAt,
  );
  if (
    typeof root.overrideHash !== "string" ||
    !sha256Pattern.test(root.overrideHash) ||
    canonical(root) !== canonical(expected as unknown as Json)
  ) {
    return invalid("QualityControlOverride content, identity, or hash is invalid.");
  }
  return expected;
}

function planningPayload(
  value: Omit<
    QualityControlPlanningAuthorizationV1,
    "authorizationId" | "authorizationHash"
  >,
): Json {
  return {
    schemaVersion: value.schemaVersion,
    authorizationVersion: value.authorizationVersion,
    productionRun: value.productionRun as unknown as Json,
    qcReportId: value.qcReportId,
    qcReportHash: value.qcReportHash,
    qcVerdict: value.qcVerdict,
    decision: value.decision,
    basis: value.basis,
    overrideId: value.overrideId,
    overrideHash: value.overrideHash,
    explanationCode: value.explanationCode,
    explanation: value.explanation,
  };
}

function buildPlanningAuthorization(
  report: QualityControlReportV1,
  override: QualityControlOverrideV1 | null,
): QualityControlPlanningAuthorizationV1 {
  let decision: QualityControlPlanningDecisionV1;
  let basis: QualityControlPlanningBasisV1;
  let explanationCode: QualityControlPlanningAuthorizationV1["explanationCode"];
  let explanation: string;
  if (report.verdict === "PASS") {
    decision = "PLANIFIABLE";
    basis = "QC_PASS";
    explanationCode = "QUALITY_CONTROL_PASS";
    explanation = "The authoritative QC verdict is PASS.";
  } else if (report.verdict === "WARNING") {
    decision = "NOT_PLANIFIABLE";
    basis = "QC_WARNING";
    explanationCode = "QUALITY_CONTROL_WARNING_NOT_PLANIFIABLE";
    explanation = "A QC WARNING is not eligible for a controlled override.";
  } else if (override !== null) {
    decision = "PLANIFIABLE";
    basis = "VALID_CONTROLLED_OVERRIDE";
    explanationCode = "QUALITY_CONTROL_OVERRIDE_VALID";
    explanation =
      "The QC FAIL has a valid operator-authorized override bound to this exact ProductionRun and report.";
  } else {
    decision = "NOT_PLANIFIABLE";
    basis = "QC_FAIL_OVERRIDE_REQUIRED";
    explanationCode = "QUALITY_CONTROL_FAIL_OVERRIDE_REQUIRED";
    explanation = "The QC verdict is FAIL and no valid controlled override was supplied.";
  }
  const base = freeze({
    schemaVersion: "quality-control-planning-authorization.v1" as const,
    authorizationVersion: "1.0.0" as const,
    productionRun: report.productionRun,
    qcReportId: report.reportId,
    qcReportHash: report.reportHash,
    qcVerdict: report.verdict,
    decision,
    basis,
    overrideId: override?.overrideId ?? null,
    overrideHash: override?.overrideHash ?? null,
    explanationCode,
    explanation,
  });
  const authorizationHash = hash(planningPayload(base));
  return freeze({
    ...base,
    authorizationId: `quality-control-planning-authorization.v1:${authorizationHash}`,
    authorizationHash,
  });
}

/** Produces a later-consumable contract only; it does not schedule or publish. */
export function evaluateQualityControlPlanningAuthorizationV1(
  value: EvaluateQualityControlPlanningAuthorizationV1Input,
): QualityControlPlanningAuthorizationV1 {
  const root = record(
    safeJson(value, "QualityControl planning authorization input"),
    ["schemaVersion", "productionRun", "qcReport", "override"],
    "QualityControl planning authorization input",
  );
  if (
    root.schemaVersion !==
    "evaluate-quality-control-planning-authorization.v1"
  ) {
    return invalid("QualityControl planning authorization schemaVersion is invalid.");
  }
  const report = assertQualityControlReportMatchesProductionRunV1(
    root.qcReport,
    root.productionRun as unknown as ProductionRunQualityControlBindingV1,
  );
  const override =
    root.override === null
      ? null
      : rehydrateQualityControlOverrideV1(root.override, report);
  return buildPlanningAuthorization(report, override);
}
