import { createQualityControlReportV1, thumbnailTemplateV1_0_0, type QualityControlReportV1 } from "../src/index.js";
import {
  editorialGateReport,
  qualityControlInput as currentQualityControlInput,
  rightsGateReport,
  technicalGateReport,
  thumbnailSelection,
} from "./quality-control-fixture.js";

export interface QualityControlCorpusCaseV1 {
  readonly id: "PASS" | "FAIL_RIGHTS" | "FAIL_EDITORIAL" | "FAIL_TECHNICAL" | "FAIL_THUMBNAIL" | "MISSING_REQUIRED" | "WARNING_EDITORIAL";
  readonly report: QualityControlReportV1;
  readonly reportFile: "qc-report-pass.v1.json" | "qc-report-fail.v1.json" | "qc-report-warning.v1.json" | null;
}

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// Archived reports replay their original template; general QC fixtures keep the current revision.
function qualityControlInput(overrides: NonNullable<Parameters<typeof currentQualityControlInput>[0]> = {}) {
  return currentQualityControlInput({ thumbnailSelection: thumbnailSelection(thumbnailTemplateV1_0_0), ...overrides });
}

export function qualityControlCorpusCasesV1(): readonly QualityControlCorpusCaseV1[] {
  const tamperedThumbnail = json(thumbnailSelection(thumbnailTemplateV1_0_0)) as { selectionHash: string };
  tamperedThumbnail.selectionHash = "0".repeat(64);
  return Object.freeze([
    { id: "PASS", report: createQualityControlReportV1(qualityControlInput()), reportFile: "qc-report-pass.v1.json" },
    { id: "FAIL_RIGHTS", report: createQualityControlReportV1(qualityControlInput({ rights: [rightsGateReport("FAIL")] })), reportFile: null },
    { id: "FAIL_EDITORIAL", report: createQualityControlReportV1(qualityControlInput({ editorial: editorialGateReport("FAIL") })), reportFile: null },
    { id: "FAIL_TECHNICAL", report: createQualityControlReportV1(qualityControlInput({ technical: technicalGateReport("FAIL") })), reportFile: "qc-report-fail.v1.json" },
    { id: "FAIL_THUMBNAIL", report: createQualityControlReportV1(qualityControlInput({ thumbnailSelection: tamperedThumbnail })), reportFile: null },
    { id: "MISSING_REQUIRED", report: createQualityControlReportV1(qualityControlInput({ technical: null })), reportFile: null },
    { id: "WARNING_EDITORIAL", report: createQualityControlReportV1(qualityControlInput({ editorial: editorialGateReport("WARNING") })), reportFile: "qc-report-warning.v1.json" },
  ]);
}
