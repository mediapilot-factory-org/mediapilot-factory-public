import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { setImmediate } from "node:timers/promises";
import test from "node:test";

import { buildApp } from "../src/app.js";
import { registerCoreShutdown } from "../src/graceful-shutdown.js";

type HttpOutcome = { status: number | undefined; body: string } | { error: Error };

function request(url: string): Promise<HttpOutcome> {
  return new Promise((resolve) => {
    get(url, { agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
      response.on("error", (error: Error) => resolve({ error }));
    }).on("error", (error: Error) => resolve({ error }));
  });
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} drains active HTTP before closing resources once`, { timeout: 5000 }, async () => {
    const app = buildApp({ logger: false });
    const signals = new EventEmitter();
    const entered = deferred();
    const release = deferred();
    const closingStarted = deferred();
    const resourcesClosed = deferred();
    let closeCalls = 0;
    let onCloseCalls = 0;
    let closePromise: Promise<unknown> | undefined;
    let requestSettled = false;

    app.get("/shutdown-drain-fixture", async () => {
      entered.resolve();
      await release.promise;
      return { finished: true };
    });
    app.addHook("preClose", async () => { closingStarted.resolve(); });
    app.addHook("onClose", async () => {
      onCloseCalls += 1;
      resourcesClosed.resolve();
    });
    registerCoreShutdown({
      log: app.log,
      close: () => {
        closeCalls += 1;
        return closePromise = app.close();
      },
    }, signals);
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const inFlight = request(baseUrl + "/shutdown-drain-fixture").then((outcome) => {
      requestSettled = true;
      return outcome;
    });

    try {
      await entered.promise;
      signals.emit(signal);
      signals.emit(signal);
      signals.emit(signal === "SIGTERM" ? "SIGINT" : "SIGTERM");
      await closingStarted.promise;
      const newAdmission = await request(baseUrl + "/health/live");
      assert.ok("error" in newAdmission || newAdmission.status === 503);
      await setImmediate();
      assert.equal(requestSettled, false, "shutdown must preserve the active HTTP response");
      assert.equal(onCloseCalls, 0, "resources must remain open while the handler is active");
      release.resolve();
      const response = await inFlight;
      assert.ok(!("error" in response), "the active request must complete without a socket error");
      assert.equal(response.status, 200);
      assert.deepEqual(JSON.parse(response.body), { finished: true });
      await resourcesClosed.promise;
      await closePromise;
      assert.equal(closeCalls, 1);
      assert.equal(onCloseCalls, 1);
      assert.equal(app.server.listening, false);
    } finally {
      release.resolve();
      await inFlight;
      await (closePromise ?? app.close());
    }
  });
}
