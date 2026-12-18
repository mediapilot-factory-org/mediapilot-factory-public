import { constants } from "node:fs";
import { access, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCancelSignal, renderFrames, selectComposition } from "@remotion/renderer";
import { normalizeDocumentaryGraphicV1, type DocumentaryGraphicV1 } from "@mediapilot/domain";
import { SegmentRenderError } from "@mediapilot/application";

export async function renderDocumentaryGraphic(
  graphic: DocumentaryGraphicV1,
  frameCount: number,
  frameDirectory: string,
  browserExecutable: string | undefined,
  signal?: AbortSignal,
): Promise<void> {
  if (browserExecutable === undefined || !isAbsolute(browserExecutable)) {
    throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_UNAVAILABLE", "PERMANENT",
      "Documentary graphics require a configured local Chromium executable.");
  }
  try {
    await access(browserExecutable, constants.X_OK);
  } catch (error) {
    throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_UNAVAILABLE", "PERMANENT",
      "The configured local Chromium executable cannot be run.", error);
  }
  if (!Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > 900) {
    throw new SegmentRenderError("SEGMENT_RENDER_INPUT_INVALID", "PERMANENT", "Documentary graphic frame count is outside its bound.");
  }
  const inputProps = { graphic: normalizeDocumentaryGraphicV1(graphic), frameCount };
  const serveUrl = fileURLToPath(new URL("../dist/remotion-documentary-bundle/", import.meta.url));
  const timeout = AbortSignal.timeout(90_000);
  const ownership = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  const { cancel, cancelSignal } = makeCancelSignal();
  ownership.addEventListener("abort", cancel, { once: true });
  try {
    ownership.throwIfAborted();
    const composition = await selectComposition({
      serveUrl, id: "DocumentaryGraphic", inputProps, browserExecutable, cancelSignal,
      timeoutInMilliseconds: 20_000, logLevel: "error",
    });
    if (composition.durationInFrames !== frameCount || composition.fps !== 30 || composition.width !== 720 || composition.height !== 400) {
      throw new SegmentRenderError("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Documentary graphic metadata diverges from its approved scene.");
    }
    const written = new Set<number>();
    const signature = Buffer.from([137,80,78,71,13,10,26,10]);
    let bytes = 0;
    await renderFrames({
      composition, serveUrl, inputProps, browserExecutable, cancelSignal, outputDir: null,
      imageFormat: "png", muted: true, concurrency: 1, timeoutInMilliseconds: 30_000, logLevel: "error",
      onStart() {}, onFrameUpdate() {},
      async onFrameBuffer(buffer, frame) {
        bytes += buffer.byteLength;
        if (!Number.isSafeInteger(frame) || frame < 0 || frame >= frameCount || written.has(frame) ||
            !buffer.subarray(0,8).equals(signature) || buffer.byteLength > 512 * 1024 || bytes > 64 * 1024 * 1024) {
          throw new SegmentRenderError("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Documentary graphic frame is invalid or outside bounds.");
        }
        written.add(frame);
        const leaf = "documentary-graphic-" + String(frame).padStart(4, "0") + ".png";
        await writeFile(join(frameDirectory, leaf), buffer, { flag: "wx", mode: 0o400 });
      },
    });
    if (written.size !== frameCount) {
      throw new SegmentRenderError("SEGMENT_RENDER_OUTPUT_INVALID", "PERMANENT", "Documentary graphic frame sequence is incomplete.");
    }
  } catch (error) {
    if (signal?.aborted) throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_CANCELLED", "TRANSIENT", "Documentary graphic rendering was cancelled.");
    if (timeout.aborted) throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_TIMEOUT", "TRANSIENT", "Documentary graphic rendering timed out.");
    if (error instanceof SegmentRenderError) throw error;
    throw new SegmentRenderError("SEGMENT_RENDER_PROCESS_FAILED", "TRANSIENT", "The local documentary graphic could not be rendered.", error);
  } finally {
    ownership.removeEventListener("abort", cancel);
  }
}
