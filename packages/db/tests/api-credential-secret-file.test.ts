import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  canonicalApiBearerPath,
  createApiCredentialSecretFileTestHarness,
  ensureApiCredentialSecret,
  readExistingApiCredentialSecret,
} from "../src/security/api-credential-secret-file.js";

const validBearer = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-aBcDe";

const testSecretFiles = createApiCredentialSecretFileTestHarness({
  isTrustedParent: () => true,
});

async function withTemporaryDirectory(
  run: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "mediapilot-api-credential-secret-file-"));
  try {
    await chmod(directory, 0o700);
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}


test("uses the dedicated service-owned canonical bearer path", () => {
  assert.equal(canonicalApiBearerPath, "/var/lib/mediapilot/secrets/core-api/bearer");
});

test("production policy accepts a private parent owned by the effective service identity", { skip: process.platform === "win32" }, async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "bearer");
    await writeFile(path, validBearer, { mode: 0o600 });
    await chmod(path, 0o600);

    const result = await readExistingApiCredentialSecret(path);
    assert.deepEqual(result, { rawBearerToken: validBearer, generated: false });
  });
});
test("returns null when the secret file is absent", async () => {
  await withTemporaryDirectory(async (directory) => {
    const result = await testSecretFiles.readExisting(join(directory, "core-api-bearer"));
    assert.equal(result, null);
  });
});

test("rejects a final-component symlink", async () => {
  await withTemporaryDirectory(async (directory) => {
    const target = join(directory, "target");
    const path = join(directory, "core-api-bearer");
    await writeFile(target, validBearer, { mode: 0o600 });
    await chmod(target, 0o600);
    await symlink(target, path);

    await assert.rejects(testSecretFiles.readExisting(path), /symlink/i);
  });
});

test("rejects a mode other than effective 0600", { skip: process.platform === "win32" }, async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    await writeFile(path, validBearer, { mode: 0o600 });
    await chmod(path, 0o644);

    await assert.rejects(testSecretFiles.readExisting(path), /0600/);
  });
});

test("rejects special permission bits on a bearer file", { skip: process.platform === "win32" }, async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    await writeFile(path, validBearer, { mode: 0o600 });
    await chmod(path, 0o4600);

    await assert.rejects(testSecretFiles.readExisting(path), /0600/);
  });
});

test("rejects a non-regular final component", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    await mkdir(path, { mode: 0o700 });

    await assert.rejects(testSecretFiles.readExisting(path), /regular/i);
  });
});

test("rejects a parent directory writable by group or others", { skip: process.platform === "win32" }, async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    await writeFile(path, validBearer, { mode: 0o600 });
    await chmod(path, 0o600);
    await chmod(directory, 0o777);

    await assert.rejects(testSecretFiles.readExisting(path), /parent directory/i);
  });
});

test("creates exactly one 256-bit token with exclusive 0600 semantics", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");

    const created = await testSecretFiles.ensure(path);
    const metadata = await lstat(path);
    const persisted = await readFile(path, "utf8");

    assert.equal(created.generated, true);
    assert.match(created.rawBearerToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(persisted, created.rawBearerToken);
    assert.equal(metadata.isFile(), true);
    assert.equal(metadata.isSymbolicLink(), false);
    if (process.platform !== "win32") {
      assert.equal(metadata.mode & 0o777, 0o600);
    }
  });
});

test("never overwrites an existing secret file", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    await writeFile(path, validBearer, { mode: 0o600 });
    await chmod(path, 0o600);

    const result = await testSecretFiles.ensure(path);

    assert.deepEqual(result, { rawBearerToken: validBearer, generated: false });
    assert.equal(await readFile(path, "utf8"), validBearer);
  });
});

test("fails closed on malformed or whitespace bearer material without exposing it", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    const malformed = `${validBearer}\n`;
    await writeFile(path, malformed, { mode: 0o600 });
    await chmod(path, 0o600);

    await assert.rejects(testSecretFiles.readExisting(path), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Bearer material/i);
      assert.equal(error.message.includes(malformed), false);
      assert.equal(error.message.includes(validBearer), false);
      return true;
    });
  });
});

test("concurrent generation converges on one persisted token", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");

    const results = await Promise.all(
      Array.from({ length: 8 }, () => testSecretFiles.ensure(path)),
    );
    const persisted = await readFile(path, "utf8");

    assert.equal(results.filter((result) => result.generated).length, 1);
    assert.equal(new Set(results.map((result) => result.rawBearerToken)).size, 1);
    assert.equal(persisted, results[0]?.rawBearerToken);
  });
});

test("rejects a parent outside the trusted ownership policy", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    await writeFile(path, validBearer, { mode: 0o600 });
    await chmod(path, 0o600);
    const untrustedParent = createApiCredentialSecretFileTestHarness({
      isTrustedParent: () => false,
    });

    await assert.rejects(untrustedParent.readExisting(path), /root or the effective service identity/i);
  });
});

test("does not publish a final file before a complete temporary secret is linked", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    let releasePreparation: (() => void) | undefined;
    let markPrepared: (() => void) | undefined;
    const prepared = new Promise<void>((resolve) => {
      markPrepared = resolve;
    });
    const preparationGate = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    let preparations = 0;
    const secretFiles = createApiCredentialSecretFileTestHarness({
      isTrustedParent: () => true,
      afterTemporaryPrepared: async () => {
        preparations += 1;
        if (preparations === 1) {
          markPrepared?.();
          await preparationGate;
        }
      },
    });

    const first = secretFiles.ensure(path);
    const preparationObserved = await Promise.race([
      prepared.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    assert.equal(preparationObserved, true);
    await assert.rejects(lstat(path), (error: unknown) =>
      error instanceof Error && "code" in error && error.code === "ENOENT",
    );
    const second = secretFiles.ensure(path);
    releasePreparation?.();

    const results = await Promise.all([first, second]);
    assert.equal(results.filter((result) => result.generated).length, 1);
    assert.equal(new Set(results.map((result) => result.rawBearerToken)).size, 1);
    assert.equal(await readFile(path, "utf8"), results[0]?.rawBearerToken);
  });
});

test("a lost temporary writer leaves no final file and a later ensure converges", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    const lostWriter = createApiCredentialSecretFileTestHarness({
      isTrustedParent: () => true,
      afterTemporaryPrepared: async () => {
        throw new Error("synthetic writer interruption");
      },
    });

    await assert.rejects(lostWriter.ensure(path), /synthetic writer interruption/);
    await assert.rejects(lstat(path), (error: unknown) =>
      error instanceof Error && "code" in error && error.code === "ENOENT",
    );

    const recovered = await testSecretFiles.ensure(path);
    assert.equal(recovered.generated, true);
    assert.equal(await readFile(path, "utf8"), recovered.rawBearerToken);
  });
});

test("retries a stale temporary-name collision without touching the stale file", async () => {
  await withTemporaryDirectory(async (directory) => {
    const path = join(directory, "core-api-bearer");
    const staleTemporary = join(directory, "stale-temporary");
    const replacementTemporary = join(directory, "replacement-temporary");
    await writeFile(staleTemporary, "synthetic-stale", { mode: 0o600 });
    await chmod(staleTemporary, 0o600);
    let attempts = 0;
    const secretFiles = createApiCredentialSecretFileTestHarness({
      isTrustedParent: () => true,
      nextTemporaryPath: () => {
        attempts += 1;
        return attempts === 1 ? staleTemporary : replacementTemporary;
      },
    });

    const created = await secretFiles.ensure(path);

    assert.equal(created.generated, true);
    assert.equal(attempts, 2);
    assert.equal(await readFile(staleTemporary, "utf8"), "synthetic-stale");
    assert.equal(await readFile(path, "utf8"), created.rawBearerToken);
  });
});
