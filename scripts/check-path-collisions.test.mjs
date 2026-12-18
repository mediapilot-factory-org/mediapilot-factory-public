import assert from "node:assert/strict";
import test from "node:test";

import {
  findCaseInsensitivePathCollisions,
  formatCaseInsensitivePathCollisions,
} from "./check-path-collisions.mjs";

test("returns no collision for distinct paths", () => {
  assert.deepEqual(
    findCaseInsensitivePathCollisions([
      "apps/core-api/src/index.ts",
      "packages/domain/src/index.ts",
      "README.md",
    ]),
    [],
  );
});

test("detects paths that differ only by case", () => {
  assert.deepEqual(
    findCaseInsensitivePathCollisions([
      ".github/PULL_REQUEST_TEMPLATE.md",
      ".github/pull_request_template.md",
    ]),
    [
      {
        normalizedPath: ".github/pull_request_template.md",
        paths: [
          ".github/PULL_REQUEST_TEMPLATE.md",
          ".github/pull_request_template.md",
        ],
      },
    ],
  );
});

test("reports every collision deterministically and ignores repeated input", () => {
  assert.deepEqual(
    findCaseInsensitivePathCollisions([
      "src/b.ts",
      "README.md",
      "src/A.ts",
      "readme.md",
      "src/B.ts",
      "src/a.ts",
      "src/A.ts",
    ]),
    [
      {
        normalizedPath: "readme.md",
        paths: ["README.md", "readme.md"],
      },
      {
        normalizedPath: "src/a.ts",
        paths: ["src/A.ts", "src/a.ts"],
      },
      {
        normalizedPath: "src/b.ts",
        paths: ["src/B.ts", "src/b.ts"],
      },
    ],
  );
});

test("formats collision details with every original path", () => {
  const message = formatCaseInsensitivePathCollisions([
    {
      normalizedPath: "docs/my file.md",
      paths: ["docs/My File.md", "docs/my file.md"],
    },
  ]);

  assert.equal(
    message,
    [
      "Case-insensitive path collisions detected:",
      "",
      "- docs/my file.md",
      "  - docs/My File.md",
      "  - docs/my file.md",
    ].join("\n"),
  );
});
