import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function comparePaths(left, right) {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

export function findCaseInsensitivePathCollisions(paths) {
  const groups = new Map();

  for (const path of paths) {
    const normalizedPath = path.toLowerCase();
    const group = groups.get(normalizedPath) ?? new Set();
    group.add(path);
    groups.set(normalizedPath, group);
  }

  return [...groups.entries()]
    .map(([normalizedPath, pathsInGroup]) => ({
      normalizedPath,
      paths: [...pathsInGroup].sort(comparePaths),
    }))
    .filter(({ paths: pathsInGroup }) => pathsInGroup.length > 1)
    .sort((left, right) => comparePaths(left.normalizedPath, right.normalizedPath));
}

export function formatCaseInsensitivePathCollisions(collisions) {
  const lines = ["Case-insensitive path collisions detected:"];

  for (const collision of collisions) {
    lines.push("", `- ${collision.normalizedPath}`);

    for (const path of collision.paths) {
      lines.push(`  - ${path}`);
    }
  }

  return lines.join("\n");
}

export function readTrackedPaths() {
  const output = execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });

  return output.split("\0").filter(Boolean);
}

export function main() {
  const collisions = findCaseInsensitivePathCollisions(readTrackedPaths());

  if (collisions.length === 0) {
    console.log("No case-insensitive path collisions detected.");
    return 0;
  }

  console.error(formatCaseInsensitivePathCollisions(collisions));
  return 1;
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";

if (entryPath === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
