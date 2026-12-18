import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { spawn } from "node:child_process";

const root = resolve(import.meta.dirname, ".."); const output = resolve(root, "docs/evidence/s9-exit"); const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
async function run(argumentsValue: readonly string[]): Promise<void> { await new Promise<void>((done, reject) => { const child = spawn(pnpm, [...argumentsValue], { cwd: root, env: { ...process.env, CI: "true" }, stdio: "inherit", shell: process.platform === "win32" }); child.once("error", reject); child.once("exit", (code, signal) => code === 0 ? done() : reject(new Error(`Command failed (${String(code ?? signal)}): pnpm ${argumentsValue.join(" ")}`))); }); }
async function snapshot() { const values: Record<string, Readonly<{ readonly sizeBytes: number; readonly sha256: string }>> = {}; for (const name of (await readdir(output)).sort()) { const bytes = await readFile(resolve(output, name)); values[name] = { sizeBytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") }; } return values; }
await run(["--filter", "@mediapilot/domain", "build"]); await run(["--filter", "@mediapilot/application", "build"]); await run(["--filter", "@mediapilot/video-ffmpeg", "build"]);
await run(["--filter", "@mediapilot/video-ffmpeg", "evidence:s9-exit:generate"]); const first = await snapshot();
await run(["--filter", "@mediapilot/video-ffmpeg", "evidence:s9-exit:generate"]); const second = await snapshot();
if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error("Two independent S9-EXIT corpus generations are not byte-identical.");
process.stdout.write(`S9-EXIT corpus generated twice byte-identically: ${JSON.stringify({ files: Object.keys(second).length })}\n`);
