export {
  canonicalJson,
  canonicalJsonSha256,
} from "./canonical-json.js";

export {
  evaluateGoldenScore,
  measureGoldenQuality,
} from "./evaluate-golden-score.js";

export type {
  GoldenDimensionScoreV1,
  GoldenQualityMeasurementInputV1,
  GoldenQualityMeasurementResultV1,
  GoldenScoreInputV1,
  GoldenScoreResultV1,
} from "./evaluate-golden-score.js";

export {
  evaluateGoldenPreflight,
  evaluateGoldenSourcePreflight,
  loadGoldenStoryFixtures,
  validateGoldenStoryFixtures,
} from "./golden-story-fixtures.js";

export type {
  GoldenPreflightResultV1,
  GoldenStoryFixtureBundleV1,
  GoldenStoryFixtureV1,
} from "./golden-story-fixtures.js";

export {
  loadGoldenManifestBundle,
  validateGoldenManifestBundle,
} from "./golden-manifests.js";

export type {
  EditorialReferenceProfilesV1,
  EditorialScorePolicyV1,
  GoldenCorpusCaseV1,
  GoldenCorpusV1,
  GoldenDecision,
  GoldenExecution,
  GoldenManifestBundleV1,
} from "./golden-manifests.js";

export const goldenEvaluatorVersion = 1 as const;
export {
  buildEditorialQualityMeasurementV1,
} from "./build-editorial-quality-measurement.js";

export type {
  BuildEditorialQualityMeasurementV1Input,
} from "./build-editorial-quality-measurement.js";
export {
  buildEditorialSourceReadinessV1,
} from "./build-editorial-source-readiness.js";

export type {
  BuildEditorialSourceReadinessV1Input,
} from "./build-editorial-source-readiness.js";
export {
  buildGoldenCorpusReport,
  renderGoldenCorpusReportMarkdown,
} from "./golden-report.js";

export type {
  BuildGoldenCorpusReportInput,
  GoldenCaseReportV1,
  GoldenCorpusReportV1,
  GoldenReportMode,
} from "./golden-report.js";
export {
  auditScriptOutput,
} from "./audit-script-output.js";

export type {
  ScriptOutputAuditInputV1,
  ScriptOutputAuditResultV1,
} from "./audit-script-output.js";
export {
  GoldenFactIdentityMappingError,
  resolveGoldenFactIdentityScopeV1,
} from "./golden-fact-identity-scope.js";

export type {
  GoldenFactIdentityMappingErrorCodeV1,
  GoldenFactIdentityMappingV1,
  GoldenFactIdentityScopeV1,
  GoldenFactIdentitySpaceV1,
  ResolveGoldenFactIdentityScopeInputV1,
} from "./golden-fact-identity-scope.js";

export {
  buildGoldenFactAuditEvidenceV1,
  goldenFactAuditEvidenceLimit,
} from "./golden-fact-audit-evidence.js";

export type {
  GoldenFactAuditEvidenceV1,
} from "./golden-fact-audit-evidence.js";
export {
  evaluateGeneratedGoldenCase,
} from "./evaluate-golden-case.js";

export type {
  EvaluateGeneratedGoldenCaseInputV1,
  GeneratedGoldenCaseEvaluationV1,
} from "./evaluate-golden-case.js";
export {
  runOfflineGoldenEvaluation,
  writeGoldenCorpusReport,
} from "./run-offline-golden-evaluation.js";
export {
  applyGoldenReviewGates,
  deriveGoldenReviewReasons,
} from "./golden-review-gates.js";

export type {
  GoldenReviewGateResultV1,
} from "./golden-review-gates.js";
export {
  loadGoldenLiveConfig,
} from "./golden-live-config.js";

export type {
  GoldenLiveConfigV1,
  GoldenLiveProviderV1,
} from "./golden-live-config.js";

export {
  buildGoldenLiveEvidence,
} from "./golden-live-evidence.js";

export type {
  GoldenApprovalRecommendation,
  GoldenLiveCaseEvidenceV1,
  GoldenLiveEvidenceV1,
} from "./golden-live-evidence.js";

export {
  createGoldenLiveUuid,
} from "./golden-live-identity.js";

export type {
  GoldenLiveIdentityKind,
} from "./golden-live-identity.js";

export {
  buildGoldenLiveSeedPlan,
} from "./golden-live-seed-plan.js";

export type {
  GoldenLiveSeedCaseV1,
  GoldenLiveSeedOptionsV1,
  GoldenLiveSeedPlanV1,
} from "./golden-live-seed-plan.js";

export {
  persistGoldenLiveSeedPlan,
} from "./persist-golden-live-seed.js";

export type {
  GoldenLiveSeedPersistenceDependenciesV1,
  PersistedGoldenLiveCaseV1,
  PersistedGoldenLiveSeedV1,
} from "./persist-golden-live-seed.js";

export {
  readGoldenLiveUsageEvidence,
} from "./read-golden-live-usage.js";

export type {
  GoldenGeneratedScriptReferenceV1,
  GoldenGeneratedUsageEvidenceV1,
} from "./read-golden-live-usage.js";

export {
  buildGoldenLiveDimensionScores,
} from "./build-golden-live-dimensions.js";

export type {
  BuildGoldenLiveDimensionsInputV1,
} from "./build-golden-live-dimensions.js";

export {
  MaterializeProductionEditorialGoldenEvaluation,
} from "./materialize-production-editorial-golden-evaluation.js";
