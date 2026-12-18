import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import test from "node:test";

import { ClamAvClient } from "./src/index.js";

const enabled = process.env.MEDIAPILOT_CLAMAV_REAL_TESTS === "1";
test("uses a real disposable clamd result for clean and EICAR bytes", { skip: !enabled }, async () => {
  const client = new ClamAvClient({ host: process.env.MEDIAPILOT_CLAMAV_HOST ?? "127.0.0.1", port: Number(process.env.MEDIAPILOT_CLAMAV_PORT ?? "3310"), timeoutMs: 30_000 });
  await client.checkReadiness();
  assert.equal((await client.scan(Buffer.from("legitimate-image-test-bytes"))).status, "CLEAN");
  const eicar = Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*", "ascii");
  const detected = await client.scan(eicar); assert.equal(detected.status, "SUSPECTED"); assert.ok(detected.engineVersion);
});
test("scanner timeout is UNAVAILABLE and never CLEAN", async () => {
  const sockets = new Set<Socket>();
  const server = createServer(socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try { const address = server.address(); if (address === null || typeof address === "string") throw new Error("test listener absent");
    const client = new ClamAvClient({ host: "127.0.0.1", port: address.port, timeoutMs: 100 });
    assert.equal((await client.scan(Buffer.from("bytes"))).status, "UNAVAILABLE");
  } finally { for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
