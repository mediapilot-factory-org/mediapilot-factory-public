# S9-002 segment cache evidence

This directory is the deterministic, replayable evidence corpus for the immutable content-addressed segment cache.

- `canonical-identity.json` retains one canonical identity input and the exact Domain result.
- `cache-scenarios.json` maps miss, hit, both partial-pair recoveries, two-producer concurrency with real `CREATED`/`ALREADY_EXISTS`, divergent-producer refusal, and uncertain-write reconciliation to their executable Application tests.
- `manifest-adversarial.json` enumerates the canonical self-hashed manifest and media-byte forgeries that must fail as `SEGMENT_CACHE_OBJECT_DIVERGENT` / `PERMANENT`.
- `SHA256SUMS` covers every other file in this directory. The evidence test enforces both the exact inventory and every checksum.

Regenerate and replay from the repository root:

```bash
pnpm --filter @mediapilot/domain build
node scripts/generate-s9-002-evidence.mjs
pnpm --filter @mediapilot/application test
```

The executable proofs are `packages/domain/tests/segment-cache-identity.test.ts`, `packages/application/tests/segment-cache.test.ts`, `packages/application/tests/segment-cache-review.test.ts`, and `packages/application/tests/s9-002-evidence.test.ts`. They prove one render for overlapping calls on one instance, canonical winner reuse across two producers, no overwrite, coherent partial recovery followed by a renderer-free hit, divergent partial refusal, forged manifest/media refusal, and HEAD reconciliation after an uncertain write.
