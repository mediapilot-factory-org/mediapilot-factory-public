import type {
  ApiCredentialReconciliationResult,
  ReconcileApiCredentialInput,
} from "./api-credential-reconciliation.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const databaseNamePattern = /^[A-Za-z0-9_.-]{1,128}$/u;

export const apiCredentialReconciliationExpectedDatabaseVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_EXPECTED_DATABASE";
export const apiCredentialReconciliationWorkspaceIdVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_WORKSPACE_ID";
export const apiCredentialReconciliationOwnerUserIdVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_OWNER_USER_ID";
export const apiCredentialReconciliationReasonVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_REASON";
export const apiCredentialReconciliationLabelVariable =
  "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_LABEL";

export type ApiCredentialReconciliationEnvironment = Readonly<
  Record<string, string | undefined>
>;

export type ApiCredentialReconciliationConfig = Readonly<
  Pick<
    ReconcileApiCredentialInput,
    "expectedDatabaseName" | "workspaceId" | "ownerUserId" | "reason" | "replacementLabel"
  >
>;

export class ApiCredentialReconciliationConfigError extends Error {
  public readonly code = "CREDENTIAL_RECONCILIATION_CONFIG_INVALID" as const;

  public constructor(message: string) {
    super(message);
    this.name = "ApiCredentialReconciliationConfigError";
  }
}

function required(
  environment: ApiCredentialReconciliationEnvironment,
  name: string,
  maximum: number,
): string {
  const value = environment[name];
  if (
    value === undefined ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new ApiCredentialReconciliationConfigError(
      `${name} must be canonical bounded text.`,
    );
  }
  return value;
}

function uuid(environment: ApiCredentialReconciliationEnvironment, name: string): string {
  const value = required(environment, name, 36).toLowerCase();
  if (!uuidPattern.test(value)) {
    throw new ApiCredentialReconciliationConfigError(`${name} must be a canonical UUID.`);
  }
  return value;
}

export function parseApiCredentialReconciliationConfig(
  environment: ApiCredentialReconciliationEnvironment,
): ApiCredentialReconciliationConfig {
  const expectedDatabaseName = required(
    environment,
    apiCredentialReconciliationExpectedDatabaseVariable,
    128,
  );
  if (!databaseNamePattern.test(expectedDatabaseName)) {
    throw new ApiCredentialReconciliationConfigError(
      `${apiCredentialReconciliationExpectedDatabaseVariable} is invalid.`,
    );
  }

  return Object.freeze({
    expectedDatabaseName,
    workspaceId: uuid(environment, apiCredentialReconciliationWorkspaceIdVariable),
    ownerUserId: uuid(environment, apiCredentialReconciliationOwnerUserIdVariable),
    reason: required(environment, apiCredentialReconciliationReasonVariable, 1024),
    replacementLabel: required(environment, apiCredentialReconciliationLabelVariable, 128),
  });
}

export function formatApiCredentialReconciliationResult(
  result: ApiCredentialReconciliationResult,
): string {
  return JSON.stringify({
    outcome: result.outcome,
    credentialId: result.credentialId,
    previousCredentialId: result.previousCredentialId,
    workspaceId: result.workspaceId,
    ownerUserId: result.ownerUserId,
    correlationId: result.correlationId,
  });
}
