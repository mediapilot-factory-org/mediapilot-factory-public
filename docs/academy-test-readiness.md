# Academy TEST dispatch readiness

## Runtime contract

The normal Scheduler entry point supports an explicitly selected `ACADEMY_TEST` scope for authenticated dispatch. The default scope is `PRODUCTION`, whose configuration, startup gate, provider checks, workers and admission checks continue to apply.

The Academy scope uses the existing dispatch poll and trusted deployment module. PostgreSQL must identify itself as the configured TEST database and contain the exact existing Academy migration ledger. Redis is checked using a read-only connection. The runtime verifies the Codex Unix connection and the attestor independently. The scope does not construct production consumers, publish StepJobs, recover exams or scan historical Academy batches. It can dispatch only requests already prepared by an authenticated admission and an active attempt under the existing qualified module's authority. Processing new Academy StepJobs and completing the full Academy workflow independently require separately scoped worker and progression qualification.

`GET /ready` and `GET /ready/academy` report the Academy TEST scope with individual dependency states. `GET /ready/production` returns HTTP 503 in this scope. Production monitoring continues to use `GET /ready` in the production scope. Readiness is checked before activation and before each dispatch iteration. A dependency failure prevents an invocation. The established dispatch module remains responsible for validating the current lock, admission, exact attempt, account identity, included quota, durable deduplication and reconciliation.

The deployment module retains `createAcademyDispatchIteration(context)`. It must additionally implement these read-only interfaces for Academy TEST:

```ts
checkCodexReadiness(signal: AbortSignal): Promise<void>;
signAttestorReadiness(challenge: AcademyAttestorReadinessChallenge, signal: AbortSignal): Promise<string>;
```

The first interface checks the provisioned ChatGPT identity through the qualified Unix transport without sending a model turn. The second calls the independent attestor under its separately controlled service identity, verifies authenticated access to artifacts and returns a base64 Ed25519 signature on the exact UTF-8 bytes of `JSON.stringify(challenge)`. The schema is `academy-attestor-readiness.v1`, with `environment: "TEST"`, the exact repository revision and a fresh 32-byte hexadecimal nonce. The Scheduler validates the signature against the existing VPS verification key. A missing probe, unsupported module, timeout, invalid signature or replay keeps readiness negative. Readiness signatures are never execution receipts and must never be written to Academy admission or execution records.

## Controlled deployment procedure

1. Build the candidate from the reviewed public revision with the pinned Node and pnpm versions. Keep the existing Scheduler image and configuration available for rollback.
2. Verify the TEST database name, exact Academy ledger and dedicated Redis network through read-only checks. The module must be configured for TEST with an explicit authorized workspace and fixed admission cutoff excluding all historical cases and examinations. Maintain the existing separate public trust roots and the exact repository revision for admissions.
3. Configure the existing Scheduler service with `MEDIAPILOT_SCHEDULER_SCOPE=ACADEMY_TEST`, `MEDIAPILOT_ACADEMY_RUNTIME_ENABLED=true`, `MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED=true`, `MEDIAPILOT_ACADEMY_TEST_DATABASE` equal to the exact TEST database name, and the existing `DATABASE_URL`, `REDIS_URL`, public trust keys and absolute trusted module path. Disable the S11 private workflow, S12 private test and direct image/video inspection flags in this scope. Keep the private module and all secrets in the approved TEST environment.
4. Wire the module's two readiness interfaces to the authenticated Unix proxy and separately qualified attestor, respecting the existing service identity and mount namespace. The Scheduler receives the existing public key only. Complete normal-service attestor qualification before allowing readiness to succeed.
5. Start only the normal Scheduler entry point in TEST. Check `/ready`, `/ready/academy` and `/ready/production`. Validate dependency failures, including a refused attestor signature and missing module probes. Use fresh synthetic fixtures for positive/negative dispatch tests and do not submit any external turn during qualification. Check the durable journal before and after the checks to establish that no unapproved request was started.
6. Do not apply an arbitrary 85% OWNER usage fence. Allow eligible included ChatGPT quota at 85%–99% as long as the authenticated provider reports a fresh, valid, unexhausted window and continues to allow ordinary usage. Refuse exhausted (100%), expired, invalid or ambiguous quota, and prohibit paid fallback. A successful readiness response does not constitute dispatch permission. Validate the existing authorization and replay fences, including expired and wrong-scope admissions.
7. Roll back by stopping the TEST candidate and restoring the previous validated Scheduler image/configuration. Use the existing immutable migrations; this change adds none. Do not copy TEST data to LIVE or modify activation of the LIVE service.

## Evidence boundary

Unit tests exercise configuration isolation, exact ledger verification, independent signature and replay refusal, dependency availability, sequential dispatch and the existing approval/quota fence using synthetic inputs. Qualification of the real private attestor and authorized active-attempt lifecycle must be recorded in the private TEST evidence store. This repository contains no operational identities, credentials, or deployment evidence from private environments.
