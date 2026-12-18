import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

export const canonicalApiBearerPath =
  "/var/lib/mediapilot/secrets/core-api/bearer" as const;

export type ApiCredentialSecretMaterial = Readonly<{
  rawBearerToken: string;
  generated: boolean;
}>;

type FileMetadata = Awaited<ReturnType<typeof stat>>;

type SecretFileDependencies = Readonly<{
  isTrustedParent: (metadata: FileMetadata) => boolean;
  afterTemporaryPrepared?: () => Promise<void>;
  nextTemporaryPath?: (path: string) => string;
}>;

export type ApiCredentialSecretFileTestHarness = Readonly<{
  readExisting: (path: string) => Promise<ApiCredentialSecretMaterial | null>;
  ensure: (path: string) => Promise<ApiCredentialSecretMaterial>;
}>;

const bearerPattern = /^[A-Za-z0-9_-]{43}$/u;
const temporaryCreateAttempts = 16;
let temporarySequence = 0;

const productionDependencies: SecretFileDependencies = Object.freeze({
  isTrustedParent: (metadata) => {
    if (process.platform === "win32") return false;
    const ownerUid = Number(metadata.uid);
    const effectiveUid = typeof process.getuid === "function" ? process.getuid() : null;
    return ownerUid === 0 || (effectiveUid !== null && ownerUid === effectiveUid);
  },
});

function secretFileError(message: string): Error {
  return new Error(`API credential secret file ${message}.`);
}

function assertSafeParentDirectory(
  metadata: FileMetadata,
  dependencies: SecretFileDependencies,
): void {
  const mode = Number(metadata.mode);
  if (
    !metadata.isDirectory() ||
    (process.platform !== "win32" && (mode & 0o022) !== 0)
  ) {
    throw secretFileError("parent directory is unsafe");
  }
  if (!dependencies.isTrustedParent(metadata)) {
    throw secretFileError("parent directory must be controlled by root or the effective service identity");
  }
}

function assertRegularSecretFile(metadata: Awaited<ReturnType<typeof lstat>>): void {
  const mode = Number(metadata.mode);
  if (metadata.isSymbolicLink()) {
    throw secretFileError("must not be a symlink");
  }
  if (!metadata.isFile()) {
    throw secretFileError("must be a regular file");
  }
  if (process.platform !== "win32" && (mode & 0o7777) !== 0o600) {
    throw secretFileError("must have effective mode 0600");
  }
}

function assertBearerMaterial(rawBearerToken: string): string {
  if (!bearerPattern.test(rawBearerToken)) {
    throw secretFileError("contains malformed Bearer material");
  }
  return rawBearerToken;
}

function isMissing(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

function isExisting(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && cause.code === "EEXIST";
}

function nextTemporaryPath(path: string): string {
  temporarySequence += 1;
  return `${path}.tmp-${process.pid}-${temporarySequence}`;
}

async function assertSafeParent(path: string, dependencies: SecretFileDependencies): Promise<void> {
  assertSafeParentDirectory(await stat(dirname(path)), dependencies);
}

async function readValidatedSecret(path: string): Promise<string> {
  const initialMetadata = await lstat(path);
  assertRegularSecretFile(initialMetadata);

  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    assertRegularSecretFile(await handle.stat());
    return assertBearerMaterial(await handle.readFile({ encoding: "utf8" }));
  } finally {
    await handle.close();
  }
}

async function readExisting(
  path: string,
  dependencies: SecretFileDependencies,
): Promise<ApiCredentialSecretMaterial | null> {
  await assertSafeParent(path, dependencies);
  try {
    const rawBearerToken = await readValidatedSecret(path);
    return Object.freeze({ rawBearerToken, generated: false });
  } catch (cause) {
    if (isMissing(cause)) return null;
    throw cause;
  }
}

async function openExclusiveTemporary(
  path: string,
  dependencies: SecretFileDependencies,
): Promise<Readonly<{ path: string; handle: Awaited<ReturnType<typeof open>> }>> {
  for (let attempt = 0; attempt < temporaryCreateAttempts; attempt += 1) {
    const temporaryPath = dependencies.nextTemporaryPath?.(path) ?? nextTemporaryPath(path);
    try {
      const handle = await open(
        temporaryPath,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      );
      return Object.freeze({ path: temporaryPath, handle });
    } catch (cause) {
      if (!isExisting(cause)) throw cause;
    }
  }
  throw secretFileError("could not allocate a private temporary file");
}

async function ensure(
  path: string,
  dependencies: SecretFileDependencies,
): Promise<ApiCredentialSecretMaterial> {
  const existing = await readExisting(path, dependencies);
  if (existing !== null) return existing;

  await assertSafeParent(path, dependencies);
  const temporary = await openExclusiveTemporary(path, dependencies);
  const temporaryPath = temporary.path;
  let handle: Awaited<ReturnType<typeof open>> | undefined = temporary.handle;
  try {
    const rawBearerToken = randomBytes(32).toString("base64url");
    await handle.writeFile(rawBearerToken, { encoding: "utf8" });
    await handle.sync();
    assertRegularSecretFile(await handle.stat());
    await handle.close();
    handle = undefined;
    assertRegularSecretFile(await lstat(temporaryPath));
    await dependencies.afterTemporaryPrepared?.();

    try {
      await link(temporaryPath, path);
    } catch (cause) {
      if (!isExisting(cause)) throw cause;
      const concurrentSecret = await readExisting(path, dependencies);
      if (concurrentSecret !== null) return concurrentSecret;
      return ensure(path, dependencies);
    }
    assertRegularSecretFile(await lstat(path));
    return Object.freeze({ rawBearerToken, generated: true });
  } finally {
    await handle?.close();
    await rm(temporaryPath, { force: true });
  }
}

export async function readExistingApiCredentialSecret(
  path: string,
): Promise<ApiCredentialSecretMaterial | null> {
  return readExisting(path, productionDependencies);
}

export async function ensureApiCredentialSecret(
  path: string,
): Promise<ApiCredentialSecretMaterial> {
  return ensure(path, productionDependencies);
}

export function createApiCredentialSecretFileTestHarness(
  dependencies: SecretFileDependencies,
): ApiCredentialSecretFileTestHarness {
  return Object.freeze({
    readExisting: (path) => readExisting(path, dependencies),
    ensure: (path) => ensure(path, dependencies),
  });
}
