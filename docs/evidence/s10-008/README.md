# S10-008 controlled-override corpus

This bounded corpus proves that a QC override is a separate immutable decision,
never a QC mutation. The reference override is bound to one complete ProductionRun,
one QC report id and hash, one operator, one canonical justification, and a PASS
report from the published S10-001 authorization policy.

The only accepted permission is `QUALITY_CONTROL_OVERRIDE_CREATE`. Workspace
roles, wildcards, global grants, and
fallback authorization do not imply it. The authorization report captures the
exact operator, scope, QC identity, permission, and decision instant.

The QC report remains in
`docs/evidence/s10-007/qc-report-fail.v1.json`; S10-008 references its immutable
id/hash instead of duplicating or rewriting it. Rehydration requires that separate
authority and revalidates its complete S10-007 history.

Replay with:

```bash
pnpm --filter @mediapilot/domain evidence:s10-008
```

Regenerate the committed references only when intentionally updating S10-008:

```bash
pnpm --filter @mediapilot/domain evidence:s10-008:generate
```
