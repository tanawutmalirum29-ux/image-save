import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {decodeKeystore, prepareAndroidSigning} from '../scripts/prepare-android-signing.mjs';

const script = fileURLToPath(new URL('../scripts/prepare-android-signing.mjs', import.meta.url));
const sample = Buffer.alloc(32, 0xa5);
sample.writeUInt32BE(0xfeedfeed, 0); sample.writeUInt32BE(2, 4);
const base64 = sample.toString('base64');
const sandbox = t => {
    const dir = mkdtempSync(join(tmpdir(), 'vault-signing-test-'));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    return dir;
};

// Test-only generated keys never leave the operating system temporary directory.
let fixtureDir, jks, pkcs12, certificateOnly;
const fixtureSecrets = {
    ANDROID_STORE_PASSWORD: 'test-store-password',
    ANDROID_KEY_ALIAS: 'test-private-alias',
    ANDROID_KEY_PASSWORD: 'test-key-password',
};
before(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), 'vault-signing-fixture-'));
    for (const type of ['JKS', 'PKCS12']) {
        const path = join(fixtureDir, type + '.keystore');
        const env = {...process.env, ...fixtureSecrets};
        if (type === 'PKCS12') env.ANDROID_KEY_PASSWORD = env.ANDROID_STORE_PASSWORD;
        const result = spawnSync('keytool', ['-genkeypair', '-noprompt', '-storetype', type,
            '-keystore', path, '-storepass:env', 'ANDROID_STORE_PASSWORD', '-keypass:env', 'ANDROID_KEY_PASSWORD',
            '-alias', env.ANDROID_KEY_ALIAS, '-dname', 'CN=Image Vault CI test only', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '1'],
        {env, encoding: 'utf8', timeout: 30000});
        assert.equal(result.status, 0, 'keytool must generate the temporary test fixture');
        if (type === 'JKS') jks = readFileSync(path); else pkcs12 = readFileSync(path);
    }
    const env = {...process.env, ...fixtureSecrets};
    const certFile = join(fixtureDir, 'certificate.cer');
    const certStore = join(fixtureDir, 'certificate-only.jks');
    const exported = spawnSync('keytool', ['-exportcert', '-keystore', join(fixtureDir, 'JKS.keystore'),
        '-storepass:env', 'ANDROID_STORE_PASSWORD', '-alias', env.ANDROID_KEY_ALIAS, '-file', certFile], {env, encoding: 'utf8', timeout: 30000});
    assert.equal(exported.status, 0, 'export the test public certificate');
    const imported = spawnSync('keytool', ['-importcert', '-noprompt', '-storetype', 'JKS', '-keystore', certStore,
        '-storepass:env', 'ANDROID_STORE_PASSWORD', '-alias', env.ANDROID_KEY_ALIAS, '-file', certFile], {env, encoding: 'utf8', timeout: 30000});
    assert.equal(imported.status, 0, 'create a test certificate-only store');
    certificateOnly = readFileSync(certStore);
});
after(() => {if (fixtureDir) rmSync(fixtureDir, {recursive: true, force: true});});

function environment(dir, overrides = {}) {
    const envFile = join(dir, 'github-env');
    writeFileSync(envFile, '# existing environment\n');
    return {...process.env, ...fixtureSecrets, KEYSTORE_B64: jks.toString('base64'), RUNNER_TEMP: dir, GITHUB_ENV: envFile, ...overrides};
}


test('signing decoder accepts original bytes and common copied Base64 formatting', () => {
    const wrapped = base64.match(/.{1,12}/g).join('\r\n');
    for (const input of [base64, base64.replace(/=+$/, ''), '\uFEFF' + wrapped + '\r\n', '  ' + wrapped.replace(/\r\n/g, ' \t\r\n') + ' ',
        '"' + wrapped.replace(/\r\n/g, '\\r\\n') + '"', "'" + base64 + "'", '```base64\n' + wrapped + '\n```', '-----BEGIN CERTIFICATE-----\r\n' + wrapped + '\r\n-----END CERTIFICATE-----', sample.toString('base64url')]) {
        assert.deepEqual(decodeKeystore(input), sample);
    }
    assert.deepEqual(decodeKeystore(jks.toString('base64')), jks);
    assert.deepEqual(decodeKeystore(pkcs12.toString('base64')), pkcs12);
});

test('signing decoder rejects malformed input instead of silently discarding it', () => {
    for (const input of ['', '  ', undefined, 'base64: ' + base64, base64 + '$', base64 + '=', base64.slice(0, -3), 'A', 'AB==',
        'data:application/octet-stream;base64,' + base64, '"' + base64, base64 + '\\x20', 'A'.repeat(2 * 1024 * 1024 + 1), 'not-a-keystore.jks']) {
        assert.throws(() => decodeKeystore(input), /ANDROID_KEYSTORE_BASE64/);
    }
    assert.throws(() => decodeKeystore(Buffer.from('a filename or plain text is not a signing keystore').toString('base64')), /not a JKS or PKCS12/);
});

test('preparation validates a real JKS key, preserves bytes, limits permissions and publishes the path last', t => {
    const dir = sandbox(t), env = environment(dir, {KEYSTORE_B64: '\uFEFF"' + jks.toString('base64').match(/.{1,64}/g).join('\\r\\n') + '"'});
    const result = prepareAndroidSigning(env);
    assert.deepEqual(readFileSync(result.keystorePath), jks);
    assert.equal(statSync(result.keystorePath).mode & 0o777, 0o600);
    assert.equal(readFileSync(env.GITHUB_ENV, 'utf8'), '# existing environment\nANDROID_KEYSTORE_PATH=' + result.keystorePath + '\n');
    assert.deepEqual(readdirSync(dir).sort(), ['github-env', 'vault-release.jks']);
});

test('preparation also validates a real PKCS12 private key', t => {
    const dir = sandbox(t), env = environment(dir, {KEYSTORE_B64: pkcs12.toString('base64'), ANDROID_KEY_PASSWORD: fixtureSecrets.ANDROID_STORE_PASSWORD});
    const result = prepareAndroidSigning(env);
    assert.deepEqual(readFileSync(result.keystorePath), pkcs12);
});

test('wrong store password, alias and private-key password cannot publish signing material', t => {
    for (const overrides of [{ANDROID_STORE_PASSWORD: 'wrong-store-password'}, {ANDROID_KEY_ALIAS: 'absent-alias'}, {ANDROID_KEY_PASSWORD: 'wrong-key-password'}, {KEYSTORE_B64: sample.toString('base64')}]) {
        const dir = sandbox(t), env = environment(dir, overrides);
        assert.throws(() => prepareAndroidSigning(env), /Cannot (open|unlock)/);
        assert.equal(existsSync(join(dir, 'vault-release.jks')), false);
        assert.equal(readFileSync(env.GITHUB_ENV, 'utf8'), '# existing environment\n');
        assert.deepEqual(readdirSync(dir), ['github-env']);
    }
});

test('a certificate-only alias cannot be used as a release signing key', t => {
    const dir = sandbox(t), env = environment(dir, {KEYSTORE_B64: certificateOnly.toString('base64')});
    assert.throws(() => prepareAndroidSigning(env), /does not identify a private signing key/);
    assert.equal(existsSync(join(dir, 'vault-release.jks')), false);
    assert.equal(readFileSync(env.GITHUB_ENV, 'utf8'), '# existing environment\n');
});

test('missing secrets and a stale output path fail without overwriting existing files', t => {
    const dir = sandbox(t), env = environment(dir);
    assert.throws(() => prepareAndroidSigning({...env, ANDROID_KEY_PASSWORD: ''}), /Missing signing secret: ANDROID_KEY_PASSWORD/);
    const original = join(dir, 'original');
    writeFileSync(original, 'do not replace');
    symlinkSync(original, join(dir, 'vault-release.jks'));
    assert.throws(() => prepareAndroidSigning(env), /Unable to prepare/);
    assert.equal(readFileSync(original, 'utf8'), 'do not replace');
    assert.equal(readFileSync(env.GITHUB_ENV, 'utf8'), '# existing environment\n');
});

test('CLI failure reports a safe diagnosis and never echoes secret input or keytool output', t => {
    const dir = sandbox(t), marker = 'private-input-that-must-never-be-logged';
    const env = environment(dir, {KEYSTORE_B64: marker, ANDROID_STORE_PASSWORD: marker + '-store', ANDROID_KEY_ALIAS: marker + '-alias', ANDROID_KEY_PASSWORD: marker + '-key'});
    const result = spawnSync(process.execPath, [script], {env, encoding: 'utf8', timeout: 30000});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^::error::ANDROID_KEYSTORE_BASE64/);
    assert.equal((result.stdout + result.stderr).includes(marker), false);
    assert.equal(existsSync(join(dir, 'vault-release.jks')), false);
});
