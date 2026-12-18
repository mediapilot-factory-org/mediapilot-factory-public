# S8-007 Render Plan validation evidence

This directory contains the immutable, JSON-serialised proof pack for the
three official S8-007 scenarios:

- `01-multi-slot-pass`: an original plus complete derivative, two
  RightsDecision snapshots, two selected slots, and two Usage Ledger entries;
- `02-template-only-pass`: TEMPLATE_ONLY with no Asset or Ledger evidence;
- `03-invalid-fail`: a deliberately contradictory plan that produces several
  stable FAIL findings.

Every scenario has a `*.freeze.json` input and a `*.report.json` validation
output. `manifest.json` binds their expected verdicts, identities, content
hashes, summaries, and ordered finding codes. `SHA256SUMS` covers every file
in this directory except itself.

`packages/domain/tests/render-plan-validation-evidence.test.ts` is the
automated verifier. It reads the committed files, checks every SHA-256 digest,
rehydrates the two valid freezes and all reports, reruns the validator, and
compares the published verdicts, findings, and hashes with the manifest. The
pack is deterministic and does not use providers, a renderer, an ambient clock,
or randomness.
