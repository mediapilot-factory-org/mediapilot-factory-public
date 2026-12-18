import { isAbsolute } from "node:path";

export type S9ExitRuntimeSelection =
  | Readonly<{ readonly mode: "DOCKER_DIRECT"; readonly ffmpegPath: "ffmpeg"; readonly ffprobePath: "ffprobe" }>
  | Readonly<{ readonly mode: "PINNED_WRAPPERS"; readonly ffmpegPath: string; readonly ffprobePath: string }>;

const noRuntimeRootDirectories = Object.freeze([]) as readonly string[];
const pinnedWrapperRuntimeRootDirectories = Object.freeze(["input", "output"] as const);

function requiredAbsolutePath(environment: Readonly<Record<string, string | undefined>>, name: string): string {
  const value = environment[name]?.trim();
  if (value === undefined || value === "" || !isAbsolute(value)) {
    throw new Error(`${name} must be an absolute path for the Linux S9-EXIT evidence runtime.`);
  }
  return value;
}

/** Keeps Docker-direct local to Windows and requires the already validated pinned wrappers elsewhere. */
export function resolveS9ExitRuntimeSelection(
  platform: NodeJS.Platform,
  environment: Readonly<Record<string, string | undefined>>,
): S9ExitRuntimeSelection {
  if (platform === "win32") return Object.freeze({ mode: "DOCKER_DIRECT", ffmpegPath: "ffmpeg", ffprobePath: "ffprobe" });
  return Object.freeze({
    mode: "PINNED_WRAPPERS",
    ffmpegPath: requiredAbsolutePath(environment, "MEDIAPILOT_VIDEO_FFMPEG_PATH"),
    ffprobePath: requiredAbsolutePath(environment, "MEDIAPILOT_VIDEO_FFPROBE_PATH"),
  });
}

/** The validated Linux wrappers require controlled bind roots even for runtime attestation commands. */
export function s9ExitRuntimeRootDirectories(selection: S9ExitRuntimeSelection): readonly string[] {
  return selection.mode === "PINNED_WRAPPERS" ? pinnedWrapperRuntimeRootDirectories : noRuntimeRootDirectories;
}
