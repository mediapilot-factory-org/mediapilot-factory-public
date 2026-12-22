import { createPublicKey } from "node:crypto";
import {
  academyPilotWorkflowV1,
  AttestedSpecialistStepHandler,
  CodexCloudAttestationVerifier,
  type SpecialistExecutor,
  type SpecialistStepAuthority,
} from "@mediapilot/application";
import { PostgresSpecialistStepAuthority, PostgresCodexCloudAcademyAuthority, PostgresCodexCloudSpecialistExecutor,
  PostgresAcademyExamRepository, PostgresCodexAcademyTransactionAuthority } from "@mediapilot/db";
import {
  StepJobHandlerRegistry,
  type StepJobHandlerRegistration,
} from "../bullmq/bullmq-pre-s11-step-worker.js";
import { assertCompletePreS11StepHandlerRegistry } from "../bullmq/pre-s11-production-step-handler-registry.js";

export interface CandidateAcademyPilotRuntimeInput {
  readonly pool: ConstructorParameters<typeof PostgresSpecialistStepAuthority>[0];
  /** A qualified trusted implementation is required at composition, not a
   * prompt, caller assertion, or model's own claim of authority. */
  readonly authority: SpecialistStepAuthority;
  readonly executor: SpecialistExecutor;
  readonly examAuthority?: SpecialistStepAuthority;
  readonly privateUpload?: StepJobHandlerRegistration;
}

/** Compose exact M0 registrations into the existing worker registry.
 * The server may opt in only with the separately qualified authority.
 * Neither construction nor resolution invokes a provider or queues a job.
 */
export function createCandidateAcademyPilotStepRegistry(
  production: readonly StepJobHandlerRegistration[],
  input: CandidateAcademyPilotRuntimeInput,
): StepJobHandlerRegistry {
  // Retain the full strict production allowlist; never replace or relax it.
  assertCompletePreS11StepHandlerRegistry(production);
  if(input.privateUpload && (input.privateUpload.jobType!=="platform.upload" ||
      input.privateUpload.stepKey!=="platform.upload" || typeof input.privateUpload.handler?.execute!=="function")) {
    throw new Error("ACADEMY_PRIVATE_UPLOAD_REGISTRATION_INVALID");
  }
  const academy: readonly StepJobHandlerRegistration[] =
    academyPilotWorkflowV1.graph.steps.map(step => {
      const pilot = new AttestedSpecialistStepHandler(
        new PostgresSpecialistStepAuthority(input.pool,input.authority,step.key),
        input.executor,
      );
      const exam = input.examAuthority && new AttestedSpecialistStepHandler(input.examAuthority,input.executor);
      return Object.freeze({jobType:step.key,stepKey:step.key,handler:exam ? {
        execute: (job: Parameters<typeof pilot.execute>[0]) =>
          job.stepRun.inputRef?.schemaVersion === "academy-exam-step-input.v1" ? exam.execute(job) : pilot.execute(job),
      } : pilot});
    });
  return new StepJobHandlerRegistry([...production,...(input.privateUpload?[input.privateUpload]:[]),...academy]);
}

/** Explicit qualification composition using the common worker and signed
 * Codex Cloud authority. The trust key and reference SHA must come from the
 * private operator configuration. Construction does not activate LIVE. */
export function createCodexCloudAcademyPilotStepRegistry(
  production: readonly StepJobHandlerRegistration[],
  input: {
    readonly pool: ConstructorParameters<typeof PostgresCodexCloudSpecialistExecutor>[0];
    readonly publicKey: string;
    readonly repositorySha: string;
    readonly vpsPublicKey?: string;
    readonly includeExamHandlers?: boolean;
    readonly requireObservedVpsTurn?: boolean;
    readonly privateUpload?: StepJobHandlerRegistration;
  },
) {
  const verifier = new CodexCloudAttestationVerifier(input.publicKey,input.repositorySha);
  const authority = new PostgresCodexCloudAcademyAuthority(input.pool,verifier);
  const executor = new PostgresCodexCloudSpecialistExecutor(input.pool,verifier,input.repositorySha);
  const examAuthority = new PostgresAcademyExamRepository(input.pool,verifier);
  if (!input.vpsPublicKey) {
    return {registry:createCandidateAcademyPilotStepRegistry(production,{pool:input.pool,authority,executor,...(input.includeExamHandlers===false?{}:{examAuthority}),
      ...(input.privateUpload?{privateUpload:input.privateUpload}:{})}),authority,examAuthority};
  }
  if (createPublicKey(input.publicKey).export({format:"der",type:"spki"}).equals(
    createPublicKey(input.vpsPublicKey).export({format:"der",type:"spki"}))) {
    throw new Error("CODEX_PROVIDER_KEYS_MUST_BE_DISTINCT");
  }
  const vpsVerifier=new CodexCloudAttestationVerifier(input.vpsPublicKey,input.repositorySha,"codex-vps");
  const vpsAuthority=new PostgresCodexCloudAcademyAuthority(input.pool,vpsVerifier);
  const vpsExecutor=new PostgresCodexCloudSpecialistExecutor(input.pool,vpsVerifier,input.repositorySha,undefined,
    {requireObservedVpsTurn:input.requireObservedVpsTurn===true});
  const vpsExamAuthority=new PostgresAcademyExamRepository(input.pool,vpsVerifier);
  const routeAuthority=(cloud:SpecialistStepAuthority,vps:SpecialistStepAuthority):SpecialistStepAuthority=>({
    resolve: input => typeof input.stepRun.inputRef?.executorId==="string" &&
      input.stepRun.inputRef.executorId.startsWith("codex-vps:") ? vps.resolve(input) : cloud.resolve(input),
    verify: (binding,receipt) => vpsVerifier.acceptsExecutor(binding.executorId)
      ? vps.verify(binding,receipt) : cloud.verify(binding,receipt),
  });
  const routedExecutor:SpecialistExecutor={
    execute:(binding,signal)=>vpsVerifier.acceptsExecutor(binding.executorId)
      ? vpsExecutor.execute(binding,signal):executor.execute(binding,signal),
  };
  const registry=createCandidateAcademyPilotStepRegistry(production,{
    pool:input.pool,authority:routeAuthority(authority,vpsAuthority),executor:routedExecutor,
    ...(input.includeExamHandlers===false?{}:{examAuthority:routeAuthority(examAuthority,vpsExamAuthority)}),
    ...(input.privateUpload?{privateUpload:input.privateUpload}:{}),
  });
  return {registry,authority,examAuthority,vpsAuthority,vpsExamAuthority,
    transactionAuthority:new PostgresCodexAcademyTransactionAuthority(authority,vpsAuthority)};
}
