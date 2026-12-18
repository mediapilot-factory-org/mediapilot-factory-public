import type {
  ScriptOutputAuditResultV1,
} from "./audit-script-output.js";
import type {
  GoldenFactIdentityScopeV1,
  GoldenFactIdentitySpaceV1,
} from "./golden-fact-identity-scope.js";

export interface GoldenFactAuditEvidenceV1 {
  readonly factIdentitySpace:
    GoldenFactIdentitySpaceV1;
  readonly unauthorizedFactIds:
    readonly string[];
  readonly unauthorizedFactIdsTruncated:
    boolean;
  readonly affectedSectionIndexes:
    readonly number[];
  readonly affectedSectionIndexesTruncated:
    boolean;
}

export const goldenFactAuditEvidenceLimit =
  20 as const;

function bounded<T>(
  values: readonly T[],
): Readonly<{
  values: readonly T[];
  truncated: boolean;
}> {
  return Object.freeze({
    values: Object.freeze(
      values.slice(
        0,
        goldenFactAuditEvidenceLimit,
      ),
    ),
    truncated:
      values.length >
      goldenFactAuditEvidenceLimit,
  });
}

export function buildGoldenFactAuditEvidenceV1(
  scope: GoldenFactIdentityScopeV1,
  audit: ScriptOutputAuditResultV1,
): GoldenFactAuditEvidenceV1 {
  const unauthorized = bounded(
    audit.unauthorizedFactIds,
  );
  const affectedSections = bounded(
    audit.unauthorizedSectionIndexes,
  );

  return Object.freeze({
    factIdentitySpace: scope.identitySpace,
    unauthorizedFactIds:
      unauthorized.values,
    unauthorizedFactIdsTruncated:
      unauthorized.truncated,
    affectedSectionIndexes:
      affectedSections.values,
    affectedSectionIndexesTruncated:
      affectedSections.truncated,
  });
}
