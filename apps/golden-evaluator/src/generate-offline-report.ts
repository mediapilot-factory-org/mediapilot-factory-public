import {
  runOfflineGoldenEvaluation,
  writeGoldenCorpusReport,
} from "./run-offline-golden-evaluation.js";

const report =
  await runOfflineGoldenEvaluation();

await writeGoldenCorpusReport(
  report,
  new URL("../reports/", import.meta.url),
);

console.log(
  JSON.stringify({
    mode: report.mode,
    total: report.summary.total,
    generated: report.summary.generated,
    blocked: report.summary.blocked,
    pass: report.summary.pass,
    review: report.summary.review,
    fail: report.summary.fail,
    expectedMatched:
      report.summary.expectedMatched,
    editorialThresholdReached:
      report.summary.editorialThresholdReached,
  }),
);