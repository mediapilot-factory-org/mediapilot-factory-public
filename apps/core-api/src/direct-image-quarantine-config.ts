import { normalizeRightsUseContextV1, type RightsUseContextV1 } from "@mediapilot/domain";

export function parseBooleanEnvironmentFlag(
  name: string,
  value: string | undefined,
  defaultValue = false,
): boolean {
  if (value === undefined) return defaultValue;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be exactly true or false.`);
}

export function loadDirectImageProvisioningUseContext(
  environment: NodeJS.ProcessEnv,
): RightsUseContextV1 {
  const territory = environment.MEDIAPILOT_ASSET_TERRITORY;
  const transformationsJson = environment.MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON;
  const attributionRaw = environment.MEDIAPILOT_ASSET_ATTRIBUTION_APPLIED;
  if (territory === undefined || transformationsJson === undefined || attributionRaw === undefined) {
    throw new Error("Direct IMAGE provisioning requires the production asset RightsUseContext configuration.");
  }
  let transformations: unknown;
  try { transformations = JSON.parse(transformationsJson); }
  catch { throw new Error("MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON must be valid bounded JSON."); }
  if (!Array.isArray(transformations) || transformations.length > 32) {
    throw new Error("MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON must be a bounded array.");
  }
  if (attributionRaw !== "true" && attributionRaw !== "false") {
    throw new Error("MEDIAPILOT_ASSET_ATTRIBUTION_APPLIED must be exactly true or false.");
  }
  return normalizeRightsUseContextV1({
    platform: "YOUTUBE",
    territory,
    transformations: transformations as readonly string[],
    attributionApplied: attributionRaw === "true",
  });
}
