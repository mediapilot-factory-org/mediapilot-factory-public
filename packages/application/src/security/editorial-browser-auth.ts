export interface WorkspaceBrowserScope {
  readonly workspaceId: string;
}
export interface EditorialBrowserScope extends WorkspaceBrowserScope {
  readonly channelProfileId: string;
  readonly reviewSetId: string;
}
export interface EditorialBrowserAuthBinding<Scope extends WorkspaceBrowserScope = EditorialBrowserScope> {
  readonly scope: Scope;
  readonly ownerId: string;
  readonly githubUserId: string;
  readonly approvalReference: string;
}
export interface EditorialBrowserLoginAttempt<Scope extends WorkspaceBrowserScope = EditorialBrowserScope> {
  readonly stateHash: string;
  readonly browserHash: string;
  readonly scope: Scope;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}
export interface EditorialBrowserSession<Scope extends WorkspaceBrowserScope = EditorialBrowserScope> {
  readonly id: string;
  readonly tokenHash: string;
  readonly csrfHash: string;
  readonly binding: EditorialBrowserAuthBinding<Scope>;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}
export interface EditorialBrowserAuthRepository<Scope extends WorkspaceBrowserScope = EditorialBrowserScope> {
  createLoginAttempt(attempt: EditorialBrowserLoginAttempt<Scope>): Promise<boolean>;
  consumeLoginAttempt(stateHash: string, browserHash: string, now: Date): Promise<WorkspaceBrowserScope | null>;
  createSession(session: EditorialBrowserSession<Scope>): Promise<boolean>;
  findSession(tokenHash: string, binding: EditorialBrowserAuthBinding<Scope>, now: Date): Promise<EditorialBrowserSession<Scope> | null>;
  revokeSession(tokenHash: string, binding: EditorialBrowserAuthBinding<Scope>, now: Date): Promise<void>;
  auditDenied(binding: EditorialBrowserAuthBinding<Scope>): Promise<void>;
}
