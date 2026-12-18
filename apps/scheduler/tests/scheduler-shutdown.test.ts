import assert from "node:assert/strict";
import test from "node:test";

import {
  closeSchedulerResources,
} from "../src/index.js";

test(
  "scheduler shutdown waits for every worker before ending PostgreSQL",
  async () => {
    const events: string[] = [];
    let releaseWorker: (() => void) | undefined;
    const workerFinished = new Promise<void>((resolve) => {
      releaseWorker = resolve;
    });
    const shutdown = closeSchedulerResources(
      [
        {
          async close() {
            events.push("worker-close-start");
            await workerFinished;
            events.push("worker-close-finished");
          },
        },
        {
          async close() {
            events.push("consumer-close-finished");
          },
        },
      ],
      {
        async end() {
          events.push("pool-end");
        },
      },
    );

    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    assert.deepEqual(events, [
      "worker-close-start",
      "consumer-close-finished",
    ]);

    releaseWorker?.();
    await shutdown;

    assert.deepEqual(events, [
      "worker-close-start",
      "consumer-close-finished",
      "worker-close-finished",
      "pool-end",
    ]);
  },
);

test(
  "scheduler shutdown still ends PostgreSQL and surfaces a close failure",
  async () => {
    let poolEnded = false;

    await assert.rejects(
      closeSchedulerResources(
        [
          {
            async close() {
              throw new Error("worker close failed");
            },
          },
        ],
        {
          async end() {
            poolEnded = true;
          },
        },
      ),
      /worker close failed/,
    );

    assert.equal(poolEnded, true);
  },
);
