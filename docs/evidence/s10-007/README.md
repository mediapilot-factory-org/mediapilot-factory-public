# S10-007 quality-control report corpus

This bounded corpus replays the authoritative S10 aggregation of rights,
editorial, technical, and thumbnail-selection results for one exact immutable
ProductionRun scope. The reports retain the complete upstream policy reports or
thumbnail proof, including policy versions, policy hashes, rule versions,
explanations, corrective actions, and source report hashes.

The global rule is fail-closed and deterministic: any missing or invalid required
gate, or any gate verdict FAIL, produces FAIL; otherwise any WARNING produces
WARNING; otherwise the result is PASS. A WARNING can therefore never mask a FAIL.

Replay with:

```bash
pnpm --filter @mediapilot/domain evidence:s10-007
```

Regenerate the committed references only when intentionally updating the S10-007
contract:

```bash
pnpm --filter @mediapilot/domain evidence:s10-007:generate
```
