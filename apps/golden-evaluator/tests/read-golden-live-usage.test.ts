import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createDatabasePool,
} from "@mediapilot/db";

import {
  readGoldenLiveUsageEvidence,
} from "../src/index.js";

type DatabasePool =
  ReturnType<typeof createDatabasePool>;

test("aggregates exact usage across repair attempts", async () => {
  const pool = {
    async query() {
      return {
        rows: [
          {
            script_version_id: "script-1",
            script_version_status: "REVIEW",
            successful_provider_run_id: "run-2",
            provider_run_id: "run-1",
            provider_run_status: "FAILED",
            input_units: "100",
            output_units: "20",
            amount_minor: "2",
            currency: "USD",
            cost_status: "CONFIRMED",
          },
          {
            script_version_id: "script-1",
            script_version_status: "REVIEW",
            successful_provider_run_id: "run-2",
            provider_run_id: "run-2",
            provider_run_status: "SUCCEEDED",
            input_units: "110",
            output_units: "50",
            amount_minor: "4",
            currency: "USD",
            cost_status: "CONFIRMED",
          },
        ],
      };
    },
  } as unknown as DatabasePool;

  const result =
    await readGoldenLiveUsageEvidence(
      pool,
      [
        {
          caseId: "GC-001",
          workspaceId: "workspace-1",
          correlationId: "correlation-1",
          scriptVersionId: "script-1",
          providerRunId: "run-2",
        },
      ],
    );

  assert.deepEqual(result, [
    {
      caseId: "GC-001",
      providerCallCount: 2,
      inputTokens: 210,
      outputTokens: 70,
      costAmountMinor: 6,
      currency: "USD",
      scriptVersionId: "script-1",
      scriptVersionStatus: "REVIEW",
    },
  ]);
});

test("rejects estimated or incomplete cost evidence", async () => {
  const pool = {
    async query() {
      return {
        rows: [
          {
            script_version_id: "script-1",
            script_version_status: "REVIEW",
            successful_provider_run_id: "run-1",
            provider_run_id: "run-1",
            provider_run_status: "SUCCEEDED",
            input_units: "100",
            output_units: "50",
            amount_minor: "3",
            currency: "USD",
            cost_status: "ESTIMATED",
          },
        ],
      };
    },
  } as unknown as DatabasePool;

  await assert.rejects(
    readGoldenLiveUsageEvidence(
      pool,
      [
        {
          caseId: "GC-001",
          workspaceId: "workspace-1",
          correlationId: "correlation-1",
          scriptVersionId: "script-1",
          providerRunId: "run-1",
        },
      ],
    ),
    /exact confirmed cost/u,
  );
});
