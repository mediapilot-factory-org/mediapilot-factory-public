import { createHash } from "node:crypto";
import { technicalGateEvaluationMatchesTemplateV1 } from "../technical-gates/technical-gates.js";

import { DomainError } from "../errors.js";
import {
  rehydratePolicyEvaluationReportV1,
  type CanonicalJsonValue,
  type PolicyEvaluationReportV1,
  type PolicyEvaluationVerdict,
  type PolicyRuleImpact,
} from "../policy-engine/policy-engine.js";
import { rehydrateThumbnailSelectionV1, type ThumbnailSelectionV1 } from "../thumbnail/thumbnail-selection.js";

export const qualityControlGateKeysV1 = Object.freeze(["RIGHTS", "EDITORIAL", "TECHNICAL", "THUMBNAIL"] as const);
export const qualityControlReportVerdictsV1 = Object.freeze(["PASS", "WARNING", "FAIL"] as const);

export type QualityControlGateKeyV1 = (typeof qualityControlGateKeysV1)[number];
export type QualityControlReportVerdictV1 = (typeof qualityControlReportVerdictsV1)[number];
export type QualityControlEvidenceStatusV1 = "VALID" | "MISSING" | "INVALID";

export interface ProductionRunQualityControlBindingV1 {
  readonly productionRunId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly storyId: string;
  readonly formatType: "YOUTUBE_LONG";
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
}

export interface QualityControlFindingV1 {
  readonly gate: QualityControlGateKeyV1;
  readonly impact: PolicyRuleImpact;
  readonly result: "FAIL";
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly policyId: string | null;
  readonly policyVersion: string | null;
  readonly policyHash: string | null;
  readonly sourceReportHash: string | null;
  readonly causeCode: string;
  readonly cause: string;
  readonly correctiveAction: string;
}

export interface QualityControlPolicyGateV1 {
  readonly gate: "RIGHTS" | "EDITORIAL" | "TECHNICAL";
  readonly evidenceStatus: QualityControlEvidenceStatusV1;
  readonly verdict: QualityControlReportVerdictV1;
  readonly policyReports: readonly PolicyEvaluationReportV1[];
}

export interface QualityControlThumbnailGateV1 {
  readonly gate: "THUMBNAIL";
  readonly evidenceStatus: QualityControlEvidenceStatusV1;
  readonly verdict: QualityControlReportVerdictV1;
  readonly selection: ThumbnailSelectionV1 | null;
}

export interface QualityControlGateResultsV1 {
  readonly rights: QualityControlPolicyGateV1;
  readonly editorial: QualityControlPolicyGateV1;
  readonly technical: QualityControlPolicyGateV1;
  readonly thumbnail: QualityControlThumbnailGateV1;
}

export interface QualityControlReportV1 {
  readonly schemaVersion: "quality-control-report.v1";
  readonly reportVersion: "1.0.0";
  readonly reportId: string;
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly gates: QualityControlGateResultsV1;
  readonly findings: readonly QualityControlFindingV1[];
  readonly verdict: QualityControlReportVerdictV1;
  readonly reportHash: string;
}

export interface CreateQualityControlReportV1Input {
  readonly schemaVersion: "create-quality-control-report.v1";
  readonly productionRun: ProductionRunQualityControlBindingV1;
  readonly rights: readonly unknown[] | null;
  readonly editorial: unknown | null;
  readonly technical: unknown | null;
  readonly thumbnailSelection: unknown | null;
}

type Json = CanonicalJsonValue;
type JsonRecord = Record<string, Json>;
type PolicyGateKey = QualityControlPolicyGateV1["gate"];

const sha256Pattern = /^[0-9a-f]{64}$/u;
const compare = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
const fail = (message: string): never => { throw new DomainError("QUALITY_CONTROL_REPORT_INVALID", message); };

function canonical(value: Json): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : fail("QualityControlReport contains a non-finite number.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const recordValue = value as { readonly [key: string]: Json };
  return `{${Object.keys(recordValue).sort(compare).map((key) => `${JSON.stringify(key)}:${canonical(recordValue[key]!)}`).join(",")}}`;
}

const hash = (value: Json): string => createHash("sha256").update(canonical(value), "utf8").digest("hex");

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Copies enumerable JSON data properties without invoking caller accessors. */
function safeJson(value: unknown, field: string, ancestors = new WeakSet<object>()): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : fail(`${field} contains a non-finite number.`);
  if (typeof value !== "object") return fail(`${field} must contain JSON values only.`);
  if (ancestors.has(value)) return fail(`${field} must not contain a cycle.`);
  ancestors.add(value);
  try {
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string")) return fail(`${field} must not contain symbol properties.`);
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) return fail(`${field} must be a canonical array.`);
      const names = keys as string[];
      if (names.length !== value.length + 1 || !names.includes("length") || Array.from({ length: value.length }, (_, index) => String(index)).some((key) => !names.includes(key))) return fail(`${field} must be a dense canonical array.`);
      const copy: Json[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return fail(`${field}[${index}] must be an enumerable data item.`);
        copy.push(safeJson(descriptor.value, `${field}[${index}]`, ancestors));
      }
      return freeze(copy);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return fail(`${field} must be a plain object.`);
    const copy: JsonRecord = Object.create(null) as JsonRecord;
    for (const key of (keys as string[]).sort(compare)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return fail(`${field}.${key} must be an enumerable data property.`);
      Object.defineProperty(copy, key, { value: safeJson(descriptor.value, `${field}.${key}`, ancestors), enumerable: true, configurable: true, writable: true });
    }
    return freeze(copy);
  } finally {
    ancestors.delete(value);
  }
}

function record(value: Json, keys: readonly string[], field: string): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail(`${field} must be an object.`);
  const actual = Object.keys(value).sort(compare);
  const expected = [...keys].sort(compare);
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) return fail(`${field} properties are invalid.`);
  return value as JsonRecord;
}

function text(value: Json, field: string, maximum = 128): string {
  return typeof value === "string" && value.trim() !== "" && value === value.trim() && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value
    : fail(`${field} must be canonical bounded text.`);
}

function productionRunBinding(value: Json): ProductionRunQualityControlBindingV1 {
  const input = record(value, ["productionRunId", "workspaceId", "channelProfileId", "storyId", "formatType", "strategyVersionId", "templateVersionId"], "QualityControlReport ProductionRun binding");
  if (input.formatType !== "YOUTUBE_LONG") return fail("QualityControlReport ProductionRun formatType must be YOUTUBE_LONG.");
  return freeze({
    productionRunId: text(input.productionRunId!, "productionRunId"),
    workspaceId: text(input.workspaceId!, "workspaceId"),
    channelProfileId: text(input.channelProfileId!, "channelProfileId"),
    storyId: text(input.storyId!, "storyId"),
    formatType: "YOUTUBE_LONG" as const,
    strategyVersionId: text(input.strategyVersionId!, "strategyVersionId"),
    templateVersionId: text(input.templateVersionId!, "templateVersionId"),
  });
}

function jsonObject(value: CanonicalJsonValue): Readonly<Record<string, CanonicalJsonValue>> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Readonly<Record<string, CanonicalJsonValue>>
    : null;
}

function reportMatchesProductionRunScope(report: PolicyEvaluationReportV1, gate: PolicyGateKey, binding: ProductionRunQualityControlBindingV1): boolean {
  if (gate === "TECHNICAL" && !technicalGateEvaluationMatchesTemplateV1(report, binding.templateVersionId)) return false;
  return report.ruleResults.every((result) => {
    const evidence = jsonObject(result.evidence);
    if (evidence === null) return false;
    if (gate === "RIGHTS") {
      const requestedUse = jsonObject(evidence.requestedUse ?? null);
      return requestedUse !== null && requestedUse.workspaceId === binding.workspaceId && requestedUse.channelProfileId === binding.channelProfileId;
    }
    if (gate === "EDITORIAL") {
      const readiness = jsonObject(evidence.sourceReadiness ?? null);
      return readiness !== null && readiness.storyId === binding.storyId;
    }
    const observations = jsonObject(evidence.observations ?? null);
    return observations !== null && observations.workspaceId === binding.workspaceId;
  });
}

function expectedPolicyId(gate: PolicyGateKey): string {
  if (gate === "RIGHTS") return "mediapilot.rights-automation-eligibility";
  if (gate === "EDITORIAL") return "mediapilot.editorial-quality-gate";
  return "mediapilot.technical-master-gates";
}

function aggregateVerdicts(verdicts: readonly PolicyEvaluationVerdict[]): QualityControlReportVerdictV1 {
  if (verdicts.some((verdict) => verdict === "FAIL")) return "FAIL";
  if (verdicts.some((verdict) => verdict === "WARNING")) return "WARNING";
  return "PASS";
}

function unavailablePolicyGate(gate: PolicyGateKey, status: "MISSING" | "INVALID"): QualityControlPolicyGateV1 {
  return freeze({ gate, evidenceStatus: status, verdict: "FAIL" as const, policyReports: freeze([] as PolicyEvaluationReportV1[]) });
}

function policyGate(gate: PolicyGateKey, rawReports: Json | null, binding: ProductionRunQualityControlBindingV1, multiple: boolean): QualityControlPolicyGateV1 {
  if (rawReports === null) return unavailablePolicyGate(gate, "MISSING");
  const values = multiple ? rawReports : [rawReports];
  if (!Array.isArray(values)) return unavailablePolicyGate(gate, "INVALID");
  if (values.length === 0) return unavailablePolicyGate(gate, "MISSING");
  if ((!multiple && values.length !== 1) || values.length > 1_000) return unavailablePolicyGate(gate, "INVALID");
  try {
    const reports = values.map((value) => rehydratePolicyEvaluationReportV1(value));
    if (reports.some((report) => report.policyId !== expectedPolicyId(gate) || !reportMatchesProductionRunScope(report, gate, binding))) return unavailablePolicyGate(gate, "INVALID");
    const ordered = [...reports].sort((left, right) => compare(left.reportHash, right.reportHash));
    if (new Set(ordered.map((report) => report.reportHash)).size !== ordered.length) return unavailablePolicyGate(gate, "INVALID");
    return freeze({ gate, evidenceStatus: "VALID" as const, verdict: aggregateVerdicts(ordered.map((report) => report.verdict)), policyReports: freeze(ordered) });
  } catch {
    return unavailablePolicyGate(gate, "INVALID");
  }
}

function unavailableThumbnailGate(status: "MISSING" | "INVALID"): QualityControlThumbnailGateV1 {
  return freeze({ gate: "THUMBNAIL" as const, evidenceStatus: status, verdict: "FAIL" as const, selection: null });
}

function thumbnailGate(rawSelection: Json | null, binding: ProductionRunQualityControlBindingV1): QualityControlThumbnailGateV1 {
  if (rawSelection === null) return unavailableThumbnailGate("MISSING");
  try {
    const selection = rehydrateThumbnailSelectionV1(rawSelection);
    if (selection.workspaceId !== binding.workspaceId || selection.channelProfileId !== binding.channelProfileId) return unavailableThumbnailGate("INVALID");
    return freeze({ gate: "THUMBNAIL" as const, evidenceStatus: "VALID" as const, verdict: selection.policyReport.verdict, selection });
  } catch {
    return unavailableThumbnailGate("INVALID");
  }
}

function unavailableFinding(gate: QualityControlGateKeyV1, status: "MISSING" | "INVALID"): QualityControlFindingV1 {
  const name = gate.toLowerCase();
  const missing = status === "MISSING";
  return freeze({
    gate,
    impact: "BLOCKING" as const,
    result: "FAIL" as const,
    ruleId: `qc.required-${name}-result`,
    ruleVersion: "1.0.0",
    policyId: null,
    policyVersion: null,
    policyHash: null,
    sourceReportHash: null,
    causeCode: missing ? `QC_REQUIRED_${gate}_RESULT_MISSING` : `QC_${gate}_RESULT_INVALID`,
    cause: missing ? `The required ${name} gate result is missing.` : `The supplied ${name} gate result is invalid or belongs to a different ProductionRun scope.`,
    correctiveAction: missing ? `Provide the required ${name} gate result and create the QC report again.` : `Replace the ${name} gate result with an untampered authority for this ProductionRun scope.`,
  });
}

function policyFindings(gate: QualityControlPolicyGateV1): readonly QualityControlFindingV1[] {
  if (gate.evidenceStatus !== "VALID") return freeze([unavailableFinding(gate.gate, gate.evidenceStatus)]);
  return freeze(gate.policyReports.flatMap((report) => report.ruleResults.filter((result) => result.outcome === "FAIL").map((result) => freeze({
    gate: gate.gate,
    impact: result.impact,
    result: "FAIL" as const,
    ruleId: result.ruleId,
    ruleVersion: result.ruleVersion,
    policyId: report.policyId,
    policyVersion: report.policyVersion,
    policyHash: report.policyContentHash,
    sourceReportHash: report.reportHash,
    causeCode: result.explanationCode,
    cause: result.explanation,
    correctiveAction: result.correctiveAction ?? fail("An upstream FAIL result must retain a corrective action."),
  }))));
}

function thumbnailFindings(gate: QualityControlThumbnailGateV1): readonly QualityControlFindingV1[] {
  if (gate.evidenceStatus !== "VALID" || gate.selection === null) return freeze([unavailableFinding("THUMBNAIL", gate.evidenceStatus as "MISSING" | "INVALID")]);
  const report = gate.selection.policyReport;
  return freeze(report.ruleResults.filter((result) => result.outcome === "FAIL").map((result) => freeze({
    gate: "THUMBNAIL" as const,
    impact: result.impact,
    result: "FAIL" as const,
    ruleId: result.ruleId,
    ruleVersion: result.ruleVersion,
    policyId: report.policyId,
    policyVersion: report.policyVersion,
    policyHash: report.policyContentHash,
    sourceReportHash: report.reportHash,
    causeCode: result.explanationCode,
    cause: result.explanation,
    correctiveAction: result.correctiveAction ?? fail("An upstream FAIL result must retain a corrective action."),
  })));
}

function derivedFindings(gates: QualityControlGateResultsV1): readonly QualityControlFindingV1[] {
  return freeze([
    ...policyFindings(gates.rights),
    ...policyFindings(gates.editorial),
    ...policyFindings(gates.technical),
    ...thumbnailFindings(gates.thumbnail),
  ]);
}

function reportPayload(value: Omit<QualityControlReportV1, "reportId" | "reportHash">): Json {
  return {
    schemaVersion: value.schemaVersion,
    reportVersion: value.reportVersion,
    productionRun: value.productionRun as unknown as Json,
    gates: value.gates as unknown as Json,
    findings: value.findings as unknown as Json,
    verdict: value.verdict,
  };
}

function buildReport(binding: ProductionRunQualityControlBindingV1, gates: QualityControlGateResultsV1): QualityControlReportV1 {
  const findings = derivedFindings(gates);
  const verdict = aggregateVerdicts([gates.rights.verdict, gates.editorial.verdict, gates.technical.verdict, gates.thumbnail.verdict]);
  const report = freeze({ schemaVersion: "quality-control-report.v1" as const, reportVersion: "1.0.0" as const, productionRun: binding, gates, findings, verdict });
  const reportHash = hash(reportPayload(report));
  return freeze({ ...report, reportId: `quality-control-report.v1:${reportHash}`, reportHash });
}

export function createQualityControlReportV1(value: CreateQualityControlReportV1Input): QualityControlReportV1 {
  const root = record(safeJson(value, "QualityControlReport creation input"), ["schemaVersion", "productionRun", "rights", "editorial", "technical", "thumbnailSelection"], "QualityControlReport creation input");
  if (root.schemaVersion !== "create-quality-control-report.v1") return fail("QualityControlReport creation schemaVersion is invalid.");
  const binding = productionRunBinding(root.productionRun!);
  const gates = freeze({
    rights: policyGate("RIGHTS", root.rights ?? null, binding, true),
    editorial: policyGate("EDITORIAL", root.editorial ?? null, binding, false),
    technical: policyGate("TECHNICAL", root.technical ?? null, binding, false),
    thumbnail: thumbnailGate(root.thumbnailSelection ?? null, binding),
  });
  return buildReport(binding, gates);
}

function storedPolicyGate(value: Json, gate: PolicyGateKey, binding: ProductionRunQualityControlBindingV1, multiple: boolean): QualityControlPolicyGateV1 {
  const raw = record(value, ["gate", "evidenceStatus", "verdict", "policyReports"], `QualityControlReport ${gate} gate`);
  if (raw.gate !== gate || (raw.evidenceStatus !== "VALID" && raw.evidenceStatus !== "MISSING" && raw.evidenceStatus !== "INVALID") || !Array.isArray(raw.policyReports)) return fail(`QualityControlReport ${gate} gate is invalid.`);
  let expected: QualityControlPolicyGateV1;
  if (raw.evidenceStatus === "VALID") {
    expected = policyGate(gate, multiple ? raw.policyReports : raw.policyReports[0] ?? null, binding, multiple);
    if (expected.evidenceStatus !== "VALID") return fail(`QualityControlReport ${gate} authority is invalid.`);
  } else {
    if (raw.policyReports.length !== 0) return fail(`QualityControlReport ${gate} unavailable gate must not retain unverified reports.`);
    expected = unavailablePolicyGate(gate, raw.evidenceStatus);
  }
  if (canonical(raw) !== canonical(expected as unknown as Json)) return fail(`QualityControlReport ${gate} gate diverges from its authorities.`);
  return expected;
}

function storedThumbnailGate(value: Json, binding: ProductionRunQualityControlBindingV1): QualityControlThumbnailGateV1 {
  const raw = record(value, ["gate", "evidenceStatus", "verdict", "selection"], "QualityControlReport THUMBNAIL gate");
  if (raw.gate !== "THUMBNAIL" || (raw.evidenceStatus !== "VALID" && raw.evidenceStatus !== "MISSING" && raw.evidenceStatus !== "INVALID")) return fail("QualityControlReport THUMBNAIL gate is invalid.");
  let expected: QualityControlThumbnailGateV1;
  if (raw.evidenceStatus === "VALID") {
    expected = thumbnailGate(raw.selection ?? null, binding);
    if (expected.evidenceStatus !== "VALID") return fail("QualityControlReport THUMBNAIL authority is invalid.");
  } else {
    if (raw.selection !== null) return fail("QualityControlReport unavailable THUMBNAIL gate must not retain an unverified selection.");
    expected = unavailableThumbnailGate(raw.evidenceStatus);
  }
  if (canonical(raw) !== canonical(expected as unknown as Json)) return fail("QualityControlReport THUMBNAIL gate diverges from its authority.");
  return expected;
}

/** Rehydrates a persisted report, verifies every retained upstream authority, and recomputes all derived QC data. */
export function rehydrateQualityControlReportV1(value: unknown): QualityControlReportV1 {
  const root = record(safeJson(value, "QualityControlReport"), ["schemaVersion", "reportVersion", "reportId", "productionRun", "gates", "findings", "verdict", "reportHash"], "QualityControlReport");
  if (root.schemaVersion !== "quality-control-report.v1" || root.reportVersion !== "1.0.0") return fail("QualityControlReport version is invalid.");
  const binding = productionRunBinding(root.productionRun!);
  const rawGates = record(root.gates!, ["rights", "editorial", "technical", "thumbnail"], "QualityControlReport gates");
  const gates = freeze({
    rights: storedPolicyGate(rawGates.rights!, "RIGHTS", binding, true),
    editorial: storedPolicyGate(rawGates.editorial!, "EDITORIAL", binding, false),
    technical: storedPolicyGate(rawGates.technical!, "TECHNICAL", binding, false),
    thumbnail: storedThumbnailGate(rawGates.thumbnail!, binding),
  });
  const expected = buildReport(binding, gates);
  if (canonical(root.findings!) !== canonical(expected.findings as unknown as Json) || root.verdict !== expected.verdict) return fail("QualityControlReport findings or verdict diverge from its gates.");
  if (typeof root.reportHash !== "string" || !sha256Pattern.test(root.reportHash) || root.reportHash !== expected.reportHash || root.reportId !== expected.reportId) return fail("QualityControlReport identity or hash is invalid.");
  if (canonical(root) !== canonical(expected as unknown as Json)) return fail("QualityControlReport canonical content diverges.");
  return expected;
}

/** Rejects replay or use of a report against any different immutable ProductionRun scope. */
export function assertQualityControlReportMatchesProductionRunV1(value: unknown, productionRun: ProductionRunQualityControlBindingV1): QualityControlReportV1 {
  const report = rehydrateQualityControlReportV1(value);
  const expected = productionRunBinding(safeJson(productionRun, "Expected ProductionRun binding"));
  if (canonical(report.productionRun as unknown as Json) !== canonical(expected as unknown as Json)) return fail("QualityControlReport is bound to a different ProductionRun.");
  return report;
}
