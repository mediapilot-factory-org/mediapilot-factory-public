import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, chmodSync, rmSync, statSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const script = resolve('ops/g03/vps/backup.sh');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'g03-vps-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin'); mkdirSync(bin);
  function mock(name, body) {
    const file = join(bin, name);
    writeFileSync(file, '#!/bin/sh\n' + body + '\n');
    chmodSync(file, 0o755);
  }
  mock('docker', 'if [ "${FAKE_DOCKER_FAIL:-}" = 1 ]; then exit 17; fi\nprintf SENSITIVE_DATABASE_PLAINTEXT');
  mock('age', 'cat >/dev/null\nif [ "${FAKE_AGE_FAIL:-}" = 1 ]; then exit 18; fi\nif [ "${FAKE_AGE_WRONG_FORMAT:-}" = 1 ]; then printf SENSITIVE_DATABASE_PLAINTEXT; exit 0; fi\nprintf "age-encryption.org/v1\\nENCRYPTED_CIPHERTEXT"');
  mock('aws', 'printf "%s\\n" "$*" >> "$FAKE_AWS_LOG"\nif [ "${FAKE_AWS_FAIL:-}" = 1 ]; then exit 19; fi');
  const backup = join(dir, 'backups'); mkdirSync(backup, { mode: 0o700 });
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, FAKE_AWS_LOG: join(dir, 'aws-log'),
    G03_POSTGRES_CONTAINER: 'pg-test', G03_PG_USER: 'postgres',
    G03_AGE_RECIPIENT: 'age1' + 'q'.repeat(58), G03_BACKUP_DIR: backup,
    G03_R2_BUCKET: 'g03-test-bucket', G03_R2_ENDPOINT: 'https://test.r2.cloudflarestorage.com' };
  return { dir, backup, env, mock,
    run: (more = {}) => spawnSync('bash', [script], { env: { ...env, ...more }, encoding: 'utf8' }),
    archives: () => readdirSync(backup).filter(x => x.endsWith('.dmp.age')),
    pending: () => readdirSync(backup).filter(x => x.endsWith('.part')) };
}

test('encrypts before upload without plaintext or overwrite on repeat', t => {
  const f = fixture(t);
  const first = f.run(); assert.equal(first.status, 0, first.stderr);
  assert.equal(f.archives().length, 1); assert.deepEqual(f.pending(), []);
  const firstName = f.archives()[0];
  assert.equal(readFileSync(join(f.backup, firstName), 'utf8').includes('SENSITIVE_DATABASE_PLAINTEXT'), false);
  assert.match(readFileSync(f.env.FAKE_AWS_LOG, 'utf8'), /s3:\/\/g03-test-bucket\/g03-backups\/mediapilot_factory\//);
  assert.match(first.stdout, /independent readback and restore still required/);
  const second = f.run(); assert.equal(second.status, 0, second.stderr);
  assert.equal(f.archives().length, 2); assert.ok(f.archives().includes(firstName));
});

test('producer failure forbids final and upload', t => {
  const f = fixture(t); const r = f.run({ FAKE_DOCKER_FAIL: '1' });
  assert.equal(r.status, 4); assert.deepEqual(f.archives(), []); assert.deepEqual(f.pending(), []);
  assert.equal(readdirSync(f.dir).includes('aws-log'), false);
});

test('age failure forbids final and upload', t => {
  const f = fixture(t); const r = f.run({ FAKE_AGE_FAIL: '1' });
  assert.equal(r.status, 4); assert.deepEqual(f.archives(), []); assert.deepEqual(f.pending(), []);
  assert.equal(readdirSync(f.dir).includes('aws-log'), false);
});

test('R2 upload failure keeps ciphertext intact', t => {
  const f = fixture(t); const r = f.run({ FAKE_AWS_FAIL: '1' });
  assert.equal(r.status, 6); assert.equal(f.archives().length, 1); assert.deepEqual(f.pending(), []);
  assert.match(r.stderr, /Local ciphertext kept/);
});

test('HTTP endpoint fails before creating archive', t => {
  const f = fixture(t); const r = f.run({ G03_R2_ENDPOINT: 'http://insecure.invalid' });
  assert.equal(r.status, 2); assert.deepEqual(f.archives(), []);
});

test('fake success with unencrypted output is refused', t => {
  const f = fixture(t); const r = f.run({ FAKE_AGE_WRONG_FORMAT: '1' });
  assert.equal(r.status, 4); assert.deepEqual(f.archives(), []); assert.deepEqual(f.pending(), []);
  assert.equal(readdirSync(f.dir).includes('aws-log'), false);
});

test('refuses root aliases before any install or permission mutation', t => {
  const f = fixture(t);
  f.mock('install', 'printf called > "$FAKE_INSTALL_LOG"\nexit 99');
  for (const path of ['/', '/.', '/tmp/..', '//']) {
    const r = f.run({ G03_BACKUP_DIR: path, FAKE_INSTALL_LOG: join(f.dir, 'install-log') });
    assert.equal(r.status, 2, path + ': ' + r.stderr);
    assert.equal(existsSync(join(f.dir, 'install-log')), false);
  }
});

test('requires an existing private owned canonical directory without chmod', t => {
  const f = fixture(t);
  assert.equal(f.run({ G03_BACKUP_DIR: join(f.dir, 'missing') }).status, 2);
  chmodSync(f.backup, 0o755);
  assert.equal(f.run().status, 2);
  assert.equal(statSync(f.backup).mode & 0o777, 0o755);
  chmodSync(f.backup, 0o700);
  const alias = join(f.dir, 'alias'); symlinkSync(f.backup, alias);
  assert.equal(f.run({ G03_BACKUP_DIR: alias }).status, 2);
});

test('publishes 0600 ciphertext within 0700 and transfers no partial or clear file', t => {
  const f = fixture(t); const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statSync(f.backup).mode & 0o777, 0o700);
  assert.equal(statSync(join(f.backup, f.archives()[0])).mode & 0o777, 0o600);
  const upload = readFileSync(f.env.FAKE_AWS_LOG, 'utf8');
  assert.match(upload, /\.dmp\.age/);
  assert.doesNotMatch(upload, /\.part(?:\s|$)|\.dmp(?:\s|$)/);
});

test('forced filename collision preserves the old archive and forbids upload', t => {
  const f = fixture(t);
  const partial = join(f.backup, 'collision.part');
  const final = join(f.backup, 'collision.dmp.age');
  writeFileSync(final, 'OLD_CIPHERTEXT', { mode: 0o600 });
  f.mock('mktemp', ': > "$FAKE_PARTIAL"\nchmod 600 "$FAKE_PARTIAL"\nprintf "%s\\n" "$FAKE_PARTIAL"');
  const r = f.run({ FAKE_PARTIAL: partial });
  assert.equal(r.status, 5, r.stderr);
  assert.equal(readFileSync(final, 'utf8'), 'OLD_CIPHERTEXT');
  assert.deepEqual(f.pending(), []);
  assert.equal(existsSync(f.env.FAKE_AWS_LOG), false);
});

test('an actual held flock excludes a second producer', async t => {
  const f = fixture(t);
  const holder = spawn('bash', ['-c', 'exec 9>"$1/.g03.lock"; flock -n 9 || exit; printf ready; read -r release', 'lock-holder', f.backup], { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => { holder.stdout.once('data', resolve); holder.once('error', reject); holder.once('exit', code => reject(new Error('lock holder exited: ' + code))); });
    const r = f.run();
    assert.equal(r.status, 3, r.stderr);
    assert.deepEqual(f.archives(), []);
    assert.equal(existsSync(f.env.FAKE_AWS_LOG), false);
  } finally {
    const done = new Promise(resolve => holder.once('exit', resolve));
    holder.stdin.end('release\n'); await done;
  }
});

test('a symlink lock is refused without modifying its target', t => {
  const f = fixture(t); const target = join(f.dir, 'unrelated-file');
  writeFileSync(target, 'KEEP');
  symlinkSync(target, join(f.backup, '.g03.lock'));
  assert.equal(f.run().status, 2);
  assert.equal(readFileSync(target, 'utf8'), 'KEEP');
});
