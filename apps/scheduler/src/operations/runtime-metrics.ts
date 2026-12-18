import type { ExecuteStepJobResult } from "@mediapilot/application";

export interface RuntimeQueueSnapshot {
  readonly queueName: string;
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  readonly oldestWaitingAgeMs: number;
}

export interface RuntimeDatabasePoolSnapshot {
  readonly maximum: number;
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
}

export interface RuntimeScratchSnapshot {
  readonly capacityBytes: number;
  readonly freeBytes: number;
  readonly usedBytes: number;
  readonly trackedBytes: number;
  readonly trackedFiles: number;
  readonly scanTruncated: boolean;
}

export type RuntimeStorageOperation =
  | "delete"
  | "download"
  | "head"
  | "put"
  | "verify";

export type RuntimeAdmissionDeferralReason =
  | "DATABASE_POOL_PRESSURE"
  | "QUEUE_CAPACITY"
  | "TRANSPORT_UNAVAILABLE";

function nonNegativeFinite(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number.`);
  }
  return value;
}

function nonNegativeInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer.`);
  }
  return value;
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
  return value;
}

function escapeLabel(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll('"', '\\"');
}

function isProviderLimitResult(result: ExecuteStepJobResult): boolean {
  return "errorCode" in result &&
    /(?:QUOTA|RATE_LIMIT)/u.test(result.errorCode);
}

export class RuntimeMetrics {
  private workerStarted = 0;
  private workerCompleted = 0;
  private workerSucceeded = 0;
  private workerAlreadySucceeded = 0;
  private workerRejected = 0;
  private workerInFlight = 0;
  private workerInFlightMaximum = 0;
  private queueLatencyCount = 0;
  private queueLatencySumMs = 0;
  private queueLatencyMaximumMs = 0;
  private processingLatencyCount = 0;
  private processingLatencySumMs = 0;
  private processingLatencyMaximumMs = 0;
  private recoverySelected = 0;
  private recoveryPublished = 0;
  private recoveryDeferred = 0;
  private recoveryFailed = 0;
  private readonly admissionDeferrals =
    new Map<RuntimeAdmissionDeferralReason, number>();
  private readinessFailures = 0;
  private providerLimitEvents = 0;
  private telemetryFailures = 0;
  private storageProducedBytes = 0;
  private readonly storageRequests = new Map<string, number>();
  private readonly queueSnapshots = new Map<string, RuntimeQueueSnapshot>();
  private databasePoolSnapshot: RuntimeDatabasePoolSnapshot | undefined;
  private scratchSnapshot: RuntimeScratchSnapshot | undefined;

  public recordWorkerStarted(queueLatencyMs?: number): void {
    this.workerStarted += 1;
    this.workerInFlight += 1;
    this.workerInFlightMaximum = Math.max(
      this.workerInFlightMaximum,
      this.workerInFlight,
    );

    if (queueLatencyMs !== undefined) {
      const latency = nonNegativeFinite("queueLatencyMs", queueLatencyMs);
      this.queueLatencyCount += 1;
      this.queueLatencySumMs += latency;
      this.queueLatencyMaximumMs = Math.max(
        this.queueLatencyMaximumMs,
        latency,
      );
    }
  }

  public recordWorker(
    result: ExecuteStepJobResult,
    processingLatencyMs?: number,
  ): void {
    if (result.outcome === "SUCCEEDED") {
      this.workerCompleted += 1;
      this.workerSucceeded += 1;
    }
    else if (result.outcome === "ALREADY_SUCCEEDED") {
      this.workerCompleted += 1;
      this.workerAlreadySucceeded += 1;
    }
    else {
      this.workerRejected += 1;
    }

    if (isProviderLimitResult(result)) {
      this.providerLimitEvents += 1;
    }

    this.recordProcessingLatency(processingLatencyMs);
  }

  public recordWorkerError(processingLatencyMs?: number): void {
    this.workerRejected += 1;
    this.recordProcessingLatency(processingLatencyMs);
  }

  public recordWorkerSettled(): void {
    if (this.workerInFlight < 1) {
      throw new Error("Worker in-flight count cannot become negative.");
    }
    this.workerInFlight -= 1;
  }

  public recordRecovery(input: Readonly<{
    selectedCount: number;
    publishedCount: number;
    deferredCount: number;
    failedCount: number;
  }>): void {
    this.recoverySelected += nonNegativeInteger(
      "selectedCount",
      input.selectedCount,
    );
    this.recoveryPublished += nonNegativeInteger(
      "publishedCount",
      input.publishedCount,
    );
    this.recoveryDeferred += nonNegativeInteger(
      "deferredCount",
      input.deferredCount,
    );
    this.recoveryFailed += nonNegativeInteger(
      "failedCount",
      input.failedCount,
    );
  }

  public recordAdmissionDeferral(
    reason: RuntimeAdmissionDeferralReason,
  ): void {
    this.admissionDeferrals.set(
      reason,
      (this.admissionDeferrals.get(reason) ?? 0) + 1,
    );
  }

  public recordReadinessFailure(): void {
    this.readinessFailures += 1;
  }

  public recordTelemetryFailure(): void {
    this.telemetryFailures += 1;
  }

  public recordQueueSnapshot(snapshot: RuntimeQueueSnapshot): void {
    if (snapshot.queueName.trim() === "") {
      throw new Error("queueName must not be blank.");
    }

    this.queueSnapshots.set(snapshot.queueName, Object.freeze({
      queueName: snapshot.queueName,
      waiting: nonNegativeInteger("waiting", snapshot.waiting),
      active: nonNegativeInteger("active", snapshot.active),
      delayed: nonNegativeInteger("delayed", snapshot.delayed),
      failed: nonNegativeInteger("failed", snapshot.failed),
      oldestWaitingAgeMs: nonNegativeFinite(
        "oldestWaitingAgeMs",
        snapshot.oldestWaitingAgeMs,
      ),
    }));
  }

  public recordDatabasePoolSnapshot(
    snapshot: RuntimeDatabasePoolSnapshot,
  ): void {
    const maximum = positiveInteger("maximum", snapshot.maximum);
    const total = nonNegativeInteger("total", snapshot.total);
    const idle = nonNegativeInteger("idle", snapshot.idle);
    const waiting = nonNegativeInteger("waiting", snapshot.waiting);

    if (total > maximum || idle > total) {
      throw new Error("Database pool snapshot is inconsistent.");
    }

    this.databasePoolSnapshot = Object.freeze({
      maximum,
      total,
      idle,
      waiting,
    });
  }

  public recordScratchSnapshot(snapshot: RuntimeScratchSnapshot): void {
    const capacityBytes = nonNegativeInteger(
      "capacityBytes",
      snapshot.capacityBytes,
    );
    const freeBytes = nonNegativeInteger("freeBytes", snapshot.freeBytes);
    const usedBytes = nonNegativeInteger("usedBytes", snapshot.usedBytes);
    const trackedBytes = nonNegativeInteger(
      "trackedBytes",
      snapshot.trackedBytes,
    );
    const trackedFiles = nonNegativeInteger(
      "trackedFiles",
      snapshot.trackedFiles,
    );

    if (freeBytes > capacityBytes || usedBytes > capacityBytes) {
      throw new Error("Scratch filesystem snapshot is inconsistent.");
    }

    this.scratchSnapshot = Object.freeze({
      capacityBytes,
      freeBytes,
      usedBytes,
      trackedBytes,
      trackedFiles,
      scanTruncated: snapshot.scanTruncated,
    });
  }

  public recordStorageRequest(
    operation: RuntimeStorageOperation,
    outcome: "success" | "error",
    producedBytes = 0,
  ): void {
    const key = `${operation}\u0000${outcome}`;
    this.storageRequests.set(key, (this.storageRequests.get(key) ?? 0) + 1);
    this.storageProducedBytes += nonNegativeInteger(
      "producedBytes",
      producedBytes,
    );
  }

  public render(): string {
    const lines = [
      "# TYPE mediapilot_worker_started_total counter",
      `mediapilot_worker_started_total ${this.workerStarted}`,
      "# TYPE mediapilot_worker_completed_total counter",
      `mediapilot_worker_completed_total ${this.workerCompleted}`,
      "# TYPE mediapilot_worker_succeeded_total counter",
      `mediapilot_worker_succeeded_total ${this.workerSucceeded}`,
      "# TYPE mediapilot_worker_already_succeeded_total counter",
      `mediapilot_worker_already_succeeded_total ${this.workerAlreadySucceeded}`,
      "# TYPE mediapilot_worker_rejected_total counter",
      `mediapilot_worker_rejected_total ${this.workerRejected}`,
      "# TYPE mediapilot_worker_in_flight gauge",
      `mediapilot_worker_in_flight ${this.workerInFlight}`,
      "# TYPE mediapilot_worker_in_flight_maximum gauge",
      `mediapilot_worker_in_flight_maximum ${this.workerInFlightMaximum}`,
      "# TYPE mediapilot_worker_queue_latency_milliseconds summary",
      `mediapilot_worker_queue_latency_milliseconds_count ${this.queueLatencyCount}`,
      `mediapilot_worker_queue_latency_milliseconds_sum ${this.queueLatencySumMs}`,
      `mediapilot_worker_queue_latency_milliseconds_max ${this.queueLatencyMaximumMs}`,
      "# TYPE mediapilot_worker_processing_latency_milliseconds summary",
      `mediapilot_worker_processing_latency_milliseconds_count ${this.processingLatencyCount}`,
      `mediapilot_worker_processing_latency_milliseconds_sum ${this.processingLatencySumMs}`,
      `mediapilot_worker_processing_latency_milliseconds_max ${this.processingLatencyMaximumMs}`,
      "# TYPE mediapilot_recovery_selected_total counter",
      `mediapilot_recovery_selected_total ${this.recoverySelected}`,
      "# TYPE mediapilot_recovery_published_total counter",
      `mediapilot_recovery_published_total ${this.recoveryPublished}`,
      "# TYPE mediapilot_recovery_failed_total counter",
      `mediapilot_recovery_failed_total ${this.recoveryFailed}`,
      "# TYPE mediapilot_recovery_deferred_total counter",
      `mediapilot_recovery_deferred_total ${this.recoveryDeferred}`,
      "# TYPE mediapilot_readiness_failures_total counter",
      `mediapilot_readiness_failures_total ${this.readinessFailures}`,
      "# TYPE mediapilot_provider_limit_events_total counter",
      `mediapilot_provider_limit_events_total ${this.providerLimitEvents}`,
      "# TYPE mediapilot_telemetry_collection_failures_total counter",
      `mediapilot_telemetry_collection_failures_total ${this.telemetryFailures}`,
      "# TYPE mediapilot_object_storage_produced_bytes_total counter",
      `mediapilot_object_storage_produced_bytes_total ${this.storageProducedBytes}`,
    ];

    if (this.admissionDeferrals.size > 0) {
      lines.push(
        "# TYPE mediapilot_step_job_admission_deferred_total counter",
      );
      for (
        const [reason, count]
        of [...this.admissionDeferrals].sort(
          ([left], [right]) => left.localeCompare(right),
        )
      ) {
        lines.push(
          `mediapilot_step_job_admission_deferred_total{reason="${reason}"} ${count}`,
        );
      }
    }

    if (this.storageRequests.size > 0) {
      lines.push("# TYPE mediapilot_object_storage_requests_total counter");
      for (const [key, count] of [...this.storageRequests].sort(([left], [right]) =>
        left.localeCompare(right)
      )) {
        const [operation, outcome] = key.split("\u0000");
        lines.push(
          `mediapilot_object_storage_requests_total{operation="${escapeLabel(operation ?? "")}",outcome="${escapeLabel(outcome ?? "")}"} ${count}`,
        );
      }
    }

    if (this.queueSnapshots.size > 0) {
      lines.push("# TYPE mediapilot_queue_jobs gauge");
      lines.push("# TYPE mediapilot_queue_oldest_waiting_age_seconds gauge");
      for (const snapshot of [...this.queueSnapshots.values()].sort((left, right) =>
        left.queueName.localeCompare(right.queueName)
      )) {
        const queue = escapeLabel(snapshot.queueName);
        for (const state of ["waiting", "active", "delayed", "failed"] as const) {
          lines.push(
            `mediapilot_queue_jobs{queue="${queue}",state="${state}"} ${snapshot[state]}`,
          );
        }
        lines.push(
          `mediapilot_queue_oldest_waiting_age_seconds{queue="${queue}"} ${snapshot.oldestWaitingAgeMs / 1_000}`,
        );
      }
    }

    if (this.databasePoolSnapshot !== undefined) {
      lines.push("# TYPE mediapilot_database_pool_connections gauge");
      for (const state of ["maximum", "total", "idle", "waiting"] as const) {
        lines.push(
          `mediapilot_database_pool_connections{state="${state}"} ${this.databasePoolSnapshot[state]}`,
        );
      }
    }

    if (this.scratchSnapshot !== undefined) {
      lines.push(
        "# TYPE mediapilot_scratch_filesystem_bytes gauge",
        `mediapilot_scratch_filesystem_bytes{state="capacity"} ${this.scratchSnapshot.capacityBytes}`,
        `mediapilot_scratch_filesystem_bytes{state="free"} ${this.scratchSnapshot.freeBytes}`,
        `mediapilot_scratch_filesystem_bytes{state="used"} ${this.scratchSnapshot.usedBytes}`,
        "# TYPE mediapilot_scratch_tracked_bytes gauge",
        `mediapilot_scratch_tracked_bytes ${this.scratchSnapshot.trackedBytes}`,
        "# TYPE mediapilot_scratch_tracked_files gauge",
        `mediapilot_scratch_tracked_files ${this.scratchSnapshot.trackedFiles}`,
        "# TYPE mediapilot_scratch_scan_truncated gauge",
        `mediapilot_scratch_scan_truncated ${this.scratchSnapshot.scanTruncated ? 1 : 0}`,
      );
    }

    lines.push("");
    return lines.join("\n");
  }

  private recordProcessingLatency(processingLatencyMs?: number): void {
    if (processingLatencyMs === undefined) {
      return;
    }
    const latency = nonNegativeFinite(
      "processingLatencyMs",
      processingLatencyMs,
    );
    this.processingLatencyCount += 1;
    this.processingLatencySumMs += latency;
    this.processingLatencyMaximumMs = Math.max(
      this.processingLatencyMaximumMs,
      latency,
    );
  }
}
