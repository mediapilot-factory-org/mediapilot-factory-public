# S9-009 crash/retry evidence R2

The corpus is generated from deterministic structured results emitted by the actual S9-009 unit and pinned-runtime smoke harnesses. The pipeline is `matrix -> raw scenario fragment -> hashed raw-result ledger -> scenario proof -> computed identity and durable aggregates`. Generation fails on a missing, stale, foreign, re-labelled, or hash-mismatched result. Historical S9-007/S9-008 evidence is read-only reference material and never substitutes for an S9-009 execution result.

Run `pnpm --filter @mediapilot/domain evidence:s9-009`; Docker-direct pinned FFmpeg/ffprobe is mandatory for the five real-media scenarios.
