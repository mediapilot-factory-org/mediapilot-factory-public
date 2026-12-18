import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { officialGoogleNeural2TtsPricingPolicyV1, publishTtsPricingPolicyV1 } from "../../application/src/tts/tts-pricing-policy.js";
import { assertProductionStartBudgetForTts } from "../src/production-bootstrap/production-start-budget.js";
import { budgetGrant, budgetStart, budgetId } from "./helpers/production-start-budget-fixture.js";

type Evidence = { grant?: ReturnType<typeof budgetGrant> | null; attempts?: object[]; costs?: object[]; claims?: object[] };
function client(evidence: Evidence = {}): PoolClient {
  return { async query(sql: string, values: unknown[]) {
    let rows: object[];
    if (sql.includes("FROM production_start_authorizations")) {
      assert.match(sql, /FOR UPDATE OF evidence/u);
      assert.deepEqual(values, [budgetId(2), budgetId(1)]);
      rows = evidence.grant === null ? [] : [evidence.grant ?? budgetGrant()];
    } else if (sql.includes("FROM provider_runs")) rows = evidence.attempts ?? [];
    else if (sql.includes("FROM cost_ledger_entries")) rows = evidence.costs ?? [];
    else if (sql.includes("FROM editorial_generation_claims")) rows = evidence.claims ?? [];
    else throw new Error(`Unexpected budget query: ${sql}`);
    return { rows, rowCount: rows.length };
  } } as unknown as PoolClient;
}
const attempt = (id = budgetId(20)) => ({ id, provider_type: "TTS", provider_name: "GOOGLE", metadata: budgetStart().metadata });
const denied = (error: unknown) => error !== null && typeof error === "object" && "code" in error && error.code === "PRODUCTION_START_NOT_ALLOWED";

test("production grant allows the exact upper bound and rejects one minor more", async () => {
  await assertProductionStartBudgetForTts(client(), budgetStart()); // 625 * 1600 / 1,000,000 = 1 USD cent.
  const input = budgetStart();
  await assert.rejects(assertProductionStartBudgetForTts(client(), { ...input, metadata: { ...input.metadata, billableCharacters: 626, inputCharacters: 626 } }), denied);
});
test("production grant rejects currency mismatch without assuming exchange or free quota", async () => {
  await assert.rejects(assertProductionStartBudgetForTts(client({ grant: budgetGrant(50, "EUR") }), budgetStart()), denied);
});
test("all prior TTS attempts reserve their gross bounds even before ledger reconciliation", async () => {
  await assert.rejects(assertProductionStartBudgetForTts(client({ attempts: [attempt()] }), budgetStart()), denied);
});
test("identical provider run replay consumes its reservation once", async () => {
  await assertProductionStartBudgetForTts(client({ attempts: [attempt(budgetStart().id)] }), budgetStart());
});
test("settled costs and pending attempts remain cumulative without double counting a linked TTS cost", async () => {
  const costs = [{ provider_run_id: budgetId(20), amount_minor: "1", currency: "USD" }];
  await assertProductionStartBudgetForTts(client({ grant: budgetGrant(2), attempts: [attempt()], costs }), budgetStart());
  await assert.rejects(assertProductionStartBudgetForTts(client({ grant: budgetGrant(2), attempts: [attempt()], costs: [...costs, { provider_run_id: null, amount_minor: "1", currency: "USD" }] }), budgetStart()), denied);
});
test("larger reconciled costs and positive adjustments cannot be hidden by the gross reservation", async () => {
  await assert.rejects(assertProductionStartBudgetForTts(client({ grant: budgetGrant(2), attempts: [attempt()], costs: [{ provider_run_id: budgetId(20), amount_minor: "2", currency: "USD" }] }), budgetStart()), denied);
});
test("negative adjustments do not release an externally uncertain reservation", async () => {
  await assert.rejects(assertProductionStartBudgetForTts(client({ attempts: [attempt()], costs: [{ provider_run_id: budgetId(20), amount_minor: "-1", currency: "USD" }] }), budgetStart()), denied);
});
test("unmatched pricing evidence and foreign ledger currency fail closed", async () => {
  await assert.rejects(assertProductionStartBudgetForTts(client({ attempts: [{ ...attempt(), metadata: { ...budgetStart().metadata, pricingPolicyHash: "f".repeat(64) } }] }), budgetStart()), denied);
  await assert.rejects(assertProductionStartBudgetForTts(client({ costs: [{ provider_run_id: null, amount_minor: "0", currency: "EUR" }] }), budgetStart()), denied);
});
test("legacy production without a start grant retains its existing TTS behavior", async () => {
  await assertProductionStartBudgetForTts(client({ grant: null }), budgetStart());
});
test("valid supplied pricing policy is checked against exact durable hash before reserving", async () => {
  const policy = publishTtsPricingPolicyV1({ ...officialGoogleNeural2TtsPricingPolicyV1, id: "expensive-policy", priceMinorPerReferenceQuantity: "3200" });
  const input = budgetStart();
  const changed = { ...input, metadata: { ...input.metadata, pricingPolicyId: policy.id, pricingPolicyHash: policy.contentHash } };
  await assert.rejects(assertProductionStartBudgetForTts(client(), changed, policy), denied);
  await assertProductionStartBudgetForTts(client({ grant: budgetGrant(2) }), changed, policy);
  await assert.rejects(assertProductionStartBudgetForTts(client({ grant: budgetGrant(2) }), changed), denied);
});
test("prior paid fallback reservations count before TTS dispatch", async () => {
  await assert.rejects(assertProductionStartBudgetForTts(client({ claims: [{ reserved_minor: "1", currency: "USD" }] }), budgetStart()), denied);
});


test("correlation and exact grant scope must match the production attempt", async () => {
  const input = budgetStart();
  await assert.rejects(assertProductionStartBudgetForTts(client(), { ...input, metadata: { ...input.metadata, correlationId: budgetId(99) } }), { code: "PRODUCTION_START_CONFLICT" });
  const grant = budgetGrant();
  grant.story_id = budgetId(99);
  await assert.rejects(assertProductionStartBudgetForTts(client({ grant }), input), { code: "PRODUCTION_START_CONFLICT" });
});
test("tampered persisted grant does not authorize dispatch", async () => {
  const grant = budgetGrant();
  grant.evidence.command.maximumMinor = 99999;
  await assert.rejects(assertProductionStartBudgetForTts(client({ grant }), budgetStart()), { code: "PRODUCTION_START_CONFLICT" });
});
