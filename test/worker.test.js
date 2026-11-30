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
    async delete(key) { for (const k of [key].flat()) { values.delete(k); meta.delete(k); } },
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

test('browser upload and albums require authentication, preserve originals, and isolate owners', async () => {
  const e=env();
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  assert.equal((await worker.fetch(req('/api/albums','POST','{"name":"x"}'),e)).status,401);
  assert.equal((await call('/api/albums','POST','{"name":"x"}',{origin:'https://other.test'})).status,403);
  const created=await call('/api/albums','POST',JSON.stringify({name:'รูปส่วนตัว'}));
  assert.equal(created.status,201);
  const album=(await created.json()).id;
  const base='/api/albums/'+album;
  assert.equal((await call('/api/images','POST',new Uint8Array([1,2,3]),{'content-type':'image/png'})).status,415);
  const png=Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
  const uploaded=await call('/api/images?album='+album,'POST',png,{'content-type':'image/png','x-image-name':encodeURIComponent('ภาพ.png')});
  assert.equal(uploaded.status,201);
  const {id}=await uploaded.json();
  const img='/api/images/'+id;
  const member=base+'/images/'+id;
  assert.equal((await (await call(base+'/images')).json()).items[0].name,'ภาพ.png');
  assert.equal((await (await call('/api/images')).json()).items.length,1);
  assert.equal((await call(base,'PATCH',JSON.stringify({name:'ใหม่'}))).status,200);
  assert.equal((await (await call('/api/albums')).json()).items[0].name,'ใหม่');
  assert.equal((await call(member,'DELETE')).status,200);
  assert.equal((await (await call(base+'/images')).json()).items.length,0);
  assert.equal((await call(img)).status,200);
  assert.equal((await call(member,'PUT')).status,200);
  assert.equal((await call(member,'PUT')).status,200);
  assert.equal((await (await call(base+'/images')).json()).items.length,1);
  assert.equal((await worker.fetch(req(img),e)).status,401);
  assert.equal((await call(base,'DELETE')).status,200);
  assert.equal((await call(img)).status,200);
  assert.equal((await call(base+'/images')).status,404);
  assert.deepEqual([...new Uint8Array(await (await call(img)).arrayBuffer())],[...png]);
  assert.equal((await call(img,'DELETE')).status,200);
  assert.equal((await call(img)).status,404);
});
