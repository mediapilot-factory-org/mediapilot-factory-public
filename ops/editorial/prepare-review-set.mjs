import { readFile, writeFile } from "node:fs/promises";
import { parseEditorialReviewSet } from "../../packages/domain/dist/index.js";

// Offline preparation only. The operator supplies real scope identifiers later;
// this tool neither authenticates, registers decisions nor calls any provider.
try {
  const [source, workspaceId, channelProfileId, id, output, ...extra] = process.argv.slice(2);
  if (!source || !workspaceId || !channelProfileId || !id || !output || extra.length) throw new Error("Arguments");
  const packet = JSON.parse(await readFile(source, "utf8"));
  if (packet === null || typeof packet !== "object" || Array.isArray(packet)
    || Object.keys(packet).sort().join(",") !== "dossierHash,proposals,storyboardHash") throw new Error("Packet");
  const set = parseEditorialReviewSet({ id, workspaceId, channelProfileId, ...packet });
  await writeFile(output, JSON.stringify(set, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  process.stdout.write("Prepared for OWNER review; no decision or execution recorded.\n");
} catch {
  process.stderr.write("EDITORIAL_REVIEW_PREPARATION_INVALID: check the packet, real scope identifiers and unused output path.\n");
  process.exitCode = 1;
}
