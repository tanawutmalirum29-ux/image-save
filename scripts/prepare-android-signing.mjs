import {appendFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const MAX_KEYSTORE_BYTES = 1024 * 1024;
class SigningError extends Error {}
const invalidEncoding = () => new SigningError('ANDROID_KEYSTORE_BASE64 is not valid Base64. Copy the complete Base64 contents of the existing keystore into that secret.');

/** Remove common copy formatting, never arbitrary characters from signing data. */
export function decodeKeystore(input) {
    if (typeof input !== 'string' || input.length > MAX_KEYSTORE_BYTES * 2) throw invalidEncoding();
    let value = input.trim();
    // Windows certutil uses this exact envelope even for an encoded keystore.
    const certutil = /^-----BEGIN CERTIFICATE-----\s*\r?\n([\s\S]*?)\r?\n-----END CERTIFICATE-----$/i.exec(value);
    if (certutil) value = certutil[1].trim();
    const fence = /^```(?:base64|text)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(value);
    if (fence) value = fence[1].trim();
    if (value.length >= 2 && ((value[0] === '"' && value.at(-1) === '"') || (value[0] === "'" && value.at(-1) === "'"))) value = value.slice(1, -1);
    value = value.replace(/\\[rnt]/g, '').replace(/[\s\uFEFF]/gu, '');
    if (!value || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(value) || (/[+\/]/.test(value) && /[-_]/.test(value))) throw invalidEncoding();
    value = value.replace(/-/g, '+').replace(/_/g, '/');
    const bare = value.replace(/=+$/, '');
    if (bare.length % 4 === 1 || (value.includes('=') && (value.length % 4 !== 0 || value.length - bare.length !== (4 - bare.length % 4) % 4))) throw invalidEncoding();
    const bytes = Buffer.from(bare, 'base64');
    if (!bytes.length || bytes.length > MAX_KEYSTORE_BYTES || bytes.toString('base64').replace(/=+$/, '') !== bare) throw invalidEncoding();
    const jks = bytes.length >= 12 && bytes.readUInt32BE(0) === 0xfeedfeed && [1, 2].includes(bytes.readUInt32BE(4));
    // PKCS#12 is a DER SEQUENCE. keytool below validates its complete structure.
    const pkcs12 = bytes.length >= 16 && bytes[0] === 0x30 && (bytes[1] < 0x80 || (bytes[1] >= 0x81 && bytes[1] <= 0x84));
    if (!jks && !pkcs12) throw new SigningError('Decoded ANDROID_KEYSTORE_BASE64 is not a JKS or PKCS12 keystore. Use the existing signing keystore file, not its filename or a certificate.');
    return bytes;
}

function keytool(args, env) {
    const result = spawnSync('keytool', ['-J-Duser.language=en', '-J-Duser.country=US', ...args], {
        env, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error || result.status !== 0) return null;
    return result.stdout;
}

/** Validate the user's existing key before exposing its path to later CI steps. */
export function prepareAndroidSigning(env = process.env) {
    for (const [variable, secret] of [
        ['KEYSTORE_B64', 'ANDROID_KEYSTORE_BASE64'],
        ['ANDROID_STORE_PASSWORD', 'ANDROID_STORE_PASSWORD'],
        ['ANDROID_KEY_ALIAS', 'ANDROID_KEY_ALIAS'],
        ['ANDROID_KEY_PASSWORD', 'ANDROID_KEY_PASSWORD'],
    ]) {
        if (typeof env[variable] !== 'string' || !env[variable].length) throw new SigningError(`Missing signing secret: ${secret}.`);
    }
    for (const variable of ['RUNNER_TEMP', 'GITHUB_ENV']) {
        if (!env[variable] || !isAbsolute(env[variable]) || /[\r\n]/.test(env[variable])) throw new SigningError(`A valid ${variable} path is required for release signing.`);
    }
    const bytes = decodeKeystore(env.KEYSTORE_B64);
    const keystorePath = join(resolve(env.RUNNER_TEMP), 'vault-release.jks');
    let created = false, scratch;
    try {
        // Exclusive creation refuses a stale file or symlink instead of following it.
        writeFileSync(keystorePath, bytes, {flag: 'wx', mode: 0o600});
        created = true;
        const sharedArgs = ['-keystore', keystorePath, '-storepass:env', 'ANDROID_STORE_PASSWORD', '-alias', env.ANDROID_KEY_ALIAS];
        const listing = keytool(['-list', '-v', ...sharedArgs], env);
        if (listing === null) throw new SigningError('Cannot open the existing signing keystore or alias. Check ANDROID_KEYSTORE_BASE64, ANDROID_STORE_PASSWORD and ANDROID_KEY_ALIAS.');
        if (!/Entry type: PrivateKeyEntry\b/.test(listing)) throw new SigningError('ANDROID_KEY_ALIAS does not identify a private signing key in the existing keystore.');
        scratch = mkdtempSync(join(resolve(env.RUNNER_TEMP), 'vault-signing-check-'));
        // A temporary CSR exercises the private key/password without modifying the keystore.
        if (keytool(['-certreq', ...sharedArgs, '-keypass:env', 'ANDROID_KEY_PASSWORD', '-file', join(scratch, 'check.csr')], env) === null) {
            throw new SigningError('Cannot unlock the existing private signing key. Check ANDROID_KEY_PASSWORD for ANDROID_KEY_ALIAS.');
        }
        appendFileSync(env.GITHUB_ENV, `ANDROID_KEYSTORE_PATH=${keystorePath}\n`, {encoding: 'utf8'});
        return {keystorePath};
    } catch (error) {
        if (created) rmSync(keystorePath, {force: true});
        if (error instanceof SigningError) throw error;
        throw new SigningError('Unable to prepare the existing Android signing key. Check the runner temporary directory and signing configuration.');
    } finally {
        bytes.fill(0);
        if (scratch) rmSync(scratch, {recursive: true, force: true});
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        prepareAndroidSigning();
        process.stdout.write('Existing Android signing key validated.\n');
    } catch (error) {
        const message = error instanceof SigningError ? error.message : 'Unable to prepare Android release signing.';
        process.stderr.write(`::error::${message}\n`);
        process.exitCode = 1;
    }
}
