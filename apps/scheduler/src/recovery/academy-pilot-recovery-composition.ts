import { RecoverAcademyPilotProgression, type RecoverPreS11DagProgressionResult } from "@mediapilot/application";
import { PostgresAcademyPilotProgressionRepository, type AcademyPilotTransactionAuthority, type PostgresAcademyExamRepository } from "@mediapilot/db";
import {
  PreS11DagProgressionRecoveryRunner,
  type PreS11DagProgressionRecoveryExecutor,
  type PreS11DagProgressionRecoveryRunnerOptions,
} from "./pre-s11-dag-progression-recovery-runner.js";

type AcademyOptions = NonNullable<PreS11DagProgressionRecoveryRunnerOptions["academy"]>;
type ExamProgression = Pick<PostgresAcademyExamRepository,"listProgressable"|"progress">;

/** Recover the three durable admission streams within the existing scheduler
 * iteration. A discovery failure in one stream cannot prevent the others. */
export function createCollectiveAcademyRecoveryExecutor(input: {
  readonly pilot: PreS11DagProgressionRecoveryExecutor;
  readonly cloudExams: ExamProgression;
  readonly vpsExams: ExamProgression;
  readonly onSourceError: (source: "M0"|"codex-cloud"|"codex-vps",error: unknown)=>void;
}): PreS11DagProgressionRecoveryExecutor {
  async function recoverExams(repository: ExamProgression,batchSize:number):Promise<RecoverPreS11DagProgressionResult> {
    const candidates=await repository.listProgressable(batchSize);
    if(candidates.length>batchSize||new Set(candidates.map(candidate=>candidate.requestId)).size!==candidates.length) {
      throw new Error("ACADEMY_EXAM_RECOVERY_CANDIDATES_INVALID");
    }
    let queuedJobCount=0,terminalizedCount=0;
    const failures: {workflowRunId:string;error:unknown}[]=[];
    for(const request of candidates) {
      try {
        const decision=await repository.progress(request);
        if(decision.status==="QUEUED")queuedJobCount++;
        else if(decision.status==="GRADED")terminalizedCount++;
      }catch(error){failures.push({workflowRunId:request.requestId,error});}
    }
    return {selectedCount:candidates.length,progressedCount:queuedJobCount+terminalizedCount,queuedJobCount,terminalizedCount,failures};
  }
  return {async execute({batchSize}) {
    if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>100)throw new Error("ACADEMY_RECOVERY_BATCH_SIZE_INVALID");
    const operations=[
      {source:"M0" as const,run:()=>input.pilot.execute({batchSize})},
      {source:"codex-cloud" as const,run:()=>recoverExams(input.cloudExams,batchSize)},
      {source:"codex-vps" as const,run:()=>recoverExams(input.vpsExams,batchSize)},
    ];
    const results=[];
    for(const operation of operations) {
      try {results.push(await operation.run());}catch(error){input.onSourceError(operation.source,error);}
    }
    return {selectedCount:results.reduce((n,r)=>n+r.selectedCount,0),progressedCount:results.reduce((n,r)=>n+r.progressedCount,0),
      queuedJobCount:results.reduce((n,r)=>n+r.queuedJobCount,0),terminalizedCount:results.reduce((n,r)=>n+r.terminalizedCount,0),
      failures:results.flatMap(r=>r.failures)};
  }};
}

/** Qualification composition using the SAME permanent recovery runner and
 * the existing PostgreSQL transaction. No provider, loop or Redis publisher
 * is constructed here. The production server cannot call this until the
 * admission/runtime authorities are qualified and B5a activation is authorized. */
export function createCandidateAcademyPilotRecoveryRunner(
  production: PreS11DagProgressionRecoveryExecutor,
  options: Omit<PreS11DagProgressionRecoveryRunnerOptions, "academy">,
  input: {
    readonly pool: ConstructorParameters<typeof PostgresAcademyPilotProgressionRepository>[0];
    readonly authority: AcademyPilotTransactionAuthority;
    readonly academy: Omit<AcademyOptions, "executor">;
  },
): PreS11DagProgressionRecoveryRunner {
  if (!Number.isSafeInteger(input.academy.batchSize) ||
      input.academy.batchSize < 1 || input.academy.batchSize > 100) {
    throw new Error("ACADEMY_M0_RECOVERY_BATCH_SIZE_INVALID");
  }
  return new PreS11DagProgressionRecoveryRunner(production, {
    ...options,
    academy: {
      ...input.academy,
      executor: new RecoverAcademyPilotProgression(
        new PostgresAcademyPilotProgressionRepository(input.pool, input.authority),
      ),
    },
  });
}
