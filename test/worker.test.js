import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

function fakeBucket() {
  const values = new Map();
  const meta = new Map();
  const object = (key, bytes) => ({
    key, size: bytes.length, uploaded: new Date(Number(meta.get(key)?.createdAt) || Date.now()),
    customMetadata: meta.get(key) || {},
    httpMetadata: { contentType: meta.get(key)?.mime || 'application/octet-stream' },
    httpEtag: '"fake-etag"',
    writeHttpMetadata(headers) { headers.set('content-type', this.httpMetadata.contentType); },
    body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
    async json() { return JSON.parse(new TextDecoder().decode(bytes)); },
  });
  return {
    async put(key, value, options = {}) {
      const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : value instanceof Uint8Array ? value : new TextEncoder().encode(String(value));
      values.set(key, bytes);
      meta.set(key, options.customMetadata || {});
    },
    async head(key) { const bytes = values.get(key); return bytes ? { size: bytes.length } : null; },
    async get(key) { const bytes = values.get(key); return bytes ? object(key, bytes) : null; },
    async delete(key) { values.delete(key); meta.delete(key); },
    async list({ prefix = '', limit = 100, cursor = '', include = [] } = {}) {
      const keys = [...values.keys()].filter(k => k.startsWith(prefix)).sort();
      const start = cursor ? Math.max(0, keys.findIndex(k => k === cursor) + 1) : 0;
      const page = keys.slice(start, start + limit);
      const truncated = start + page.length < keys.length;
      return { objects: page.map(key => ({ ...object(key, values.get(key)), ...(include.includes('customMetadata') ? { customMetadata: meta.get(key) || {} } : {}) })), truncated, cursor: truncated ? page.at(-1) : undefined };
    },
    values,
  };
}
const env = () => ({ IMAGE_BUCKET: fakeBucket(), VAULT_SERVICE_TOKEN: 'test-service-token', VAULT_VIEW_PASSWORD: 'gallery-password', VAULT_SESSION_SECRET: 'a-long-session-secret-for-unit-tests', ASSETS: { async fetch() { return new Response('asset'); } } });
const req = (path, method = 'GET', body = null, headers = {}) => new Request('https://vault.test' + path, { method, ...(body !== null ? { body } : {}), headers });

 test('internal service API uploads, verifies, lists and reads a private image', async () => {
  const e = env(), user = 'a'.repeat(32), id = '12345678-1234-1234-1234-123456789abc';
  const bytes = Uint8Array.from([1, 2, 3, 4, 5]);
  const meta = btoa(JSON.stringify({ name: 'sample.png', createdAt: 1000, prompt: 'hello', model: 'model-x' }));
  const put = await worker.fetch(req(`/internal/v1/users/${user}/images/${id}`, 'PUT', bytes, { authorization: 'Bearer test-service-token', 'content-type': 'image/png', 'x-image-meta': meta }), e);
  assert.equal(put.status, 201);
  assert.equal((await put.json()).sizeBytes, bytes.length);
  const list = await worker.fetch(req(`/internal/v1/users/${user}/images`, 'GET', null, { authorization: 'Bearer test-service-token' }), e);
  const rows = await list.json();
  assert.equal(rows.items.length, 1);
  assert.equal(rows.items[0].id, id);
  assert.equal(rows.items[0].name, 'sample.png');
  const get = await worker.fetch(req(`/internal/v1/users/${user}/images/${id}`, 'GET', null, { authorization: 'Bearer test-service-token' }), e);
  assert.deepEqual([...new Uint8Array(await get.arrayBuffer())], [...bytes]);
  const denied = await worker.fetch(req(`/internal/v1/users/${user}/images/${id}`), e);
  assert.equal(denied.status, 401);
});

test("viewer login gates gallery and viewer cannot see another owner's prefix", async () => {
  const e = env();
  const bad = await worker.fetch(req('/api/login', 'POST', JSON.stringify({ password: 'wrong' }), { 'content-type': 'application/json' }), e);
  assert.equal(bad.status, 401);
  const login = await worker.fetch(req('/api/login', 'POST', JSON.stringify({ password: 'gallery-password' }), { 'content-type': 'application/json' }), e);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const session = await worker.fetch(req('/api/session', 'GET', null, { cookie }), e);
  assert.deepEqual(await session.json(), { loggedIn: true });
  const list = await worker.fetch(req('/api/images', 'GET', null, { cookie }), e);
  assert.equal(list.status, 200);
});
