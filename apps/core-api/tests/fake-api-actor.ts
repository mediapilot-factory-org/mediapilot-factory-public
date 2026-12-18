import type {
  ApiActorRepository,
  WorkspaceRole,
} from "@mediapilot/application";

export const testActorId = "33333333-3333-4333-8333-333333333333";
export const testBearerToken = "test-token-0123456789-0123456789-0123456789";
export const testAuthorization = `Bearer ${testBearerToken}`;

export class FakeApiActorRepository implements ApiActorRepository {
  public constructor(private readonly role: WorkspaceRole = "OWNER") {}

  public async authenticateTokenHash() {
    return { credentialId: "99999999-9999-4999-8999-999999999999", userId: testActorId };
  }

  public async findWorkspaceRole() { return this.role; }
  public async findChannelRole() { return this.role; }
}
