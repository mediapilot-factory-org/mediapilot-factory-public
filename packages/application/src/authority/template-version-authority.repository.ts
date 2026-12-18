import type {
  TemplateVersionAuthorityV1,
} from "@mediapilot/domain";

export interface GetExactTemplateVersionAuthorityInput {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly templateVersionId: string;
}

export interface TemplateVersionAuthorityRepository {
  insertDraft(
    candidate: TemplateVersionAuthorityV1,
  ): Promise<TemplateVersionAuthorityV1>;

  getExact(
    input: GetExactTemplateVersionAuthorityInput,
  ): Promise<TemplateVersionAuthorityV1 | null>;

  publish(
    candidate: TemplateVersionAuthorityV1,
  ): Promise<TemplateVersionAuthorityV1>;

  retire(
    candidate: TemplateVersionAuthorityV1,
  ): Promise<TemplateVersionAuthorityV1>;
}
