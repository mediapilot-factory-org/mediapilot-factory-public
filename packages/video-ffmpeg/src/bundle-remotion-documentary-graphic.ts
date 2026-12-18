import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";

await bundle({
  entryPoint: fileURLToPath(new URL("./remotion-documentary-composition.js", import.meta.url)),
  outDir: fileURLToPath(new URL("./remotion-documentary-bundle/", import.meta.url)),
});
