import type {
  RuntimeDependencyCheck,
  RuntimeReadiness,
  RuntimeReadinessSnapshot,
} from "./runtime-readiness-server.js";

export interface RuntimeActivator {
  activate(): Promise<void>;
  deactivateAfterFailedActivation(): Promise<void>;
}

export class RuntimeActivationState implements RuntimeDependencyCheck {
  public readonly name = "startup-activation";
  private active = false;

  public markActive(): void {
    this.active = true;
  }

  public async check(): Promise<void> {
    if (!this.active) {
      throw new Error("Mandatory startup readiness has not activated business consumers.");
    }
  }

  public isActive(): boolean {
    return this.active;
  }
}

export class RuntimeActivationGate {
  public constructor(
    private readonly mandatoryReadiness: RuntimeReadiness,
    private readonly activator: RuntimeActivator,
    private readonly state: RuntimeActivationState,
  ) {}

  public async attempt(): Promise<RuntimeReadinessSnapshot> {
    const snapshot = await this.mandatoryReadiness.inspect();
    if (!snapshot.ready || this.state.isActive()) return snapshot;
    try {
      await this.activator.activate();
      this.state.markActive();
      return snapshot;
    } catch (error) {
      await this.activator.deactivateAfterFailedActivation().catch(() => undefined);
      throw error;
    }
  }

  public async waitUntilActivated(
    signal: AbortSignal,
    retryIntervalMs: number,
  ): Promise<void> {
    if (!Number.isSafeInteger(retryIntervalMs) || retryIntervalMs < 100 || retryIntervalMs > 60_000) {
      throw new Error("Startup readiness retry interval must be between 100 and 60000 milliseconds.");
    }
    while (!signal.aborted && !this.state.isActive()) {
      await this.attempt();
      if (this.state.isActive()) return;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const timeout = setTimeout(finish, retryIntervalMs);
        signal.addEventListener("abort", finish, { once: true });
        if (signal.aborted) finish();
      });
    }
  }
}
