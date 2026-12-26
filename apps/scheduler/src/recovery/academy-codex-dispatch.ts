import { isDeepStrictEqual } from "node:util";
import type { CodexCloudDispatchClaim, CodexCloudDispatchFence, CodexCloudDispatchScope, PostgresCodexCloudDispatchRepository } from "@mediapilot/db";

interface QuotaWindow {
  readonly usedPercent: number;
  readonly windowDurationMins: number | null;
  readonly resetsAt: number | null;
}

export interface AcademyDispatchApproval {
  readonly scope: CodexCloudDispatchScope;
  readonly environment: "TEST";
  readonly ownerAuthorized: true;
  readonly coreJournalVerified: true;
  readonly previousBatchClosed: true;
  readonly coreFence: CodexCloudDispatchFence;
  readonly expiresAt: number;
  readonly accountId: string;
  readonly authMode: "chatgpt" | null;
  readonly paidFallbackAllowed: false;
  readonly quotaObservedAt: number | null;
  readonly rateLimits: {
    readonly primary: QuotaWindow | null;
    readonly secondary: QuotaWindow | null;
    readonly credits: { readonly hasCredits: boolean; readonly unlimited: boolean } | null;
  } | null;
}

/** Scheduler-side port for the existing authenticated control plane. The
 * deployment supplies its adapter. Approval must come from Core's current
 * journal and mission lock and a fresh account/rateLimits/read on the same
 * authenticated account that runs the turn. It is scoped to one attempt.
 * Start confirms the lock, active attempt and quota at the provider boundary,
 * uses the durable dispatch ID as the submission identity, and returns after
 * acknowledgement. It refuses to start when it cannot rule out a previous
 * submission. Reconcile only rereads that identity and hands off existing
 * evidence. The independent attestor owns signed receipts and artifact access.
 * Both methods honor cancellation, never admit workflows, and forbid paid fallback. */
export interface AuthenticatedAcademyDispatchController {
  nextApprovedDispatch(signal: AbortSignal): Promise<AcademyDispatchApproval | null>;
  startClaimedDispatch(claim: CodexCloudDispatchClaim, approval: AcademyDispatchApproval, signal: AbortSignal): Promise<void>;
  reconcileClaimedDispatch(claim: CodexCloudDispatchClaim, approval: AcademyDispatchApproval, signal: AbortSignal): Promise<void>;
}

// Do not create a new turn after the provider reports an exhausted included quota window.
// No additional OWNER-imposed 85% usage fence: provider availability remains authoritative.
const maximumIncludedQuotaUsedPercent = 100;
const maximumQuotaAgeMs = 30_000;
const weeklyWindowMins = 7 * 24 * 60;
const fenceIdentifier = /^[a-zA-Z0-9._:-]{1,128}$/u;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function assertApproved(approval: AcademyDispatchApproval, repositorySha: string): void {
  const now = Date.now();
  const {scope, coreFence} = approval;
  if (approval.environment !== "TEST" || approval.ownerAuthorized !== true || approval.coreJournalVerified !== true ||
      approval.previousBatchClosed !== true || typeof approval.accountId !== "string" ||
      !fenceIdentifier.test(approval.accountId) || !coreFence ||
      typeof coreFence.lockId !== "string" || !fenceIdentifier.test(coreFence.lockId) ||
      typeof coreFence.revision !== "string" || !fenceIdentifier.test(coreFence.revision) ||
      !Number.isSafeInteger(coreFence.expiresAt) || coreFence.expiresAt <= now ||
      !Number.isSafeInteger(approval.expiresAt) || approval.expiresAt <= now || approval.expiresAt > coreFence.expiresAt ||
      !scope || ![scope.dispatchId, scope.workspaceId, scope.workflowRunId, scope.attemptId].every(id => uuid.test(id)) ||
      !/^codex-vps:[a-zA-Z0-9._:-]{1,128}$/u.test(scope.executorId) || !/^[a-f0-9]{64}$/u.test(scope.challengeSha256) ||
      scope.repositorySha !== repositorySha) {
    throw new Error("ACADEMY_DISPATCH_ACCESS_DENIED");
  }
}

function assertIncludedQuota(approval: AcademyDispatchApproval): void {
  const now = Date.now();
  const {rateLimits, quotaObservedAt} = approval;
  const windows = [rateLimits?.primary, rateLimits?.secondary].filter(window => window != null);
  if (approval.authMode !== "chatgpt" || approval.paidFallbackAllowed !== false ||
      quotaObservedAt === null || !Number.isSafeInteger(quotaObservedAt) || quotaObservedAt > now || now - quotaObservedAt > maximumQuotaAgeMs ||
      rateLimits?.credits?.hasCredits !== false || rateLimits.credits.unlimited !== false ||
      !windows.some(window => window.windowDurationMins === weeklyWindowMins) || windows.some(window =>
        !Number.isFinite(window.usedPercent) || window.usedPercent < 0 || window.usedPercent >= maximumIncludedQuotaUsedPercent ||
        window.resetsAt === null || !Number.isSafeInteger(window.resetsAt) || window.resetsAt * 1000 <= now)) {
    throw new Error("ACADEMY_DISPATCH_INCLUDED_QUOTA_UNAVAILABLE");
  }
}

export function createAcademyCodexDispatchIteration(input: {
  readonly repository: Pick<PostgresCodexCloudDispatchRepository, "claimNext" | "findActiveClaim">;
  readonly controller: AuthenticatedAcademyDispatchController;
  readonly repositorySha: string;
}): (signal: AbortSignal) => Promise<void> {
  return async signal => {
    signal.throwIfAborted();
    const approval = await input.controller.nextApprovedDispatch(signal);
    if (!approval) return;
    signal.throwIfAborted();
    assertApproved(approval, input.repositorySha);

    const previous = await input.repository.findActiveClaim(approval.scope);
    signal.throwIfAborted();
    assertApproved(approval, input.repositorySha);
    if (previous) {
      await input.controller.reconcileClaimedDispatch(previous, approval, signal);
      return;
    }

    assertIncludedQuota(approval);
    const acquired = await input.repository.claimNext(approval.scope, approval.coreFence);
    if (!acquired) return;
    const active = await input.repository.findActiveClaim(approval.scope);
    signal.throwIfAborted();
    assertApproved(approval, input.repositorySha);
    assertIncludedQuota(approval);
    if (active?.claimId === acquired.claimId && isDeepStrictEqual(active.coreFence, approval.coreFence)) {
      await input.controller.startClaimedDispatch(active, approval, signal);
    }
  };
}
