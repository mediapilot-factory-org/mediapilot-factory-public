import type { InspectDirectImageQuarantineBatch } from "@mediapilot/application";

export class DirectImageInspectionRunner {
  public constructor(private readonly operation: InspectDirectImageQuarantineBatch,
    private readonly options: Readonly<{ batchSize: number; pollIntervalMs: number }>) {}
  public async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const result = await this.operation.execute(this.options.batchSize);
        if (result.selectedCount > 0 || result.failures.length > 0) console.info(JSON.stringify({
          level: result.failures.length === 0 ? "info" : "error", message: "Direct IMAGE quarantine inspection batch processed", ...result,
        }));
      } catch (error) { console.error(JSON.stringify({ level: "error", message: "Direct IMAGE inspection iteration failed", error: error instanceof Error ? error.message : String(error) })); }
      if (signal.aborted) break;
      await new Promise<void>(resolve => { const timer = setTimeout(done, this.options.pollIntervalMs); function done(): void { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); } signal.addEventListener("abort", done, { once: true }); });
    }
  }
}
