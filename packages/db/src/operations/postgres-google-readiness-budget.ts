import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
export type GoogleReadinessOperation = "TOKEN" | "VOICES";
export type GoogleReadinessDecision =
  | Readonly<{ kind: "CACHED" }>
  | Readonly<{ kind: "PROBE"; probeId: string }>
  | Readonly<{ kind: "BLOCKED"; reason: string }>;
export interface GoogleReadinessBudgetStore {
  begin(fingerprint: string): Promise<GoogleReadinessDecision>;
  reserve(probeId: string, operation: GoogleReadinessOperation): Promise<string>;
  finishAttempt(id: string, outcome: "HTTP_RESPONSE" | "UNKNOWN", status: number | null): Promise<void>;
  complete(probeId: string, success: boolean): Promise<void>;
}
type State = {
  probe_id: string | null; probe_started_at: Date | null; probe_fingerprint: string | null;
  next_probe_after: Date | null; last_success_at: Date | null; success_fingerprint: string | null;
};
const HOUR = 3_600_000;
const blocked = (reason: string): GoogleReadinessDecision => ({ kind: "BLOCKED", reason });

/** Singleton authority; reservations commit before dispatch and are never refunded. */
export class PostgresGoogleReadinessBudget implements GoogleReadinessBudgetStore {
  public constructor(private readonly pool: Pool, private readonly timeoutMs = 5_000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5_000) throw Error("Invalid readiness database timeout");
  }
  private async usingClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    let acquisitionExpired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const acquiring = this.pool.connect().then(client => {
      if (acquisitionExpired) { client.release(true); throw Error("GOOGLE_READINESS_AUTHORITY_UNAVAILABLE"); }
      return client;
    });
    let client: PoolClient;
    try {
      client = await Promise.race([acquiring, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { acquisitionExpired = true; reject(Error("GOOGLE_READINESS_AUTHORITY_UNAVAILABLE")); }, this.timeoutMs);
      })]);
    } finally { if (timer) clearTimeout(timer); }
    let destroyed = false;
    try {
      return await Promise.race([work(client), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          destroyed = true; client.release(true);
          reject(Error("GOOGLE_READINESS_AUTHORITY_UNAVAILABLE"));
        }, this.timeoutMs);
      })]);
    } finally { if (timer) clearTimeout(timer); if (!destroyed) client.release(); }
  }
  private async locked<T>(work: (client: PoolClient, state: State, now: Date) => Promise<T>): Promise<T> {
    return this.usingClient(async client => {
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='2s'");
      const state = (await client.query<State>("SELECT * FROM google_readiness_state WHERE singleton=true FOR UPDATE")).rows[0];
      if (!state) throw Error("GOOGLE_READINESS_AUTHORITY_UNAVAILABLE");
      // Database time is read AFTER acquiring the row lock.
      const now = (await client.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0]!.now;
      const value = await work(client, state, now);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
    });
  }
  private async exhausted(client: PoolClient, now: Date): Promise<boolean> {
    const row = (await client.query<{ token: number; voices: number }>(
      `SELECT count(*) FILTER (WHERE operation='TOKEN')::int AS token,
        count(*) FILTER (WHERE operation='VOICES')::int AS voices
       FROM google_readiness_attempts WHERE reserved_at > $1::timestamptz - interval '24 hours'`, [now],
    )).rows[0]!;
    return row.token >= 12 || row.voices >= 24;
  }
  public async begin(fingerprint: string): Promise<GoogleReadinessDecision> {
    if (!/^[a-f0-9]{64}$/u.test(fingerprint)) throw Error("GOOGLE_READINESS_AUTHORITY_INVALID");
    return this.locked(async (client, state, now) => {
      if (await this.exhausted(client, now)) return blocked("GOOGLE_READINESS_BUDGET_EXHAUSTED");
      if (state.next_probe_after && state.next_probe_after > now) return blocked("GOOGLE_READINESS_BACKOFF");
      if (state.success_fingerprint === fingerprint && state.last_success_at
          && state.last_success_at <= now && now.getTime() - state.last_success_at.getTime() < 2 * HOUR) return { kind: "CACHED" };
      const probeId = randomUUID();
      // 60s dispatch lease + bounded HTTP/bookkeeping + at least30min after crash.
      await client.query(`UPDATE google_readiness_state SET probe_id=$1,probe_started_at=$2,
        probe_fingerprint=$3,next_probe_after=$2::timestamptz+interval '32 minutes',
        last_success_at=NULL,success_fingerprint=NULL WHERE singleton=true`, [probeId, now, fingerprint]);
      return { kind: "PROBE", probeId };
    });
  }
  public async reserve(probeId: string, operation: GoogleReadinessOperation): Promise<string> {
    if (operation !== "TOKEN" && operation !== "VOICES") throw Error("GOOGLE_READINESS_OPERATION_INVALID");
    return this.locked(async (client, state, now) => {
      this.assertCurrent(state, probeId, now);
      if (await this.exhausted(client, now)) throw Error("GOOGLE_READINESS_BUDGET_EXHAUSTED");
      const id = randomUUID();
      await client.query("INSERT INTO google_readiness_attempts(id,probe_id,operation,reserved_at) VALUES($1,$2,$3,$4)", [id, probeId, operation, now]);
      return id;
    });
  }
  private assertCurrent(state: State, probeId: string, now: Date): void {
    if (state.probe_id !== probeId || !state.probe_started_at
        || now < state.probe_started_at || now.getTime() - state.probe_started_at.getTime() >= 60_000) throw Error("GOOGLE_READINESS_PROBE_STALE");
  }
  public async finishAttempt(id: string, outcome: "HTTP_RESPONSE" | "UNKNOWN", status: number | null): Promise<void> {
    const result = await this.usingClient(client => client.query("UPDATE google_readiness_attempts SET outcome=$2,http_status=$3 WHERE id=$1 AND outcome='RESERVED'", [id, outcome, status]));
    if (result.rowCount !== 1) throw Error("GOOGLE_READINESS_ATTEMPT_STALE");
  }
  public async complete(probeId: string, success: boolean): Promise<void> {
    const refusal = await this.locked(async (client, state, now) => {
      if (state.probe_id !== probeId) throw Error("GOOGLE_READINESS_PROBE_STALE");
      const fresh = state.probe_started_at !== null && now >= state.probe_started_at
        && now.getTime() - state.probe_started_at.getTime() < 60_000;
      const accepted = success && fresh && !await this.exhausted(client, now);
      await client.query(`UPDATE google_readiness_state SET probe_id=NULL,probe_started_at=NULL,probe_fingerprint=NULL,
        last_success_at=$1,success_fingerprint=$2,next_probe_after=$3 WHERE singleton=true`,
      [accepted ? now : null, accepted ? state.probe_fingerprint : null, accepted ? null : new Date(now.getTime() + HOUR / 2)]);
      return accepted ? null : (fresh ? "GOOGLE_READINESS_BUDGET_EXHAUSTED" : "GOOGLE_READINESS_PROBE_STALE");
    });
    if (success && refusal) throw Error(refusal);
  }
}
