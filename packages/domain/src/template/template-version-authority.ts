import { DomainError } from "../errors.js";
import {
  authorityExactKeys,
  authorityObject,
  authorityPositiveInteger,
  authoritySha256,
  authorityUuid,
  deepFreezeAuthority,
  normalizeAuthorityLifecycle,
  type AuthorityVersionStatus,
} from "../authority/version-authority.js";
import {
  createTemplateVersionV1,
  rehydrateTemplateVersionV1,
  type CreateTemplateVersionV1Input,
  type TemplateVersionV1,
} from "./template-version.js";

export const TEMPLATE_VERSION_AUTHORITY_SCHEMA =
  "template-version-authority.v1" as const;

export interface TemplateVersionAuthorityV1 {
  readonly schemaVersion: typeof TEMPLATE_VERSION_AUTHORITY_SCHEMA;
  readonly templateVersionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly versionNumber: number;
  readonly status: AuthorityVersionStatus;
  readonly content: TemplateVersionV1;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly publishedAt: string | null;
  readonly publishedBy: string | null;
}

export interface CreateTemplateVersionAuthorityDraftV1Input {
  readonly content: TemplateVersionV1;
  readonly createdBy: string;
}

export interface PublishTemplateVersionAuthorityV1Input {
  readonly publishedAt: string;
  readonly publishedBy: string;
}

function invalid(message: string): never {
  throw new DomainError("TEMPLATE_VERSION_AUTHORITY_INVALID", message);
}

function normalizeTemplateContent(value: unknown): TemplateVersionV1 {
  try {
    return rehydrateTemplateVersionV1(value);
  } catch {
    return invalid(
      "TemplateVersion authority content must be an exact canonical TemplateVersionV1.",
    );
  }
}

function templateWithLifecycle(
  content: TemplateVersionV1,
  status: AuthorityVersionStatus,
  publishedAt: string | null,
  publishedBy: string | null,
): TemplateVersionV1 {
  const normalized = normalizeTemplateContent(content);
  const {
    schemaVersion: _schemaVersion,
    contentHash: _contentHash,
    status: _status,
    publishedAt: _publishedAt,
    publishedBy: _publishedBy,
    ...base
  } = normalized;
  try {
    return createTemplateVersionV1({
      ...base,
      status,
      publishedAt,
      publishedBy,
    } as CreateTemplateVersionV1Input);
  } catch {
    return invalid(
      "TemplateVersion authority lifecycle is inconsistent with its TemplateVersionV1 content.",
    );
  }
}

function normalizeSnapshot(
  value: unknown,
  hashEvidence?: Readonly<{ value: unknown }>,
): TemplateVersionAuthorityV1 {
  const input = authorityObject(value, "TemplateVersion authority", invalid);
  authorityExactKeys(
    input,
    [
      "schemaVersion",
      "templateVersionId",
      "workspaceId",
      "channelProfileId",
      "versionNumber",
      "status",
      "content",
      "createdAt",
      "createdBy",
      "publishedAt",
      "publishedBy",
    ],
    "TemplateVersion authority",
    invalid,
  );
  if (input.schemaVersion !== TEMPLATE_VERSION_AUTHORITY_SCHEMA) {
    return invalid("TemplateVersion authority schemaVersion is invalid.");
  }
  const content = normalizeTemplateContent(input.content);
  const templateVersionId = authorityUuid(
    input.templateVersionId,
    "TemplateVersion authority templateVersionId",
    invalid,
  );
  const workspaceId = authorityUuid(
    input.workspaceId,
    "TemplateVersion authority workspaceId",
    invalid,
  );
  const channelProfileId = authorityUuid(
    input.channelProfileId,
    "TemplateVersion authority channelProfileId",
    invalid,
  );
  const versionNumber = authorityPositiveInteger(
    input.versionNumber,
    "TemplateVersion authority versionNumber",
    invalid,
  );
  const lifecycle = normalizeAuthorityLifecycle(
    {
      status: input.status,
      createdAt: input.createdAt,
      createdBy: input.createdBy,
      publishedAt: input.publishedAt,
      publishedBy: input.publishedBy,
    },
    "TemplateVersion authority",
    invalid,
  );
  if (
    content.templateVersionId !== templateVersionId ||
    content.workspaceId !== workspaceId ||
    content.channelProfileId !== channelProfileId ||
    content.versionNumber !== versionNumber ||
    content.status !== lifecycle.status ||
    content.createdAt !== lifecycle.createdAt ||
    content.publishedAt !== lifecycle.publishedAt ||
    content.publishedBy !== lifecycle.publishedBy
  ) {
    return invalid(
      "TemplateVersion authority metadata must match its exact TemplateVersion content.",
    );
  }
  const contentHash = content.contentHash;
  if (
    hashEvidence !== undefined &&
    authoritySha256(
      hashEvidence.value,
      "TemplateVersion authority contentHash",
      invalid,
    ) !== contentHash
  ) {
    return invalid(
      "TemplateVersion authority contentHash does not match its canonical content.",
    );
  }
  return deepFreezeAuthority({
    schemaVersion: TEMPLATE_VERSION_AUTHORITY_SCHEMA,
    templateVersionId,
    workspaceId,
    channelProfileId,
    versionNumber,
    ...lifecycle,
    content,
    contentHash,
  });
}

export function createTemplateVersionAuthorityDraftV1(
  value: CreateTemplateVersionAuthorityDraftV1Input,
): TemplateVersionAuthorityV1 {
  const input = authorityObject(
    value,
    "TemplateVersion authority draft input",
    invalid,
  );
  authorityExactKeys(
    input,
    ["content", "createdBy"],
    "TemplateVersion authority draft input",
    invalid,
  );
  const content = normalizeTemplateContent(input.content);
  if (content.status !== "DRAFT") {
    return invalid(
      "A TemplateVersion authority draft requires DRAFT TemplateVersion content.",
    );
  }
  return normalizeSnapshot({
    schemaVersion: TEMPLATE_VERSION_AUTHORITY_SCHEMA,
    templateVersionId: content.templateVersionId,
    workspaceId: content.workspaceId,
    channelProfileId: content.channelProfileId,
    versionNumber: content.versionNumber,
    status: "DRAFT",
    content,
    createdAt: content.createdAt,
    createdBy: input.createdBy,
    publishedAt: null,
    publishedBy: null,
  });
}

export function publishTemplateVersionAuthorityV1(
  value: unknown,
  publication: PublishTemplateVersionAuthorityV1Input,
): TemplateVersionAuthorityV1 {
  const draft = rehydrateTemplateVersionAuthorityV1(value);
  if (draft.status !== "DRAFT") {
    return invalid("Only a DRAFT TemplateVersion authority can be published.");
  }
  const evidence = authorityObject(
    publication,
    "TemplateVersion authority publication",
    invalid,
  );
  authorityExactKeys(
    evidence,
    ["publishedAt", "publishedBy"],
    "TemplateVersion authority publication",
    invalid,
  );
  const content = templateWithLifecycle(
    draft.content,
    "PUBLISHED",
    evidence.publishedAt as string,
    evidence.publishedBy as string,
  );
  return normalizeSnapshot({
    schemaVersion: draft.schemaVersion,
    templateVersionId: draft.templateVersionId,
    workspaceId: draft.workspaceId,
    channelProfileId: draft.channelProfileId,
    versionNumber: draft.versionNumber,
    status: "PUBLISHED",
    content,
    createdAt: draft.createdAt,
    createdBy: draft.createdBy,
    publishedAt: evidence.publishedAt,
    publishedBy: evidence.publishedBy,
  });
}

export function retireTemplateVersionAuthorityV1(
  value: unknown,
): TemplateVersionAuthorityV1 {
  const published = requirePublishedTemplateVersionAuthorityV1(value);
  const content = templateWithLifecycle(
    published.content,
    "RETIRED",
    published.publishedAt,
    published.publishedBy,
  );
  return normalizeSnapshot({
    schemaVersion: published.schemaVersion,
    templateVersionId: published.templateVersionId,
    workspaceId: published.workspaceId,
    channelProfileId: published.channelProfileId,
    versionNumber: published.versionNumber,
    status: "RETIRED",
    content,
    createdAt: published.createdAt,
    createdBy: published.createdBy,
    publishedAt: published.publishedAt,
    publishedBy: published.publishedBy,
  });
}

export function rehydrateTemplateVersionAuthorityV1(
  value: unknown,
): TemplateVersionAuthorityV1 {
  const input = authorityObject(value, "TemplateVersion authority", invalid);
  authorityExactKeys(
    input,
    [
      "schemaVersion",
      "templateVersionId",
      "workspaceId",
      "channelProfileId",
      "versionNumber",
      "status",
      "content",
      "contentHash",
      "createdAt",
      "createdBy",
      "publishedAt",
      "publishedBy",
    ],
    "TemplateVersion authority",
    invalid,
  );
  const { contentHash, ...snapshot } = input;
  return normalizeSnapshot(snapshot, { value: contentHash });
}

export function requirePublishedTemplateVersionAuthorityV1(
  value: unknown,
): TemplateVersionAuthorityV1 {
  const version = rehydrateTemplateVersionAuthorityV1(value);
  if (version.status !== "PUBLISHED") {
    throw new DomainError(
      "TEMPLATE_VERSION_AUTHORITY_NOT_PUBLISHED",
      "Only a human-published TemplateVersion authority can be used in production.",
      {
        templateVersionId: version.templateVersionId,
        status: version.status,
      },
    );
  }
  return version;
}
