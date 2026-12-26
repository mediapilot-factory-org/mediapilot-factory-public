# Academy TEST dispatch readiness

## Runtime contract

The normal Scheduler entry point supports an explicitly selected `ACADEMY_TEST` scope for authenticated dispatch. The default scope is `PRODUCTION`, whose configuration, startup gate, provider checks, workers and admission checks continue to apply.

The Academy scope uses the existing dispatch poll and trusted deployment module. PostgreSQL must identify itself as the configured TEST database and contain the exact existing Academy migration ledger. Redis is checked using a read-only connection. The runtime verifies the authenticated Codex Unix connection. The Academy TEST decision keeps independent result attestation and quality review at delivery. The scope does not construct production consumers, publish StepJobs, recover exams or scan historical Academy batches. It can dispatch only requests already prepared by an authenticated admission and an active attempt under the existing qualified module's authority. Processing new Academy StepJobs and completing the full Academy workflow independently require separately scoped worker and progression qualification.

`GET /ready` and `GET /ready/academy` report the Academy TEST scope with individual dependency states. `GET /ready/production` returns HTTP 503 in this scope. Production monitoring continues to use `GET /ready` in the production scope. Readiness is checked before activation and before each dispatch iteration. A dependency failure prevents an invocation. The established dispatch module remains responsible for validating the current lock, admission, exact attempt, account identity, included quota, durable deduplication and reconciliation.

The deployment module retains `createAcademyDispatchIteration(context)` and supplies a read-only `checkCodexReadiness(signal)` probe. The probe checks the provisioned ChatGPT identity over Unix without submitting a turn.

Dispatch readiness only describes the ability to process already authorized requests. The existing worker still requires execution evidence signed for the exact attempt and verifies the artifact before completion. Independent quality review is required before delivery.

## Controlled deployment procedure

1. Build the candidate from the reviewed public revision with the pinned Node and pnpm versions. Keep the existing Scheduler image and configuration available for rollback.
2. Verify the TEST database name, exact Academy ledger and dedicated Redis network through read-only checks. The module must be configured for TEST with an explicit authorized workspace and fixed admission cutoff excluding all historical cases and examinations. Maintain the existing separate public trust roots and the exact repository revision for admissions.
3. Configure the existing Scheduler service with `MEDIAPILOT_SCHEDULER_SCOPE=ACADEMY_TEST`, `MEDIAPILOT_ACADEMY_RUNTIME_ENABLED=true`, `MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED=true`, `MEDIAPILOT_ACADEMY_TEST_DATABASE` equal to the exact TEST database name, and the existing `DATABASE_URL`, `REDIS_URL`, public trust keys and absolute trusted module path. Disable the S11 private workflow, S12 private test and direct image/video inspection flags in this scope. Keep the private module and all secrets in the approved TEST environment.
4. Wire the Codex readiness probe to the authenticated Unix proxy under the existing service identity and mount namespace. Keep the existing public trust roots for admission and result verification.
5. Start only the normal Scheduler entry point in TEST. Check `/ready`, `/ready/academy` and `/ready/production`. Validate dependency failures, including loss of Codex identity or a missing module probe. Use fresh synthetic fixtures for positive/negative dispatch tests and do not submit any external turn during qualification. Check the durable journal before and after the checks to establish that no unapproved request was started.
6. Allow eligible included ChatGPT quota below exhaustion when the authenticated provider reports a fresh, valid, unexhausted window and continues to allow ordinary usage. Refuse exhausted (100%), expired, invalid or ambiguous quota, and prohibit paid fallback. A successful readiness response does not constitute dispatch permission. Validate the existing authorization and replay fences, including expired and wrong-scope admissions.
7. Roll back by stopping the TEST candidate and restoring the previous validated Scheduler image/configuration. Use the existing immutable migrations; this change adds none. Do not copy TEST data to LIVE or modify activation of the LIVE service.

## Evidence boundary

Unit tests exercise configuration isolation, exact ledger verification, dependency availability, sequential dispatch and the existing approval/quota fence using synthetic inputs. Qualification of independent result verification and the authorized active-attempt lifecycle must be recorded in the private TEST evidence store. This repository contains no operational identities, credentials, or deployment evidence from private environments.
