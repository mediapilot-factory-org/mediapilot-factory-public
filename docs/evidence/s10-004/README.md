# S10-004 technical-gates corpus

This durable, replayable corpus stores canonical `TechnicalGateObservationsV1` inputs and expected S10 verdicts. `packages/domain/tests/s10-004-technical-gates-corpus.test.ts` verifies the exact inventory, SHA-256 checksums, strict observation rehydration, deterministic rule ordering, and expected outcomes.

It contains no media bytes and does not replace the retained S9 physical evidence. It binds the S10 policy evaluation to the immutable S6/S9 observation contracts.
