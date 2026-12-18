import type { GoogleReadinessBudgetStore, GoogleReadinessOperation } from "@mediapilot/db";
export type GoogleReadinessTransport = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type Transport = GoogleReadinessTransport;
const TOKEN = "https://oauth2.googleapis.com/token";
const VOICES = "https://texttospeech.googleapis.com/v1beta1/voices?languageCode=fr-FR";

/** One instance shared by startup and /ready; database authority survives all processes. */
export class GoogleReadinessCheck {
  private flight: Promise<void> | undefined;
  public constructor(
    private readonly store: GoogleReadinessBudgetStore,
    private readonly fingerprint: () => Promise<string>,
    private readonly probe: (transport: Transport) => Promise<void>,
    private readonly transport: Transport = (input, init) => fetch(input, init),
    private readonly timeoutMs = 5_000,
    private readonly probeTimeoutMs = 60_000,
  ) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5_000) throw Error("Invalid readiness timeout");
    if (!Number.isSafeInteger(probeTimeoutMs) || probeTimeoutMs < 1 || probeTimeoutMs > 60_000) throw Error("Invalid readiness probe deadline");
  }
  public check(): Promise<void> {
    if (this.flight) return this.flight;
    const flight = this.inspect();
    this.flight = flight;
    void flight.finally(() => { if (this.flight === flight) this.flight = undefined; }).catch(() => {});
    return flight;
  }
  private async inspect(): Promise<void> {
    const deadline = performance.now() + this.probeTimeoutMs;
    let probeId: string | undefined;
    try {
      const fingerprint = await this.fingerprint();
      const decision = await this.store.begin(fingerprint);
      if (decision.kind === "CACHED") {
        if (await this.fingerprint() !== fingerprint) throw Error("GOOGLE_READINESS_AUTHORITY_CHANGED");
        return;
      }
      if (decision.kind === "BLOCKED") throw Error(decision.reason);
      probeId = decision.probeId;
      await this.probe((input, init) => this.dispatch(decision.probeId, deadline, input, init));
      if (await this.fingerprint() !== fingerprint) throw Error("GOOGLE_READINESS_AUTHORITY_CHANGED");
      await this.store.complete(probeId, true);
    } catch (error) {
      if (probeId) await this.store.complete(probeId, false).catch(() => {});
      const safe = error instanceof Error && /^GOOGLE_READINESS_(BUDGET_EXHAUSTED|BACKOFF|PROBE_STALE)$/u.test(error.message);
      throw Error(safe ? error.message : "GOOGLE_READINESS_NOT_READY");
    }
  }
  private async dispatch(probeId: string, deadline: number, input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = String(input);
    let operation: GoogleReadinessOperation;
    if (url === TOKEN && init?.method === "POST") operation = "TOKEN";
    else if (url === VOICES && init?.method === "GET") operation = "VOICES";
    else throw Error("GOOGLE_READINESS_OPERATION_INVALID");
    const id = await this.store.reserve(probeId, operation);
    try {
      init?.signal?.throwIfAborted();
      if (performance.now() >= deadline) throw Error("Readiness probe deadline");
      const response = await this.boundedResponse(input, init, operation === "TOKEN" ? 32_768 : 1_048_576,
        Math.min(this.timeoutMs, deadline - performance.now()));
      await this.store.finishAttempt(id, "HTTP_RESPONSE", response.status);
      return response;
    } catch {
      await this.store.finishAttempt(id, "UNKNOWN", null).catch(() => {});
      throw Error("GOOGLE_READINESS_NOT_READY");
    }
  }
  private async boundedResponse(input: string | URL | Request, init: RequestInit | undefined, maximumBytes: number, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort(); void reader?.cancel().catch(() => {});
        reject(Error("Readiness deadline"));
      }, Math.max(1, timeoutMs));
    });
    const request = async () => {
      signal.throwIfAborted();
      const response = await this.transport(input, { ...init, redirect: "error", signal });
      if (signal.aborted) { void response.body?.cancel().catch(() => {}); signal.throwIfAborted(); }
      reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (reader) {
          const item = await reader.read();
          signal.throwIfAborted();
          if (item.done) break;
          bytes += item.value.byteLength;
          if (bytes > maximumBytes) throw Error("Readiness response limit");
          chunks.push(item.value);
        }
      } catch (error) { void reader?.cancel().catch(() => {}); throw error; }
      return new Response(bytes ? Buffer.concat(chunks) : null, { status: response.status, headers: response.headers });
    };
    try { return await Promise.race([request(), timeout]); }
    finally { if (timer) clearTimeout(timer); }
  }
}
