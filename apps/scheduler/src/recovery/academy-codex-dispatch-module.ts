import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { createDatabasePool } from "@mediapilot/db";

export interface AcademyDispatchModuleContext {
  readonly pool: ReturnType<typeof createDatabasePool>;
  readonly repositorySha: string;
  readonly publicKey: string;
  readonly vpsPublicKey: string;
}

export interface AcademyAttestorReadinessChallenge {
  readonly schemaVersion: "academy-attestor-readiness.v1";
  readonly environment: "TEST";
  readonly repositorySha: string;
  readonly nonce: string;
}

export interface AcademyDispatchModule {
  createAcademyDispatchIteration(context: AcademyDispatchModuleContext): Promise<(signal: AbortSignal) => Promise<void>>;
  /** Read the identity of the provisioned ChatGPT account over the qualified Unix transport.
   * Never submit a turn, claim a dispatch, or modify account state during the probe. */
  checkCodexReadiness?(signal: AbortSignal): Promise<void>;
  /** Call the independent attestor in its normal service context. It checks its
   * authenticated artifact-reader access and signs only this challenge, using
   * the existing VPS attestation key. The Scheduler never receives that key. */
  signAttestorReadiness?(challenge: AcademyAttestorReadinessChallenge, signal: AbortSignal): Promise<string>;
}

export async function loadAcademyDispatchModule(modulePath: string): Promise<AcademyDispatchModule> {
  if (!isAbsolute(modulePath)) throw new Error("ACADEMY_DISPATCH_MODULE_ABSOLUTE_PATH_REQUIRED");
  const path = await realpath(modulePath);
  const info = await stat(path);
  const uid = process.getuid?.();
  if (!info.isFile() || (info.mode & 0o022) !== 0 || (uid !== undefined && info.uid !== 0 && info.uid !== uid)) {
    throw new Error("ACADEMY_DISPATCH_MODULE_NOT_TRUSTED");
  }
  const loaded = await import(pathToFileURL(path).href);
  if (typeof loaded.createAcademyDispatchIteration !== "function") throw new Error("ACADEMY_DISPATCH_MODULE_INVALID");
  return loaded;
}
