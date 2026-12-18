import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createGoldenLiveUuid,
} from "../src/index.js";

test("creates stable Golden live UUIDs", () => {
  assert.equal(
    createGoldenLiveUuid("STORY", ["GC-001"]),
    "69923d56-6d49-8b80-aabb-dcebf915dd43",
  );

  assert.equal(
    createGoldenLiveUuid("SOURCE", ["GC-001-S01"]),
    "df426505-a679-81a2-91df-a539ae2dda92",
  );

  assert.equal(
    createGoldenLiveUuid("FACT", ["GC-001-F01"]),
    "1a0d65af-4b0b-86fa-bf0d-9efbdff307cd",
  );
});

test("uses UUID version 8 and RFC 4122 variant", () => {
  const value = createGoldenLiveUuid(
    "CORRELATION",
    ["GC-010"],
  );

  assert.match(
    value,
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
});

test("separates entity kinds and rejects blank inputs", () => {
  assert.notEqual(
    createGoldenLiveUuid("SOURCE", ["GC-001-S01"]),
    createGoldenLiveUuid("SOURCE_ITEM", ["GC-001-S01"]),
  );

  assert.throws(
    () => createGoldenLiveUuid("STORY", []),
    /at least one component/u,
  );

  assert.throws(
    () => createGoldenLiveUuid("STORY", ["  "]),
    /non-blank/u,
  );
});
