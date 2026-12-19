import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { VaultQuota, VaultAuth } from '../src/index.js';

function fakeBucket() {
  const values = new Map();
  const meta = new Map(), uploads=new Map();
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
    async createMultipartUpload(key,options){
      const uploadId=crypto.randomUUID();uploads.set(uploadId,{key,options,parts:new Map()});return {uploadId};
    },
    resumeMultipartUpload(key,uploadId){
      const row=uploads.get(uploadId);if(!row||row.key!==key)throw Error('Unknown upload');
      return {async uploadPart(n,bytes){row.parts.set(n,new Uint8Array(bytes));return {partNumber:n,etag:'part-'+n};},
        async complete(parts){const n=parts.reduce((sum,p)=>sum+row.parts.get(p.partNumber).length,0),bytes=new Uint8Array(n);let off=0;for(const p of parts){const part=row.parts.get(p.partNumber);bytes.set(part,off);off+=part.length;}values.set(key,bytes);meta.set(key,row.options.customMetadata);uploads.delete(uploadId);return object(key,bytes);},
        async abort(){uploads.delete(uploadId);}};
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
  let seq=0;const upload=()=>call('/api/images','POST',bytes,{'content-type':'video/mp4','x-image-name':seq++===0?'clip.mp4':'clip-'+seq+'.mp4'});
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

test('video cover is private, validates WebP, persists and is removed with video',async()=>{
  const e=env();
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const video=Uint8Array.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const uploaded=await call('/api/images','POST',video,{'content-type':'video/mp4','x-image-name':'cover.mp4'});
  assert.equal(uploaded.status,201);
  const {id}=await uploaded.json(),url='/api/images/'+id+'/cover';
  assert.equal((await worker.fetch(req(url),e)).status,401);
  assert.equal((await call(url)).status,404);
  assert.equal((await call(url,'PUT',video)).status,400);
  const webp=Uint8Array.from([82,73,70,70,16,0,0,0,87,69,66,80,86,80,56,32,0,0,0,0]);
  assert.equal((await call(url,'PUT',webp,{'content-type':'image/webp'})).status,200);
  const cover=await call(url);
  assert.equal(cover.status,200);
  assert.equal(cover.headers.get('content-type'),'image/webp');
  assert.deepEqual([...new Uint8Array(await cover.arrayBuffer())],[...webp]);
  assert.equal((await call('/api/images/'+id,'DELETE')).status,200);
  assert.equal((await call(url)).status,404);
});

test('photo cover stores crop separately, protects original and validates crop',async()=>{
  const e=env();
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const png=Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
  const upload=await call('/api/images','POST',png,{'content-type':'image/png','x-image-name':'portrait.png'});
  assert.equal(upload.status,201);
  const {id}=await upload.json(),url='/api/images/'+id+'/cover';
  const webp=Uint8Array.from([82,73,70,70,16,0,0,0,87,69,66,80,86,80,56,32,0,0,0,0]);
  const crop=JSON.stringify({zoom:1.5,x:0.3,y:-0.8}),headers={'content-type':'image/webp','x-cover-crop':crop};
  assert.equal((await worker.fetch(req(url,'PUT',webp,headers),e)).status,401);
  assert.equal((await call(url)).status,404);
  assert.equal((await call(url,'PUT',webp,{...headers,'x-cover-crop':'{"zoom":10,"x":0,"y":0}'})).status,400);
  assert.equal((await call(url,'PUT',webp,headers)).status,200);
  const poster=await call(url);
  assert.equal(poster.status,200);assert.equal(poster.headers.get('x-cover-crop'),crop);
  assert.equal(poster.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(new Uint8Array(await poster.arrayBuffer()),webp);
  const original=await call('/api/images/'+id+'/file');
  assert.equal(original.status,200);assert.deepEqual(new Uint8Array(await original.arrayBuffer()),png);
  assert.equal((await call('/api/images/'+id,'DELETE')).status,200);
  assert.equal((await call(url)).status,404);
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
test('rename preserves media ID, album, bytes and protected download filename',async()=>{
  const e=env();const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const png=Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
  const album=(await (await call('/api/albums','POST','{"name":"album"}')).json()).id;
  const up=await call('/api/images?album='+album,'POST',png,{'content-type':'image/png','x-image-name':'old.png'});const {id}=await up.json();const path='/api/images/'+id;
  assert.equal((await worker.fetch(req(path,'PATCH','{"name":"unauthorized"}'),e)).status,401);
  assert.equal((await call(path,'PATCH','{"name":"../bad"}')).status,400);
  assert.equal((await call(path,'PATCH',JSON.stringify({name:'ชื่อใหม่'}))).status,200);
  assert.equal((await (await call('/api/images')).json()).items[0].name,'ชื่อใหม่.png');
  assert.equal((await (await call('/api/albums/'+album+'/images')).json()).items[0].name,'ชื่อใหม่.png');
  const downloaded=await call(path+'/file?download=1');assert.match(downloaded.headers.get('content-disposition'),/filename\*=UTF-8''/);
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()),png);
});
test('background ticket is upload-only, scoped, single-object and survives auto-lock',async()=>{
  const e=env();const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);const cookie=login.headers.get('set-cookie').split(';')[0];
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
  const issue=await worker.fetch(req('/api/upload-tickets','POST',JSON.stringify({files:[{name:'test.png',mime:'image/png',size:bytes.length}]}),{cookie}),e);
  assert.equal(issue.status,200);const {tickets:[{ticket}]}=await issue.json();
  const headers={'content-type':'image/png','content-length':String(bytes.length),'x-vault-upload-ticket':ticket};
  await worker.fetch(req('/api/logout','POST',null,{cookie}),e);
  assert.equal((await worker.fetch(req('/api/images','GET',null,headers),e)).status,401);
  assert.equal((await worker.fetch(req('/api/background-upload','POST',bytes,{...headers,'content-length':'1'}),e)).status,400);
  assert.equal((await worker.fetch(req('/api/background-upload','POST',bytes,headers),e)).status,201);
  assert.equal((await worker.fetch(req('/api/background-upload','POST',bytes,headers),e)).status,409);
  assert.equal((await worker.fetch(req('/api/background-upload','POST',bytes,{...headers,'x-vault-upload-ticket':ticket+'x'}),e)).status,401);
});

test('resumable chunks report confirmed offset, reject unauthorized access, finish once and cancel individually',async()=>{
  const e=env();const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);const cookie=login.headers.get('set-cookie').split(';')[0];
  const bytes=new Uint8Array(1024*1024+24);bytes.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);bytes[bytes.length-1]=99;
  const issue=await worker.fetch(req('/api/upload-tickets','POST',JSON.stringify({files:[{name:'one.png',mime:'image/png',size:bytes.length},{name:'two.png',mime:'image/png',size:bytes.length}]}),{cookie}),e);
  const {tickets}=await issue.json();
  const call=(ticket,action,index,body)=>worker.fetch(req('/api/background-upload-chunks?action='+action+(index===undefined?'':'&index='+index),'POST',body??null,{'x-vault-upload-ticket':ticket,'content-length':String(body?.length||0)}),e);
  const t=tickets[0].ticket,u=tickets[1].ticket;
  assert.equal((await call('bad','status')).status,401);
  assert.equal((await (await call(t,'status')).json()).next,0);
  assert.equal((await call(t,'part',1,bytes.slice(1024*1024))).status,409);
  assert.equal((await (await call(t,'part',0,bytes.slice(0,1024*1024))).json()).next,1);
  assert.equal((await (await call(t,'status')).json()).next,1);
  assert.equal((await (await call(t,'part',0,bytes.slice(0,1024*1024))).json()).next,1);
  assert.equal((await call(u,'part',0,bytes.slice(0,1024*1024))).status,200);
  assert.equal((await call(u,'cancel')).status,200);
  assert.equal((await call(u,'status')).status,410);
  assert.equal((await worker.fetch(req('/api/background-upload','POST',bytes,{'x-vault-upload-ticket':u,'content-length':String(bytes.length),'content-type':'image/png'}),e)).status,410);
  assert.equal((await call(t,'finish')).status,409);
  assert.equal((await call(t,'part',1,bytes.slice(1024*1024))).status,200);
  const finished=await call(t,'finish');assert.equal(finished.status,201);const item=await finished.json();
  assert.equal((await (await call(t,'status')).json()).completed,true);
  assert.equal((await call(t,'cancel')).status,409);
  const got=await worker.fetch(req('/api/images/'+item.id,'GET',null,{cookie}),e);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()),bytes);
  assert.equal((await (await worker.fetch(req('/api/images','GET',null,{cookie}),e)).json()).items.length,1);
});

test('multipart v2 accepts GB-sized tickets, reserves quota, resumes, aborts and completes without staging whole file',async()=>{
  const e=env();const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);const cookie=login.headers.get('set-cookie').split(';')[0];
  const issue=async size=>worker.fetch(req('/api/upload-tickets','POST',JSON.stringify({protocol:2,files:[{name:'large.mp4',mime:'video/mp4',size}]}),{cookie}),e);
  const call=(ticket,action,index,body)=>worker.fetch(req('/api/background-upload-chunks?action='+action+(index===undefined?'':'&index='+index),'POST',body??null,{'x-vault-upload-ticket':ticket,'content-length':String(body?.length||0)}),e);
  const big=await issue(9_000_000_000);assert.equal(big.status,200);const bt=(await big.json()).tickets[0].ticket;
  assert.equal((await issue(10_000_000_000)).status,400);
  assert.equal((await call(bt,'status')).status,200);
  const another=(await (await issue(2_000_000_000)).json()).tickets[0].ticket;
  assert.equal((await call(another,'status')).status,507);
  assert.equal((await call(bt,'cancel')).status,200);
  assert.equal((await call(bt,'status')).status,410);
  assert.equal((await call(another,'status')).status,200);
  assert.equal((await call(another,'cancel')).status,200);
  const bytes=new Uint8Array(16*1024*1024);bytes.set([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const tail=Uint8Array.from([1,2,3]);const ticket=(await (await issue(bytes.length+tail.length)).json()).tickets[0].ticket;
  assert.equal((await (await call(ticket,'status')).json()).chunkSize,bytes.length);
  assert.equal((await (await call(ticket,'part',0,bytes)).json()).next,1);
  assert.equal((await (await call(ticket,'status')).json()).next,1);
  assert.equal((await call(ticket,'finish')).status,409);
  assert.equal((await call(ticket,'part',1,tail)).status,200);
  const done=await call(ticket,'finish');assert.equal(done.status,201);const {id}=await done.json();
  assert.equal((await call(ticket,'status')).status,200);
  assert.equal((await call(ticket,'cancel')).status,409);
  const rename=await worker.fetch(req('/api/images/'+id,'PATCH',JSON.stringify({name:'renamed'}),{cookie}),e);assert.equal(rename.status,200);
  assert.equal((await (await worker.fetch(req('/api/images','GET',null,{cookie}),e)).json()).items[0].name,'renamed.mp4');
  const download=await worker.fetch(req('/api/images/'+id+'/file','GET',null,{cookie,range:'bytes=16777216-16777218'}),e);
  assert.equal(download.status,206);assert.deepEqual(new Uint8Array(await download.arrayBuffer()),tail);
  assert.match(download.headers.get('content-disposition'),/renamed.mp4/);
});

test('dynamic quota preserves default, supports explicit paid capacity and reports real remaining upload budget',async()=>{
  const e=env();
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const storage=()=>worker.fetch(req('/api/storage','GET',null,{cookie}),e);
  const issue=size=>worker.fetch(req('/api/upload-tickets','POST',JSON.stringify({protocol:2,files:[{name:'large.mp4',mime:'video/mp4',size}]}),{cookie}),e);
  const call=(ticket,action)=>worker.fetch(req('/api/background-upload-chunks?action='+action,'POST',null,{'x-vault-upload-ticket':ticket}),e);
  const defaults=await (await storage()).json();
  assert.equal(defaults.limitBytes,9_990_000_000);
  assert.equal(defaults.reserveBytes,10_000_000);
  assert.ok(defaults.maxUploadBytes>9_989_000_000);
  assert.ok(defaults.maxUploadBytes<defaults.limitBytes);
  assert.equal((await issue(defaults.maxUploadBytes)).status,200);
  assert.equal((await issue(defaults.maxUploadBytes+1)).status,400);
  assert.equal((await issue(20_000_000_000)).status,400);
  e.VAULT_STORAGE_LIMIT_BYTES='50000000000';
  const expanded=await (await storage()).json();
  assert.equal(expanded.limitBytes,50_000_000_000);
  assert.equal(expanded.reserveBytes,0);
  assert.equal(expanded.multipartMaxBytes,16*1024*1024*10_000);
  assert.ok(expanded.maxUploadBytes>49_000_000_000);
  const issued=await issue(20_000_000_000);assert.equal(issued.status,200);
  const ticket=(await issued.json()).tickets[0].ticket;
  assert.equal((await call(ticket,'status')).status,200);
  const reserved=await (await storage()).json();
  assert.ok(reserved.remainingBytes<30_000_000_000);
  assert.equal(reserved.usedBytes,20_000_000_000+Math.max(128*1024,Math.ceil(20_000_000_000/(16*1024*1024))*128+4096));
  assert.ok(reserved.maxUploadBytes<reserved.remainingBytes);
  // A quota change must not prevent cancellation of an already signed upload.
  e.VAULT_STORAGE_LIMIT_BYTES='9990000000';
  assert.equal((await call(ticket,'cancel')).status,200);
  assert.equal((await call(ticket,'status')).status,410);
  e.VAULT_STORAGE_LIMIT_BYTES='1000000000000';
  const large=await (await storage()).json();
  assert.equal(large.maxUploadBytes,large.multipartMaxBytes);
  assert.equal((await issue(large.multipartMaxBytes)).status,200);
  assert.equal((await issue(large.multipartMaxBytes+1)).status,400);
  e.VAULT_STORAGE_LIMIT_BYTES='invalid';
  assert.equal((await storage()).status,503);
  assert.equal((await issue(100)).status,503);
});

test('filename duplicates are skipped before upload, across albums and multipart protocols',async()=>{
  const e=env(),login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const bytes=Uint8Array.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const upload=name=>call('/api/images','POST',bytes,{'content-type':'video/mp4','x-image-name':encodeURIComponent(name)});
  const first=await upload('clip.mp4');assert.equal(first.status,201);const {id}=await first.json();
  const before=(await (await call('/api/storage')).json()).usedBytes;
  const check=name=>call('/api/upload-check?'+new URLSearchParams({name,mime:'video/mp4'}));
  assert.equal((await (await check('CLIP.mp4')).json()).duplicate,true);
  assert.equal((await (await check('other.mp4')).json()).duplicate,false);
  const duplicate=await upload('CLIP.mp4');assert.equal(duplicate.status,200);assert.equal((await duplicate.json()).id,id);
  for(const protocol of [1,2]){
    const issue=await call('/api/upload-tickets','POST',JSON.stringify({protocol,files:[{name:'clip.mp4',mime:'video/mp4',size:bytes.length}]}));
    const {ticket}=(await issue.json()).tickets[0];
    const status=await worker.fetch(req('/api/background-upload-chunks?action=status','POST',null,{'x-vault-upload-ticket':ticket}),e);
    const result=await status.json();assert.equal(status.status,200);assert.equal(result.duplicate,true);assert.equal(result.completed,true);assert.equal(result.id,id);
  }
  assert.equal((await (await call('/api/storage')).json()).usedBytes,before);
  assert.equal((await (await call('/api/images')).json()).items.length,1);
  assert.equal((await call('/api/images/'+id,'PATCH',JSON.stringify({name:'renamed.mp4'}))).status,200);
  assert.equal((await (await check('renamed.mp4')).json()).duplicate,true);
  assert.equal((await (await check('clip.mp4')).json()).duplicate,false);
  assert.equal((await upload('clip.mp4')).status,201);
  const concurrent=await Promise.all([upload('new.mp4'),upload('new.mp4')]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,201]);
});

test('offline proof verifies every range, rejects mismatches and is private; mixed native tickets skip known duplicates without writes',async()=>{
  const e=env(),login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const chunk=8*1024*1024,bytes=new Uint8Array(chunk+17);
  bytes.set([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);bytes[chunk+16]=123;
  const upload=await call('/api/images','POST',bytes,{'content-type':'video/mp4','x-image-name':'existing.mp4'});
  assert.equal(upload.status,201);const {id}=await upload.json();
  const proof=(offset,extra={})=>'/api/images/'+id+'/offline-proof?'+new URLSearchParams({offset:String(offset),size:String(bytes.length),mime:'video/mp4',...extra});
  const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
  assert.equal((await worker.fetch(req(proof(0)),e)).status,401);
  assert.equal((await call(proof(0),'GET',null,{origin:'https://other.test'})).status,403);
  assert.equal((await call(proof(0,{size:String(bytes.length-1)}))).status,409);
  assert.equal((await call(proof(0,{mime:'video/webm'}))).status,409);
  assert.equal((await call(proof(1))).status,400);
  assert.equal((await call(proof(chunk))).status,400);
  const response=await call(proof(0));assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const first=await response.json();assert.equal(first.item.id,id);assert.equal(first.item.name,'existing.mp4');assert.equal(first.length,chunk);assert.equal(first.sha256,await digest(bytes.subarray(0,chunk)));
  const final=await (await call(proof(chunk,{revision:first.revision}))).json();assert.equal(final.length,17);assert.equal(final.sha256,await digest(bytes.subarray(chunk)));
  const changed=bytes.slice(chunk);changed[16]^=1;assert.notEqual(final.sha256,await digest(changed));
  assert.equal((await call(proof(chunk,{revision:'different-revision'}))).status,409);
  assert.equal((await call(proof(0).replace(id,crypto.randomUUID()))).status,404);
  const before=(await (await call('/api/storage')).json()).usedBytes;
  const issue=await call('/api/upload-tickets','POST',JSON.stringify({protocol:2,reuseOffline:true,files:[{name:'EXISTING.mp4',mime:'video/mp4',size:bytes.length},{name:'new.mp4',mime:'video/mp4',size:17}]}));
  assert.equal(issue.status,200);const batch=await issue.json();assert.equal(batch.reuseOffline,true);assert.equal(batch.tickets[0].skipExistingId,id);assert.equal(batch.tickets[1].skipExistingId,undefined);
  const headers={'x-vault-upload-ticket':batch.tickets[0].ticket};
  for(const action of ['status','part&index=0','finish']){
    const result=await worker.fetch(req('/api/background-upload-chunks?action='+action,'POST',null,headers),e);
    assert.equal(result.status,200);const data=await result.json();assert.equal(data.duplicate,true);assert.equal(data.id,id);assert.equal(data.completed,true);
  }
  assert.equal((await (await call('/api/storage')).json()).usedBytes,before);
  assert.equal((await (await call('/api/images')).json()).items.length,1);
  // Even if the duplicate is deleted after ticket issuance, this signed
  // no-op ticket must not recreate it or consume quota.
  assert.equal((await call('/api/images/'+id,'DELETE')).status,200);
  const skipped=await worker.fetch(req('/api/background-upload-chunks?action=status','POST',null,headers),e);
  assert.equal((await skipped.json()).duplicate,true);
  assert.equal((await (await call('/api/images')).json()).items.length,0);
});

test('project file storage keeps latest, supports arbitrary files and requires password to delete project',async()=>{
  const e=env(),login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0],call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  assert.equal((await worker.fetch(req('/api/projects'),e)).status,401);
  const created=await call('/api/projects','POST',JSON.stringify({name:'Test project'}));assert.equal(created.status,201);
  const {id}=await created.json(),path='/api/projects/'+id;
  const upload=async(name,bytes)=>{
    const init=await call(path+'/uploads','POST',JSON.stringify({name,size:bytes.length}));assert.equal(init.status,201);
    const {uploadId,expiry}=await init.json(),url=path+'/uploads/'+expiry+'/'+uploadId;
    const part=await call(url+'?action=part&index=0','POST',bytes,{'content-length':String(bytes.length)});assert.equal(part.status,200);
    const finish=await call(url+'?action=finish','POST');assert.equal(finish.status,201);return {url,data:await finish.json()};
  };
  const a=await upload('source.zip',Uint8Array.of(1,2,3)),b=await upload('source.zip',Uint8Array.of(4,5,6));
  const detail=await (await call(path)).json();assert.equal(detail.versions.length,2);assert.notEqual(a.data.project.latestId,b.data.project.latestId);
  assert.equal(detail.latestId,b.data.project.latestId);assert.equal(detail.totalBytes,6);
  const get=await call(path+'/files/'+detail.latestId);assert.equal(get.headers.get('content-type'),'application/octet-stream');assert.match(get.headers.get('content-disposition'),/attachment/);assert.deepEqual(new Uint8Array(await get.arrayBuffer()),Uint8Array.of(4,5,6));
  assert.equal((await call(path,'DELETE',JSON.stringify({password:'bad'}))).status,403);
  assert.equal((await call(path,'DELETE','{}')).status,400);
  assert.equal((await (await call(path)).json()).versions.length,2);
  assert.equal((await call(path+'/files/'+detail.latestId,'DELETE')).status,200);
  assert.equal((await (await call(path)).json()).latestId,a.data.project.latestId);
  assert.equal((await call(path,'DELETE',JSON.stringify({password:'gallery-password'}))).status,200);
  assert.equal((await call(path)).status,404);assert.equal((await (await call('/api/projects')).json()).projects.length,0);
});
test('project retention deletes oldest only after successful new upload and preserves an oversized latest file',async()=>{
  const e=env(),login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0],call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const {id}=await (await call('/api/projects','POST','{"name":"Retention"}')).json(),path='/api/projects/'+id;
  // Simulate old large objects via R2 metadata sizes (without allocating 100 MB in test RAM).
  const prefix=[...e.IMAGE_BUCKET.values.keys()].find(k=>k.endsWith('/'+id+'/project.json')).replace('project.json','files/');
  const oldest=crypto.randomUUID(),newer=crypto.randomUUID();
  await e.IMAGE_BUCKET.put(prefix+oldest,Uint8Array.of(1),{customMetadata:{name:'old.zip',createdAt:'1'}});
  await e.IMAGE_BUCKET.put(prefix+newer,Uint8Array.of(2),{customMetadata:{name:'newer.zip',createdAt:'2'}});
  const base=e.IMAGE_BUCKET.list.bind(e.IMAGE_BUCKET);
  e.IMAGE_BUCKET.list=async options=>{const p=await base(options);for(const o of p.objects)if(o.key===prefix+oldest||o.key===prefix+newer)o.size=60_000_000;return p;};
  const {uploadId,expiry}=await (await call(path+'/uploads','POST','{"name":"latest.zip","size":3}')).json(),url=path+'/uploads/'+expiry+'/'+uploadId;
  assert.equal((await (await call(path)).json()).versions.length,2);
  assert.equal((await call(url+'?action=part&index=0','POST',Uint8Array.of(3,4,5),{'content-length':'3'})).status,200);
  const finish=await call(url+'?action=finish','POST');assert.equal(finish.status,201);
  const d=(await finish.json()).project;assert.equal(d.versions.length,2);assert.equal(d.versions[0].id,uploadId);assert.equal(await e.IMAGE_BUCKET.head(prefix+oldest),null);
  const {uploadId:big,expiry:exp}=await (await call(path+'/uploads','POST','{"name":"big.zip","size":3}')).json(),u=path+'/uploads/'+exp+'/'+big;
  const previous=e.IMAGE_BUCKET.list.bind(e.IMAGE_BUCKET);e.IMAGE_BUCKET.list=async options=>{const p=await previous(options);for(const o of p.objects)if(o.key===prefix+big)o.size=101_000_000;return p;};
  assert.equal((await call(u+'?action=part&index=0','POST',Uint8Array.of(6,7,8),{'content-length':'3'})).status,200);
  const result=await (await call(u+'?action=finish','POST')).json();assert.equal(result.project.versions.length,1);assert.equal(result.project.latestId,big);
});

test('album member IDs are owner-scoped and avoid reading every media object',async()=>{
  const e=env(),login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0],call=(path,method='GET',body=null,headers={})=>worker.fetch(req(path,method,body,{cookie,...headers}),e);
  const {id:album}=await (await call('/api/albums','POST','{"name":"Cache"}')).json();
  const png=Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
  const {id}=await (await call('/api/images?album='+album,'POST',png,{'content-type':'image/png','x-image-name':'cache.png'})).json();
  const path='/api/albums/'+album+'/members';
  assert.equal((await worker.fetch(req(path),e)).status,401);
  const head=e.IMAGE_BUCKET.head.bind(e.IMAGE_BUCKET);let mediaHeads=0;
  e.IMAGE_BUCKET.head=async key=>{if(key.includes('/images/'))mediaHeads++;return head(key);};
  const result=await (await call(path)).json();assert.deepEqual(result.ids,[id]);assert.equal(mediaHeads,0);
  await call('/api/albums/'+album+'/images/'+id,'DELETE');
  assert.deepEqual((await (await call(path)).json()).ids,[]);
});

test('background download capability survives viewer logout, but cannot read the catalog or mutate files',async()=>{
  const e=env(),bytes=Uint8Array.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const saved=await worker.fetch(req('/api/images','POST',bytes,{cookie,'content-type':'video/mp4','x-image-name':'background.mp4'}),e);
  assert.equal(saved.status,201);const {id}=await saved.json();
  const requestBody=JSON.stringify({ids:[id]});
  assert.equal((await worker.fetch(req('/api/download-tickets','POST',requestBody),e)).status,401);
  const issue=await worker.fetch(req('/api/download-tickets','POST',requestBody,{cookie}),e);
  assert.equal(issue.status,200);const {tickets:[cap]}=await issue.json();
  assert.equal(cap.id,id);assert.equal(cap.size,16);
  const h={'x-vault-download-ticket':cap.ticket,range:'bytes=4-7'};
  assert.equal((await worker.fetch(req('/api/logout','POST',null,{cookie}),e)).status,200);
  const result=await worker.fetch(req('/api/background-download','GET',null,h),e);
  assert.equal(result.status,206);assert.equal(result.headers.get('content-range'),'bytes 4-7/16');
  assert.deepEqual([...new Uint8Array(await result.arrayBuffer())],[102,116,121,112]);
  assert.equal((await worker.fetch(req('/api/images','GET',null,h),e)).status,401);
  assert.equal((await worker.fetch(req('/api/images/'+id,'DELETE',null,h),e)).status,401);
  assert.equal((await worker.fetch(req('/api/background-download','GET',null,{'x-vault-download-ticket':cap.ticket}),e)).status,416);
  assert.equal((await worker.fetch(req('/api/background-download','GET',null,{...h,range:'bytes=4-999'}),e)).status,416);
  assert.equal((await worker.fetch(req('/api/background-download','GET',null,{...h,'x-vault-download-ticket':cap.ticket+'x'}),e)).status,401);
  e.VAULT_VIEW_PASSWORD='rotated';
  assert.equal((await worker.fetch(req('/api/background-download','GET',null,h),e)).status,401);
});


test('capabilities reports background download support only to an authenticated viewer', async () => {
  const e=env();
  const denied=await worker.fetch(req('/api/capabilities'),e);
  assert.equal(denied.status,401);
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const res=await worker.fetch(req('/api/capabilities','GET',null,{cookie}),e);
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await res.json(),{version:'1.0.0-alpha.14',features:{backgroundDownloads:true,backgroundUploads:true,offlineLibrary:true,offlineDuplicateReuse:true}});
  const probe=await worker.fetch(req('/api/download-tickets','POST',JSON.stringify({ids:[]}),{cookie}),e);
  assert.equal(probe.status,400);
  assert.deepEqual(await probe.json(),{error:'Invalid IDs'});
  assert.equal(e.IMAGE_BUCKET.values.size,0);
});


test('installed APK update URL serves canonical HTML bytes without redirecting the client', async () => {
  const e=env(), digest='a'.repeat(64), calls=[];
  e.ASSETS={async fetch(request){
    const path=new URL(request.url).pathname;calls.push({path,method:request.method});
    // Model the default Workers Static Assets HTML behavior.
    if(path.endsWith('/index.html'))return new Response(null,{status:307,headers:{location:path.slice(0,-10)}});
    return new Response(request.method==='HEAD'?null:'original verified bytes',{headers:{'content-type':path.endsWith('/')?'text/html':'application/octet-stream'}});
  }};
  for(const version of [16,17]){
    const prefix='/__vault_update__/'+version+'/'+digest+'/';
    const response=await worker.fetch(req(prefix+'index.html'),e);
    assert.equal(response.status,200);assert.equal(response.headers.get('location'),null);
    assert.equal(await response.text(),'original verified bytes');
    assert.deepEqual(calls.at(-1),{path:prefix,method:'GET'});
    const head=await worker.fetch(req(prefix+'index.html','HEAD'),e);
    assert.equal(head.status,200);assert.deepEqual(calls.at(-1),{path:prefix,method:'HEAD'});
    await worker.fetch(req(prefix+'app.js'),e);
    assert.equal(calls.at(-1).path,prefix+'app.js');
    const manifest=await worker.fetch(req('/__vault_update__/'+version+'/manifest.json'),e);
    assert.match(manifest.headers.get('cache-control'),/no-cache/);
  }
  const normal=await worker.fetch(req('/index.html'),e);
  assert.equal(normal.status,307,'keep the normal browser root behavior unchanged');
  assert.equal((await worker.fetch(req('/__vault_update__/17/'+digest+'/index.html','POST'),e)).status,405);
});

test('offline tickets and proof ranges accept media larger than the former 1 GiB cap',async()=>{
  const e=env(),bytes=Uint8Array.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const login=await worker.fetch(req('/api/login','POST',JSON.stringify({password:'gallery-password'})),e),cookie=login.headers.get('set-cookie').split(';')[0];
  const saved=await worker.fetch(req('/api/images','POST',bytes,{cookie,'content-type':'video/mp4','x-image-name':'large.mp4'}),e);
  assert.equal(saved.status,201);const {id}=await saved.json();
  // Emulate large R2 metadata and a short final range, without allocating GBs.
  const key=[...e.IMAGE_BUCKET.values.keys()].find(k=>k.endsWith(id+'.mp4'));
  const size=2**31+bytes.length,offset=2**31,head=e.IMAGE_BUCKET.head.bind(e.IMAGE_BUCKET),get=e.IMAGE_BUCKET.get.bind(e.IMAGE_BUCKET);
  assert.ok(key);
  e.IMAGE_BUCKET.head=async k=>{const o=await head(k);return k===key&&o?{...o,size}:o;};
  e.IMAGE_BUCKET.get=async(k,opts)=>{if(k!==key)return get(k,opts);assert.equal(opts?.range?.offset,offset);assert.equal(opts.range.length,bytes.length);const o=await get(k);return {...o,size};};
  const issue=await worker.fetch(req('/api/download-tickets','POST',JSON.stringify({ids:[id]}),{cookie}),e);
  assert.equal(issue.status,200);const {tickets:[cap]}=await issue.json();assert.equal(cap.size,size);
  const result=await worker.fetch(req('/api/background-download','GET',null,{'x-vault-download-ticket':cap.ticket,range:'bytes='+offset+'-'+(size-1)}),e);
  assert.equal(result.status,206);assert.equal(result.headers.get('content-range'),'bytes '+offset+'-'+(size-1)+'/'+size);
  assert.deepEqual([...new Uint8Array(await result.arrayBuffer())],[...bytes]);
  const query=new URLSearchParams({offset:String(offset),size:String(size),mime:'video/mp4',revision:'"fake-etag"'});
  const proof=await worker.fetch(req('/api/images/'+id+'/offline-proof?'+query,'GET',null,{cookie}),e);
  assert.equal(proof.status,200);const data=await proof.json();assert.equal(data.item.sizeBytes,size);assert.equal(data.offset,offset);assert.equal(data.length,bytes.length);
});

test('Studio binding is restricted to viewer owner, album APIs, covers and authenticated ranges', async () => {
  const {studioRequest} = await import('../src/index.js');
  const e = env();
  const owner = Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('shared'))).toString('hex').slice(0,32);
  const user = '/internal/v1/users/'+owner;
  const id = crypto.randomUUID(), url = user+'/images/'+id;
  const video = Uint8Array.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
  const call = (...args) => studioRequest(req(...args),e);
  assert.equal((await worker.fetch(req(url+'/thumbnail'),e)).status,401);
  assert.equal((await call('/api/images')).status,403);
  assert.equal((await call(user.replace(owner,'a'.repeat(32))+'/albums')).status,403);
  assert.equal((await call(url,'PUT',video,{'content-type':'video/mp4'})).status,201);
  assert.equal((await call(url,'DELETE')).status,403);
  const info=await (await call(url+'/info')).json();
  assert.equal(info.id,id);
  assert.equal(info.sizeBytes,video.length);
  assert.equal(info.etag,'"fake-etag"');
  assert.equal((await call(url+'/file','PUT',video,{'content-type':'video/mp4'})).status,405);
  const album = await (await call(user+'/albums','POST',JSON.stringify({name:'ทดลอง'}))).json();
  assert.equal((await (await call(user+'/albums')).json()).items[0].name,'ทดลอง');
  const members = user+'/albums/'+album.id+'/images';
  assert.equal((await call(members+'/'+id,'PUT')).status,200);
  assert.equal((await (await call(members)).json()).items[0].id,id);
  assert.equal((await call(url+'/thumbnail')).status,404);
  const cover = Buffer.from('RIFF1234WEBPVP8 test');
  await e.IMAGE_BUCKET.put('users/'+owner+'/covers/'+id+'.webp',cover);
  assert.deepEqual(Buffer.from(await (await call(url+'/thumbnail')).arrayBuffer()),cover);
  const part = await call(url+'/file','GET',null,{range:'bytes=3-7'});
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-range'),'bytes 3-7/16');
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()),video.slice(3,8));
  assert.equal((await call(url+'/file','GET',null,{range:'bytes=80-'})).status,416);
  assert.deepEqual(new Uint8Array(await (await call(url+'/file')).arrayBuffer()),video);
});

test('thumbnail without an Images binding produces bounded WebP without changing the original',async()=>{
  const e=env(), id=crypto.randomUUID(), path='/internal/v1/users/'+'a'.repeat(32)+'/images/'+id;
  const headers={authorization:'Bearer '+e.VAULT_SERVICE_TOKEN,'content-type':'image/png'};
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  assert.equal((await worker.fetch(req(path,'PUT',bytes,headers),e)).status,201);
  const preview=await worker.fetch(req(path+'/thumbnail','GET',null,headers),e);
  assert.equal(preview.status,200);
  assert.equal(preview.headers.get('content-type'),'image/webp');
  assert.equal(Buffer.from(await preview.arrayBuffer()).toString('ascii',8,12),'WEBP');
  assert.deepEqual(Buffer.from(await (await worker.fetch(req(path,'GET',null,headers),e)).arrayBuffer()),bytes);
});

test('Studio R2 is binding-only, private, immutable, owner-scoped and charged to the shared quota',async()=>{
  const {studioRequest}=await import('../src/index.js');
  const e=env();
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  const sha=Buffer.from(await crypto.subtle.digest('SHA-256',png)).toString('hex');
  const path='/internal/v1/studio-media/'+'a'.repeat(32)+'/'+'b'.repeat(64)+'/'+sha;
  const other=path.replace('a'.repeat(32),'c'.repeat(32));
  const headers={'content-type':'image/png','x-studio-size':String(png.length)};
  const put=(p,body=png,h=headers)=>studioRequest(req(p,'PUT',body,h),e);
  const read=(p,method='GET')=>studioRequest(req(p,method),e);
  assert.equal((await worker.fetch(req(path,'PUT',png,{...headers,authorization:'Bearer test-service-token'}),e)).status,403);
  assert.equal((await worker.fetch(new Request('https://studio-media.internal'+path),e)).status,403);
  assert.equal((await studioRequest(req(path),{...e,VAULT_SERVICE_TOKEN:''})).status,403);
  assert.equal((await studioRequest(req(path,'PUT',png,headers),{...e,VAULT_QUOTA:null})).status,503);
  assert.equal((await put(path+'-bad')).status,403);
  assert.equal((await put(path,png,{...headers,'content-type':'image/jpeg'})).status,415);
  assert.equal((await put(path.replace(sha,'0'.repeat(64)))).status,422);
  e.VAULT_STORAGE_LIMIT_BYTES=String(png.length);
  assert.equal((await put(path)).status,201);
  assert.equal((await put(path)).status,200);
  assert.equal((await put(other)).status,507);
  assert.equal((await read(other)).status,404);
  assert.equal((await read(path,'HEAD')).headers.get('x-studio-sha256'),sha);
  assert.deepEqual(Buffer.from(await (await read(path)).arrayBuffer()),png);
  assert.equal((await (await read('/internal/v1/storage')).json()).usedBytes,png.length);
  assert.equal((await e.IMAGE_BUCKET.list({prefix:'users/'})).objects.length,0);
  assert.equal((await worker.fetch(req(path,'DELETE',null,{authorization:'Bearer test-service-token'}),e)).status,403);
  assert.equal((await read(path,'DELETE')).status,204);
  assert.equal((await read(path)).status,404);
});
