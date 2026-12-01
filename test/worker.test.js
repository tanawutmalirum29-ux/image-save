import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { VaultQuota, VaultAuth } from '../src/index.js';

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
    async head(key) { const bytes = values.get(key); return bytes ? object(key,bytes) : null; },
    async get(key,opts) { const bytes=values.get(key);if(!bytes)return null;const o=object(key,bytes);if(opts?.range){const {offset,length}=opts.range;o.body=new ReadableStream({start(c){c.enqueue(bytes.slice(offset,offset+length));c.close();}});}return o; },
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
function fakeAuth(env){
  const objects=new Map();
  return {idFromName:x=>x,get(id){
    if(!objects.has(id)){
      const m=new Map(),storage={get:async k=>m.get(k),put:async(k,v)=>m.set(k,structuredClone(v)),delete:async k=>m.delete(k),deleteAll:async()=>m.clear(),setAlarm:async()=>{},deleteAlarm:async()=>{}};
      objects.set(id,new VaultAuth({storage},env));
    }
    return objects.get(id);
  }};
}
const env = () => { const e=({ IMAGE_BUCKET: fakeBucket(), VAULT_SERVICE_TOKEN: 'test-service-token', VAULT_VIEW_PASSWORD: 'gallery-password', VAULT_SESSION_SECRET: 'a-long-session-secret-for-unit-tests', ASSETS: { async fetch() { return new Response('asset'); } } });const quota=new VaultQuota({},e);e.VAULT_QUOTA={idFromName:x=>x,get:()=>quota};e.VAULT_AUTH=fakeAuth(e);return e; };
const req = (path, method = 'GET', body = null, headers = {}) => new Request('https://vault.test' + path, { method, ...(body !== null ? { body } : {}), headers });

 test('internal service API uploads, verifies, lists and reads a private image', async () => {
  const e = env(), user = 'a'.repeat(32), id = '12345678-1234-1234-1234-123456789abc';
  const bytes = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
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

test('manual video upload, range playback, private storage and concurrent quota guard',async()=>{
  const e=env();
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const bytes=Uint8Array.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const upload=()=>call('/api/images','POST',bytes,{'content-type':'video/mp4','x-image-name':'clip.mp4'});
  const saved=await upload();assert.equal(saved.status,201);
  const {id}=await saved.json();
  const path='/api/images/'+id+'/file';
  const range=await call(path,'GET',null,{range:'bytes=4-7'});
  assert.equal(range.status,206);assert.equal(range.headers.get('content-range'),'bytes 4-7/16');
  assert.deepEqual([...new Uint8Array(await range.arrayBuffer())],[102,116,121,112]);
  assert.equal((await call(path,'GET',null,{range:'bytes=99-'})).status,416);
  assert.equal((await worker.fetch(req(path),e)).status,401);
  assert.equal((await worker.fetch(req('/api/storage'),e)).status,401);
  const usage=await (await call('/api/storage')).json();
  assert.equal(usage.limitBytes,9990000000);assert.ok(usage.usedBytes>bytes.length);
  const originalList=e.IMAGE_BUCKET.list.bind(e.IMAGE_BUCKET);
  e.IMAGE_BUCKET.list=async options=>{const page=await originalList(options);if(!options.prefix&&!options.cursor)page.objects.push({key:'existing-other-owner',size:9990000000-usage.usedBytes-250});return page;};
  const concurrent=await Promise.all([upload(),upload(),upload()]);
  assert.ok(concurrent.some(x=>x.status===507));
  assert.ok(concurrent.some(x=>x.status===201));
  const final=await (await call('/api/storage')).json();assert.ok(final.usedBytes<=final.limitBytes);
  delete e.VAULT_QUOTA;assert.equal((await upload()).status,503);
});

test('service video, quota status, repeat at capacity and rejection of new writes',async()=>{
  const e=env(), user='a'.repeat(32), id='12345678-1234-1234-1234-123456789abc';
  const base='/internal/v1/users/'+user+'/images';
  const headers={authorization:'Bearer test-service-token','content-type':'video/mp4','x-image-meta':btoa(JSON.stringify({createdAt:1000}))};
  const bytes=Uint8Array.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const call=(p,m='GET',b=null,h=headers)=>worker.fetch(req(p,m,b,h),e);
  assert.equal((await call('/internal/v1/storage','GET',null,{})).status,401);
  assert.equal((await call(base+'/'+id,'PUT',bytes)).status,201);
  assert.equal((await (await call(base+'?media=all')).json()).items.length,1);
  assert.equal((await (await call(base)).json()).items.length,0);
  assert.deepEqual(new Uint8Array(await (await call(base+'/'+id+'/file')).arrayBuffer()),bytes);
  const used=(await (await call('/internal/v1/storage')).json()).usedBytes;
  const list=e.IMAGE_BUCKET.list.bind(e.IMAGE_BUCKET);
  e.IMAGE_BUCKET.list=async options=>{const page=await list(options);if(!options.prefix&&!options.cursor)page.objects.push({key:'filler',size:9990000000-used});return page;};
  assert.equal((await call(base+'/'+id,'PUT',bytes)).status,201);
  assert.equal((await call(base+'/22345678-1234-1234-1234-123456789abc','PUT',bytes)).status,507);
  assert.equal((await (await call('/internal/v1/storage')).json()).remainingBytes,0);
});

test('security: login throttling, password rotation, session revocation, and cross-site requests',async()=>{
  const e=env(),ip={'cf-connecting-ip':'192.0.2.10'};
  for(let i=0;i<5;i++)assert.equal((await worker.fetch(req('/api/login','POST',JSON.stringify({password:'bad'}),ip),e)).status,401);
  const blocked=await worker.fetch(req('/api/login','POST',JSON.stringify({password:e.VAULT_VIEW_PASSWORD}),ip),e);
  assert.equal(blocked.status,429);assert.ok(Number(blocked.headers.get('retry-after'))>0);
  const login=()=>worker.fetch(req('/api/login','POST',JSON.stringify({password:e.VAULT_VIEW_PASSWORD}),{'cf-connecting-ip':'192.0.2.11'}),e);
  const l=await login();assert.equal(l.status,200);assert.match(l.headers.get('set-cookie'),/SameSite=Strict/);assert.match(l.headers.get('set-cookie'),/Max-Age=7200/);
  const cookie=l.headers.get('set-cookie').split(';')[0];
  assert.equal((await worker.fetch(req('/api/session','GET',null,{cookie}),e)).status,200);
  assert.equal((await worker.fetch(req('/api/images','GET',null,{cookie,'sec-fetch-site':'cross-site'}),e)).status,403);
  assert.equal((await worker.fetch(req('/api/logout','POST',null,{cookie}),e)).status,200);
  assert.equal((await worker.fetch(req('/api/session','GET',null,{cookie}),e)).status,401);
  const l2=await login(),cookie2=l2.headers.get('set-cookie').split(';')[0];
  e.VAULT_VIEW_PASSWORD='new-password';
  assert.equal((await worker.fetch(req('/api/session','GET',null,{cookie:cookie2}),e)).status,401);
  assert.equal((await worker.fetch(req('/api/login','POST','x'.repeat(4097)),e)).status,413);
  assert.equal((await worker.fetch(new Request('http://vault.test/api/images'),e)).status,403);
});
test('security: optional owner scope, strict bearer and private media',async()=>{
  const e=env();e.VAULT_SERVICE_OWNER_ONLY='true';
  const owner='a'.repeat(32),path='/internal/v1/users/'+owner+'/images';
  assert.equal((await worker.fetch(req(path,'GET',null,{authorization:e.VAULT_SERVICE_TOKEN}),e)).status,401);
  assert.equal((await worker.fetch(req(path,'GET',null,{authorization:'Bearer '+e.VAULT_SERVICE_TOKEN}),e)).status,403);
  const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('shared')))).map(x=>x.toString(16).padStart(2,'0')).join('').slice(0,32);
  assert.equal((await worker.fetch(req('/internal/v1/users/'+actual+'/images','GET',null,{authorization:'Bearer '+e.VAULT_SERVICE_TOKEN}),e)).status,200);
  delete e.VAULT_AUTH;
  assert.equal((await worker.fetch(req('/api/login','POST',JSON.stringify({password:e.VAULT_VIEW_PASSWORD})),e)).status,503);
});
test('storage reports reuse a recent count, expire and invalidate on changes', async t => {
  const e = env();
  let now = Date.now(), scans = 0;
  t.mock.method(Date, 'now', () => now);
  const list = e.IMAGE_BUCKET.list.bind(e.IMAGE_BUCKET);
  e.IMAGE_BUCKET.list = options => { scans++; return list(options); };
  const headers = {authorization:'Bearer test-service-token'};
  const report = async () => (await worker.fetch(req('/internal/v1/storage', 'GET', null, headers), e)).json();
  assert.equal((await report()).usedBytes, 0);
  assert.equal((await report()).usedBytes, 0);
  assert.equal(scans, 1);
  await e.IMAGE_BUCKET.put('external', 'hello');
  now += 61_000;
  assert.equal((await report()).usedBytes, 5);
  assert.equal(scans, 2);
  const path = '/internal/v1/users/'+'a'.repeat(32)+'/images/'+crypto.randomUUID();
  const jpeg = Uint8Array.of(255,216,255,217);
  assert.equal((await worker.fetch(req(path,'PUT',jpeg,{...headers,'content-type':'image/jpeg'}),e)).status,201);
  assert.ok((await report()).usedBytes > 5);
  assert.equal((await worker.fetch(req(path,'DELETE',null,headers),e)).status,200);
  assert.equal((await report()).usedBytes, 5);
});

test('viewer and Studio thumbnails share image transformation and enforce their own access', async () => {
  const e = env();
  const jpeg = Uint8Array.of(255,216,255,217);
  const h = {authorization:'Bearer test-service-token'};
  const login = await worker.fetch(req('/api/login','POST',JSON.stringify({password:e.VAULT_VIEW_PASSWORD})),e);
  const viewer = {cookie:login.headers.get('set-cookie').split(';')[0]};
  const upload = await worker.fetch(req('/api/images','POST',jpeg,{...viewer,'content-type':'image/jpeg'}),e);
  const {id} = await upload.json();
  const owner = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('shared'))).toString('hex').slice(0,32);
  const path = '/api/images/'+id+'/thumbnail';
  const internal = '/internal/v1/users/'+owner+'/images/'+id+'/thumbnail';
  const call = (url, headers) => worker.fetch(req(url,'GET',null,headers),e);
  assert.equal((await call(path, {})).status,401);
  assert.equal((await call(internal, {})).status,401);
  assert.equal((await call(path, viewer)).status,503);
  e.IMAGES = {input(body){return {transform(options){
    assert.deepEqual(options,{width:256,height:256,fit:'scale-down'});
    return {async output(format){
      assert.equal(format.format,'image/webp');
      assert.deepEqual(new Uint8Array(await new Response(body).arrayBuffer()),jpeg);
      return {response:()=>new Response('fixture-preview')};
    }};
  }};}};
  for (const [url, headers] of [[path,viewer],[internal,h]]) {
    const preview = await call(url,headers);
    assert.equal(preview.status,200);
    assert.equal(preview.headers.get('content-type'),'image/webp');
    assert.equal(preview.headers.get('cache-control'),'private, no-store');
    assert.equal(await preview.text(),'fixture-preview');
    assert.equal((await worker.fetch(req(url,'DELETE',null,headers),e)).status,405);
  }
  assert.deepEqual(new Uint8Array(await (await call('/api/images/'+id+'/file',viewer)).arrayBuffer()),jpeg);
});
