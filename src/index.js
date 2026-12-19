import { dimensions, thumbnail } from './thumbnail.js';
const IMAGE_TYPES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
]);
const VIDEO_TYPES = new Map([['video/mp4','mp4'],['video/webm','webm'],['video/quicktime','mov']]);
const MEDIA_TYPES = new Map([...IMAGE_TYPES,...VIDEO_TYPES]);
const DEFAULT_STORAGE_LIMIT = 9_990_000_000;
const FREE_STORAGE = 10_000_000_000;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // legacy buffered endpoint
const MULTIPART_CHUNK = 16 * 1024 * 1024;
const MULTIPART_MAX_PARTS = 10_000; // Cloudflare R2 multipart protocol limit
const MAX_MULTIPART_BYTES = MULTIPART_CHUNK * MULTIPART_MAX_PARTS;
const MULTIPART_RESERVE = 128 * 1024;
const MULTIPART_INIT_OVERHEAD = 4096;
// Default protects the free storage allowance. Paid capacity is an explicit owner setting.
function storageLimit(env) {
  const raw=env.VAULT_STORAGE_LIMIT_BYTES;
  if(raw===undefined||raw===null||raw==='')return DEFAULT_STORAGE_LIMIT;
  if(!/^\d+$/.test(String(raw)))throw Error('Invalid VAULT_STORAGE_LIMIT_BYTES');
  const n=Number(raw);
  if(!Number.isSafeInteger(n)||n<1)throw Error('Invalid VAULT_STORAGE_LIMIT_BYTES');
  return n;
}
function multipartReserve(size){
  // Include enough space for growing part ETag metadata; preserve alpha.7 reservations.
  return Math.max(MULTIPART_RESERVE,Math.ceil(size/MULTIPART_CHUNK)*128+MULTIPART_INIT_OVERHEAD);
}
function maxMultipartForBudget(budget){
  let low=0,high=Math.min(MAX_MULTIPART_BYTES,Math.max(0,budget));
  while(low<high){
    const mid=low+Math.ceil((high-low)/2);
    if(mid+multipartReserve(mid)+MULTIPART_INIT_OVERHEAD<=budget)low=mid;
    else high=mid-1;
  }
  return low;
}
function storageInfo(env,usedBytes){
  const limitBytes=storageLimit(env),remainingBytes=Math.max(0,limitBytes-usedBytes);
  return {usedBytes,limitBytes,freeBytes:FREE_STORAGE,reserveBytes:Math.max(0,FREE_STORAGE-limitBytes),remainingBytes,multipartMaxBytes:MAX_MULTIPART_BYTES,maxUploadBytes:maxMultipartForBudget(remainingBytes)};
}
const MULTIPART_TTL = 6 * 60 * 60;
const OFFLINE_TTL = 8 * 60 * 60, OFFLINE_PART = 256 * 1024;
const OFFLINE_PROOF_CHUNK = 8 * 1024 * 1024;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_RE = /^[a-f0-9]{32}$/;
const SESSION_COOKIE = 'image_vault_session';
const SESSION_SECONDS = 2 * 60 * 60;
const LOGIN_WINDOW_MS=15*60*1000;
const LOGIN_MAX_FAILURES=5;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy':'same-origin', 'referrer-policy':'no-referrer', 'x-frame-options':'DENY', ...extra },
});
const utf8 = new TextEncoder();
const hex = bytes => [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, '0')).join('');
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const unb64url = value => {
  const text = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(text + '='.repeat((4 - text.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
};
const safeText = (value, max = 180) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function constantTimeEqual(a, b) {
  const x = utf8.encode(String(a || ''));
  const y = utf8.encode(String(b || ''));
  let diff = x.length ^ y.length;
  const size = Math.max(x.length, y.length, 1);
  for (let i = 0; i < size; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function signSession(secret, payload) {
  const body = b64url(utf8.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8.encode(body));
  return `${body}.${b64url(signature)}`;
}
async function sessionSecret(env){
  return hex(await crypto.subtle.sign('HMAC',await hmacKey(env.VAULT_SESSION_SECRET),utf8.encode('vault-session-v2:'+env.VAULT_VIEW_PASSWORD)));
}
async function sessionPayload(request,env){
  if(!env.VAULT_VIEW_PASSWORD||!env.VAULT_SESSION_SECRET)return null;
  const token=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(SESSION_COOKIE+'='))?.slice(SESSION_COOKIE.length+1)||'';
  if(token.length>1024)return null;
  const [body,sig,extra]=token.split('.');
  if(!body||!sig||extra)return null;
  try{
    if(!await crypto.subtle.verify('HMAC',await hmacKey(await sessionSecret(env)),unb64url(sig),utf8.encode(body)))return null;
    const p=JSON.parse(new TextDecoder().decode(unb64url(body))),now=Math.floor(Date.now()/1000);
    if(p?.sub!=='image-vault-viewer'||!ID_RE.test(p.sid||'')||!Number.isSafeInteger(p.exp)||!Number.isSafeInteger(p.iat)||p.exp<=now||p.iat>now+5||p.exp-p.iat!==SESSION_SECONDS)return null;
    return p;
  }catch{return null;}
}
async function authCall(env,name,path,body){
  if(!env.VAULT_AUTH)throw Error('Vault authentication binding missing');
  return env.VAULT_AUTH.get(env.VAULT_AUTH.idFromName(name)).fetch(new Request('https://vault-auth.internal/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
}
async function verifySession(request,env){
  const p=await sessionPayload(request,env);if(!p)return false;
  const response=await authCall(env,'session:'+p.sid,'check',{exp:p.exp});
  return response.status===200;
}
async function loginGuard(request,env,password){
  const ip=(request.headers.get('cf-connecting-ip')||'unknown').slice(0,64);
  const hash=hex(await crypto.subtle.sign('HMAC',await hmacKey(env.VAULT_SESSION_SECRET),utf8.encode('vault-login:'+ip)));
  return authCall(env,'login:'+hash,'attempt',{password});
}
const clearCookie=()=>SESSION_COOKIE+'=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0';
async function viewerOwner(env) {
  const login = String(env.VAULT_DEFAULT_LOGIN || 'shared');
  return hex(await crypto.subtle.digest('SHA-256', utf8.encode(login))).slice(0, 32);
}
function serviceAuthorized(request, env) {
  const expected = env.VAULT_SERVICE_TOKEN;
  const match = /^Bearer ([^\s]{1,512})$/i.exec(request.headers.get('authorization') || '');
  return !!expected && !!match && constantTimeEqual(match[1], expected);
}
// Upload-only, single-object capabilities survive UI auto-lock, not password rotation.
async function uploadTicket(request,env){
  if(!env.VAULT_VIEW_PASSWORD||!env.VAULT_SESSION_SECRET)return null;
  const token=request.headers.get('x-vault-upload-ticket')||'';
  if(token.length>2048)return null;
  const [body,sig,extra]=token.split('.');
  if(!body||!sig||extra)return null;
  try{
    if(!await crypto.subtle.verify('HMAC',await hmacKey(await sessionSecret(env)),unb64url(sig),utf8.encode(body)))return null;
    const p=JSON.parse(new TextDecoder().decode(unb64url(body))),now=Math.floor(Date.now()/1000);
    if(!['vault-upload-v1','vault-upload-v2'].includes(p.sub)||!ID_RE.test(p.id)||p.owner!==await viewerOwner(env)||!Number.isSafeInteger(p.exp)||p.exp<=now||p.exp>now+(p.sub==='vault-upload-v2'?MULTIPART_TTL:7200)||!MEDIA_TYPES.has(p.mime)||!Number.isSafeInteger(p.size)||p.size<1||p.size>(p.sub==='vault-upload-v2'?MAX_MULTIPART_BYTES:MAX_VIDEO_BYTES)||(p.album&&!ID_RE.test(p.album))||(p.skipExistingId&&!ID_RE.test(p.skipExistingId)))return null;
    return p;
  }catch{return null;}
}
// Read-only, short-lived capability for one immutable object. It deliberately
// survives UI logout, but cannot list the vault, write files or read another ID.
async function downloadTicket(request,env){
  if(!env.VAULT_VIEW_PASSWORD||!env.VAULT_SESSION_SECRET)return null;
  const token=request.headers.get('x-vault-download-ticket')||'';
  if(!token||token.length>2048)return null;
  const [body,sig,extra]=token.split('.');
  if(!body||!sig||extra)return null;
  try{
    if(!await crypto.subtle.verify('HMAC',await hmacKey(await sessionSecret(env)),unb64url(sig),utf8.encode(body)))return null;
    const p=JSON.parse(new TextDecoder().decode(unb64url(body))),now=Math.floor(Date.now()/1000);
    if(p.sub!=='vault-offline-v1'||!ID_RE.test(p.id||'')||p.owner!==await viewerOwner(env)||!Number.isSafeInteger(p.exp)||p.exp<=now||p.exp>now+OFFLINE_TTL||!Number.isSafeInteger(p.size)||p.size<1||typeof p.etag!=='string'||!p.etag||p.etag.length>256||typeof p.key!=='string'||!p.key.startsWith('users/'+p.owner+'/images/')||!p.key.split('/').pop().match(new RegExp('(?:^|_)'+p.id+'\\.(?:png|jpg|webp|mp4|webm|mov)$','i')))return null;
    return p;
  }catch{return null;}
}

function renamedName(value,mime){
  if(typeof value!=='string'||/[\u0000-\u001f\u007f/\\]/.test(value))return '';
  const name=value.trim(),ext=MEDIA_TYPES.get(mime);
  if(!ext||!name||name==='.'||name==='..')return '';
  const endings=mime==='image/jpeg'?/\.jpe?g$/i:new RegExp('\\.'+ext+'$','i');
  const final=endings.test(name)?name:name.replace(/\.(png|jpe?g|webp|mp4|webm|mov)$/i,'')+'.'+ext;
  return final.length<=180&&final!=='.'+ext?final:'';
}
function objectKey(userId, id, mime, createdAt = Date.now()) {
  const ext = MEDIA_TYPES.get(mime);
  const stamp = String(Math.max(0, Number(createdAt) || Date.now())).padStart(13, '0');
  // Reverse timestamp makes R2's lexicographic listing put newest images first.
  const order = String(9_999_999_999_999 - Number(stamp)).padStart(13, '0');
  return ext ? `users/${userId}/images/${order}_${id}.${ext}` : '';
}
function indexKey(userId, id) { return `users/${userId}/indexes/${id}.json`; }
function videoCoverKey(userId, id) { return `users/${userId}/covers/${id}.webp`; }
async function getObjectKey(bucket, userId, id) {
  const index = await bucket.get(indexKey(userId, id));
  if (index) {
    try { const value = await index.json(); if (typeof value.key === 'string' && value.key.startsWith(`users/${userId}/images/`)) return value.key; } catch { /* stale index falls through */ }
  }
  // Compatibility fallback for any early/manual uploads using the original ID-only key.
  for (const ext of ['png', 'jpg', 'webp', 'mp4', 'webm', 'mov']) {
    const candidate = `users/${userId}/images/${id}.${ext}`;
    if (await bucket.head(candidate)) return candidate;
  }
  return '';
}
function itemFromObject(object) {
  const m = object.customMetadata || {};
  const filename = object.key.split('/').pop();
  const id = filename.includes('_') ? filename.slice(filename.indexOf('_') + 1).replace(/\.(png|jpg|webp|mp4|webm|mov)$/i, '') : filename.replace(/\.(png|jpg|webp|mp4|webm|mov)$/i, '');
  return {
    id,
    mime: m.mime || object.httpMetadata?.contentType || 'application/octet-stream',
    name: m.name || `image-${id.slice(0, 8)}`,
    sizeBytes: object.size,
    createdAt: Number(m.createdAt) || object.uploaded?.getTime?.() || 0,
    archivedAt: Number(m.archivedAt) || object.uploaded?.getTime?.() || 0,
    prompt: m.prompt || '',
    model: m.model || '',
    provider: m.provider || '',
    aspect: m.aspect || '',
    ...(Number(m.width)>0 && Number(m.height)>0 ? {width:Number(m.width),height:Number(m.height)} : {}),
    ...(Number(m.duration)>0 ? {duration:Number(m.duration)} : {}),
  };
}
async function namedItem(bucket,userId,object){
  const item=itemFromObject(object);
  if(object.customMetadata?.multipart==='1'){
    const index=await bucket.head(indexKey(userId,item.id));
    if(index?.customMetadata?.displayName)item.name=index.customMetadata.displayName;
  }
  return item;
}
// Compare display filenames across the entire owner library, including renamed multipart objects.
// Read metadata only; no media bodies or content hashes are needed.
const nameKey=name=>safeText(name,180).normalize('NFC').toLowerCase();
async function findDuplicates(bucket,owner,names,excludeId=''){
  const wanted=new Set(names.map(nameKey).filter(Boolean)),found=new Map();if(!wanted.size)return found;
  const root=`users/${owner}/`,renames=new Map();
  let cursor;
  do{
    const page=await bucket.list({prefix:root+'indexes/',limit:1000,include:['customMetadata'],...(cursor?{cursor}:{})});
    for(const o of page.objects)if(o.customMetadata?.displayName)renames.set(o.key.slice((root+'indexes/').length,-5),o.customMetadata.displayName);
    if(page.truncated&&(!page.cursor||page.cursor===cursor))throw Error('Invalid index cursor');
    cursor=page.truncated?page.cursor:null;
  }while(cursor);
  do{
    const page=await bucket.list({prefix:root+'images/',limit:1000,include:['customMetadata','httpMetadata'],...(cursor?{cursor}:{})});
    for(const o of page.objects){
      const item=itemFromObject(o);
      if(o.customMetadata?.multipart==='1'&&renames.has(item.id))item.name=renames.get(item.id);
      const key=nameKey(item.name);
      if(item.id!==excludeId&&wanted.has(key)&&!found.has(key)){found.set(key,item);if(found.size===wanted.size)return found;}
    }
    if(page.truncated&&(!page.cursor||page.cursor===cursor))throw Error('Invalid media cursor');
    cursor=page.truncated?page.cursor:null;
  }while(cursor);
  return found;
}
async function findDuplicate(bucket,owner,name,excludeId=''){
  return (await findDuplicates(bucket,owner,[name],excludeId)).get(nameKey(name))||null;
}
const duplicateResult=(item,extra={})=>json({duplicate:true,id:item.id,name:item.name,...extra});

// Authenticated, read-only proof for adopting an existing file. Bound each read;
// never transfer media bytes to the device or modify R2 storage. Every range
// must come from the same object revision, including the final short range.
async function offlineProof(bucket,owner,id,url){
  const raw=url.searchParams.get('offset'),size=Number(url.searchParams.get('size')),mime=url.searchParams.get('mime');
  if(raw===null||!/^\d+$/.test(raw)||!Number.isSafeInteger(size)||size<1||!MEDIA_TYPES.has(mime))return json({error:'ข้อมูลตรวจสอบไฟล์ไม่ถูกต้อง'},400);
  const offset=Number(raw),expected=url.searchParams.get('revision');
  if(!Number.isSafeInteger(offset)||offset<0||offset>=size||offset%OFFLINE_PROOF_CHUNK||(!expected&&offset!==0)||(expected&&expected.length>256))return json({error:'ช่วงตรวจสอบไฟล์ไม่ถูกต้อง'},400);
  const key=await getObjectKey(bucket,owner,id),head=key&&await bucket.head(key);
  if(!head||itemFromObject(head).id!==id)return json({error:'ไม่พบไฟล์เดิม'},404);
  const item=await namedItem(bucket,owner,head),revision=head.version||head.httpEtag;
  if(item.sizeBytes!==size||item.mime!==mime)return json({error:'ชื่อซ้ำ แต่ขนาดหรือชนิดไฟล์ไม่ตรงกับคลาวด์'},409);
  if(typeof revision!=='string'||!revision||revision.length>256||(expected&&expected!==revision))return json({error:'ไฟล์บนคลาวด์เปลี่ยนระหว่างตรวจสอบ'},409);
  const length=Math.min(OFFLINE_PROOF_CHUNK,size-offset),object=await bucket.get(key,{range:{offset,length}});
  if(!object)return json({error:'ไม่พบไฟล์เดิม'},404);
  if(object.size!==size||(object.version||object.httpEtag)!==revision||object.httpEtag!==head.httpEtag){try{await object.body?.cancel();}catch{}return json({error:'ไฟล์บนคลาวด์เปลี่ยนระหว่างตรวจสอบ'},409);}
  const bytes=await new Response(object.body).arrayBuffer();
  if(bytes.byteLength!==length)return json({error:'ตรวจสอบข้อมูลไฟล์ไม่สมบูรณ์'},502);
  return json({item,revision,offset,length,sha256:hex(await crypto.subtle.digest('SHA-256',bytes))});
}
async function listObjects(bucket, userId, cursor, limit, imagesOnly = false) {
  const result = await bucket.list({
    prefix: `users/${userId}/images/`,
    limit,
    ...(cursor ? { cursor } : {}),
    include: ['customMetadata', 'httpMetadata'],
  });
  return {
    // Object keys encode reverse timestamps, so R2's default lexicographic order is newest-first.
    items: (await Promise.all(result.objects.map(o=>namedItem(bucket,userId,o)))).filter(x => !imagesOnly || IMAGE_TYPES.has(x.mime)),
    truncated: !!result.truncated,
    cursor: result.truncated ? result.cursor : null,
  };
}
function contentResponse(object, download = false, range = null, displayName = '') {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'private, no-store');
  headers.set('cross-origin-resource-policy','same-origin');
  headers.set('referrer-policy','no-referrer');
  headers.set('x-frame-options','DENY');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', "default-src 'none'; sandbox");
  const fallback=object.key.split('/').pop();
  const name=renamedName(displayName||object.customMetadata?.name,object.customMetadata?.mime)||fallback;
  const encoded=encodeURIComponent(name.toWellFormed()).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
  headers.set('content-disposition',`${download?'attachment':'inline'}; filename="${fallback}"; filename*=UTF-8''${encoded}`);
  headers.set('accept-ranges','bytes');
  headers.set('content-length',String(range ? range.length : object.size));
  if (range) headers.set('content-range',`bytes ${range.offset}-${range.offset+range.length-1}/${object.size}`);
  return new Response(object.body, { headers, status:range?206:200 });
}


async function readMedia(bucket,key,request,download,displayName='') {
  if (!key) return json({error:'ไม่พบไฟล์'},404);
  const raw=request.headers.get('range');
  let range=null;
  if(raw){
    const head=await bucket.head(key);
    if(!head)return json({error:'ไม่พบไฟล์'},404);
    const size=head.size;
    const m=/^bytes=(\d*)-(\d*)$/.exec(raw.trim());
    const invalid=()=>new Response(null,{status:416,headers:{'content-range':'bytes */'+size,'accept-ranges':'bytes','cache-control':'no-store'}});
    if(!m||(!m[1]&&!m[2])||!size)return invalid();
    let start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
    let end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return invalid();
    range={offset:start,length:end-start+1};
  }
  const object=await bucket.get(key,range?{range}:undefined);
  return object?contentResponse(object,download,range,displayName):json({error:'ไม่พบไฟล์'},404);
}
function validImageSignature(mime, b) {
  const matches = (offset, sig) => sig.every((n,i) => b[offset+i] === n);
  if (mime === 'image/png') return b.length >= 24 && matches(0,[137,80,78,71,13,10,26,10]);
  if (mime === 'image/jpeg') return b.length >= 4 && matches(0,[255,216,255]);
  if (mime === 'image/webp') return b.length >= 16 && matches(0,[82,73,70,70]) && matches(8,[87,69,66,80]);
  if (mime === 'video/mp4' || mime === 'video/quicktime') return b.length >= 16 && matches(4,[102,116,121,112]);
  if (mime === 'video/webm') return b.length >= 8 && matches(0,[26,69,223,163]);
  return false;
}
async function storeImage(request, env, userId, id, browserMeta = null, suppliedBytes = null) {
    const mime = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!MEDIA_TYPES.has(mime)) return json({ error: 'รองรับ PNG, JPEG, WebP, MP4, WebM และ MOV' }, 415);
    const maxBytes=VIDEO_TYPES.has(mime)?MAX_VIDEO_BYTES:MAX_IMAGE_BYTES;
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > maxBytes) return json({ error: 'Image exceeds the 50 MB limit' }, 413);
    const bytes = suppliedBytes || await request.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > maxBytes) return json({ error: 'Invalid image size' }, 413);
    if(browserMeta?.expectedSize!==undefined&&bytes.byteLength!==browserMeta.expectedSize)return json({error:'Upload size mismatch'},400);
    let meta = browserMeta || {};
    if (!validImageSignature(mime, new Uint8Array(bytes))) return json({ error: 'ไฟล์ไม่ตรงกับชนิดสื่อ' }, 415);
    if (!browserMeta) { try { meta = JSON.parse(new TextDecoder().decode(unb64url(request.headers.get('x-image-meta') || ''))); } catch { /* optional metadata */ } }
    const metadata = {
      mime,
      name: safeText(meta.name || `media-${id}.${MEDIA_TYPES.get(mime)}`, 180),
      createdAt: String(Math.max(0, Number(meta.createdAt) || Date.now())),
      archivedAt: String(Date.now()),
      prompt: safeText(meta.prompt, 500),
      model: safeText(meta.model, 160),
      provider: safeText(meta.provider, 120),
      aspect: safeText(meta.aspect, 24),
    };
    const [width,height] = dimensions(mime,new Uint8Array(bytes));
    if (width && height) Object.assign(metadata,{width:String(width),height:String(height)});
    const key = objectKey(userId, id, mime, metadata.createdAt);
    if (!key) return json({ error: 'Unsupported image type' }, 415);
    const indexBody=JSON.stringify({key,mime,sizeBytes:bytes.byteLength});
    // Preserve ID uniqueness and reserve only growth for idempotent replacements.
    const existingKey = await getObjectKey(env.IMAGE_BUCKET, userId, id);
    if (existingKey && existingKey !== key) return json({error:'Media ID already exists with different metadata'},409);
    const previous = await env.IMAGE_BUCKET.head(key);
    const previousIndex = await env.IMAGE_BUCKET.head(indexKey(userId,id));
    await env.checkQuota(Math.max(0,bytes.byteLength-(previous?.size||0))+Math.max(0,utf8.encode(indexBody).byteLength-(previousIndex?.size||0)));
    const sha256 = await crypto.subtle.digest('SHA-256', bytes);
    await env.IMAGE_BUCKET.put(key, bytes, {
      sha256, // Ask R2 to verify the received object against the upload checksum.
      httpMetadata: { contentType: mime, cacheControl: 'private, max-age=300' },
      customMetadata: metadata,
    });
    const saved = await env.IMAGE_BUCKET.head(key);
    if (!saved || saved.size !== bytes.byteLength) return json({ error: 'Stored image verification failed' }, 502);
    await env.IMAGE_BUCKET.put(indexKey(userId, id), indexBody, { httpMetadata: { contentType: 'application/json' } });
    const indexCheck = await env.IMAGE_BUCKET.head(indexKey(userId, id));
    if (!indexCheck) return json({ error: 'Image index verification failed' }, 502);
    return json({ id, key, sizeBytes: saved.size, archivedAt: Date.now() }, 201);
}
const albumRoot = owner => `users/${owner}/album-index/`;
const albumKey = (owner,id) => albumRoot(owner) + id + '.json';
const memberRoot = (owner,id) => `users/${owner}/album-members/${id}/`;
const memberKey = (owner,album,id) => memberRoot(owner,album) + id + '.json';
async function saveAlbum(bucket,owner,id,name) {
  await bucket.put(albumKey(owner,id),JSON.stringify({id,name}),{
    httpMetadata:{contentType:'application/json'},customMetadata:{name}
  });
}
async function addMember(bucket,owner,album,id,key) {
  await bucket.put(memberKey(owner,album,id),JSON.stringify({key}),{
    httpMetadata:{contentType:'application/json'},customMetadata:{key}
  });
}
async function handleAlbums(request,env,url,owner) {
  const bucket = env.IMAGE_BUCKET;
  const method = request.method;
  if (url.pathname === '/api/albums') {
    if (method === 'GET') {
      const cursor = url.searchParams.get('cursor');
      const page = await bucket.list({prefix:albumRoot(owner),limit:100,include:['customMetadata'],...(cursor?{cursor}:{})});
      return json({items:page.objects.map(o=>({id:o.key.slice(albumRoot(owner).length,-5),name:o.customMetadata?.name || 'อัลบั้ม'})),cursor:page.truncated?page.cursor:null});
    }
    if (method === 'POST') {
      const body = await request.json().catch(()=>({}));
      const name = safeText(body?.name,80);
      if (!name) return json({error:'กรุณาตั้งชื่ออัลบั้ม'},400);
      const id = crypto.randomUUID();
      await saveAlbum(bucket,owner,id,name);
      return json({id,name},201);
    }
  }
  // Lightweight album membership: the client shares the metadata catalog across albums.
  const membership=/^\/api\/albums\/([0-9a-f-]{36})\/members$/.exec(url.pathname);
  if(membership&&method==='GET'){
    const album=membership[1];if(!ID_RE.test(album)||!(await bucket.head(albumKey(owner,album))))return json({error:'ไม่พบอัลบั้ม'},404);
    const prefix=memberRoot(owner,album),cursor=url.searchParams.get('cursor');
    const page=await bucket.list({prefix,limit:1000,include:['customMetadata'],...(cursor?{cursor}:{})});
    const ids=page.objects.filter(o=>o.customMetadata?.key?.startsWith('users/'+owner+'/images/')).map(o=>o.key.slice(prefix.length,-5)).filter(id=>ID_RE.test(id));
    return json({ids,cursor:page.truncated?page.cursor:null});
  }
  const match = /^\/api\/albums\/([0-9a-f-]{36})(?:\/images(?:\/([0-9a-f-]{36}))?)?$/.exec(url.pathname);
  if (!match || !ID_RE.test(match[1]) || (match[2] && !ID_RE.test(match[2]))) return json({error:'Not found'},404);
  const [,album,id] = match;
  if (!(await bucket.head(albumKey(owner,album)))) return json({error:'ไม่พบอัลบั้ม'},404);
  if (url.pathname.endsWith('/images') && method === 'GET') {
    const cursor = url.searchParams.get('cursor');
    const page = await bucket.list({prefix:memberRoot(owner,album),limit:20,include:['customMetadata'],...(cursor?{cursor}:{})});
    const items = await Promise.all(page.objects.map(async m=>{
      const key = m.customMetadata?.key;
      if (!key || !key.startsWith(`users/${owner}/images/`)) return null;
      const o = await bucket.head(key);
      return o ? namedItem(bucket,owner,o) : null;
    }));
    return json({items:items.filter(Boolean),cursor:page.truncated?page.cursor:null,truncated:!!page.truncated});
  }
  if (id && method === 'PUT') {
    const key = await getObjectKey(bucket,owner,id);
    if (!key || !(await bucket.head(key))) return json({error:'ไม่พบภาพ'},404);
    await addMember(bucket,owner,album,id,key);
    return json({ok:true});
  }
  if (id && method === 'DELETE') {
    await bucket.delete(memberKey(owner,album,id));
    return json({ok:true});
  }
  if (url.pathname === '/api/albums/'+album && method === 'PATCH') {
    const body = await request.json().catch(()=>({}));
    const name = safeText(body?.name,80);
    if (!name) return json({error:'กรุณาตั้งชื่ออัลบั้ม'},400);
    await saveAlbum(bucket,owner,album,name);
    return json({id:album,name});
  }
  if (url.pathname === '/api/albums/'+album && method === 'DELETE') {
    const page = await bucket.list({prefix:memberRoot(owner,album),limit:1000});
    if (page.truncated) return json({error:'อัลบั้มมีรายการมากเกินไป กรุณานำบางภาพออกก่อน'},409);
    if (page.objects.length) await bucket.delete(page.objects.map(o=>o.key));
    await bucket.delete(albumKey(owner,album));
    return json({ok:true});
  }
  return json({error:'Method not allowed'},405);
}

async function handleInternal(request, env, url) {
  if (!serviceAuthorized(request, env)) return json({ error: 'Unauthorized' }, 401);
  if (!env.IMAGE_BUCKET) return json({ error: 'R2 bucket binding is missing' }, 503);
  if (url.pathname === '/internal/v1/storage' && request.method === 'GET') {
    const usedBytes=await env.storageUsage();
    return json(storageInfo(env,usedBytes));
  }
  const route = /^\/internal\/v1\/users\/([a-f0-9]{32})\/(images|albums)(\/.*)?$/.exec(url.pathname);
  if (!route) return json({error:'Not found'},404);
  const [, userId, resource, suffix = ''] = route;
  if (String(env.VAULT_SERVICE_OWNER_ONLY || '').toLowerCase() === 'true' && userId !== await viewerOwner(env)) {
    return json({error:'Service owner not allowed'},403);
  }
  if (resource === 'albums') {
    // Share the viewer's implementation without exposing delete/rename via the service.
    const allowed = (!suffix && ['GET','POST'].includes(request.method))
      || (/^\/[0-9a-f-]{36}\/images$/.test(suffix) && request.method === 'GET')
      || (/^\/[0-9a-f-]{36}\/images\/[0-9a-f-]{36}$/.test(suffix) && request.method === 'PUT');
    if (!allowed) return json({error:'Method not allowed'},405);
    url.pathname = '/api/albums'+suffix;
    return handleAlbums(request,env,url,userId);
  }
  const match = /^(?:\/([0-9a-f-]{36})(?:\/(file|thumbnail|multipart|info))?)?$/i.exec(suffix);
  if (!match || (match[1] && !ID_RE.test(match[1]))) return json({error:'Invalid ID'},400);
  const [,id,action] = match;
  if (action === 'thumbnail' && request.method === 'GET') {
    return thumbnail(env,userId,id,await getObjectKey(env.IMAGE_BUCKET,userId,id),videoCoverKey);
  }
  if (action === 'info' && request.method === 'GET') {
    const key = await getObjectKey(env.IMAGE_BUCKET,userId,id);
    const object = key && await env.IMAGE_BUCKET.head(key);
    if (!object) return json({error:'Not found'},404);
    const {name,mime,sizeBytes,createdAt} = await namedItem(env.IMAGE_BUCKET,userId,object);
    return json({id,name,mime,sizeBytes,createdAt,etag:object.httpEtag});
  }
  if (action === 'multipart' && request.method === 'POST') {
    let meta;
    try { meta = JSON.parse(new TextDecoder().decode(unb64url(request.headers.get('x-image-meta')))); }
    catch { return json({error:'Invalid metadata'},400); }
    const now = Math.floor(Date.now()/1000);
    const {mime,size,createdAt,exp} = meta || {};
    if (!VIDEO_TYPES.has(mime) || !Number.isSafeInteger(size) || size <= MAX_VIDEO_BYTES || size > 300*1024*1024 ||
        !Number.isSafeInteger(createdAt) || createdAt < 1 || createdAt > 9999999999999 ||
        !Number.isSafeInteger(exp) || exp <= now || exp > now + MULTIPART_TTL + 60) {
      return json({error:'Invalid video metadata'},400);
    }
    if (!['status','part','finish'].includes(url.searchParams.get('action'))) return json({error:'Invalid action'},400);
    const key = await getObjectKey(env.IMAGE_BUCKET,userId,id);
    if (key && key !== objectKey(userId,id,mime,createdAt)) return json({error:'ID conflict'},409);
    const p = {owner:userId,id,mime,size,createdAt,exp,name:safeText(meta.name,180) || id+'.'+VIDEO_TYPES.get(mime)};
    return multipartUpload(request,env,url,p);
  }
  if (action && !(action === 'file' && request.method === 'GET')) return json({error:'Method not allowed'},405);
  const isList = !id;
  if (isList && request.method === 'GET') {
    const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit')) || 100, 500));
    return json(await listObjects(env.IMAGE_BUCKET, userId, url.searchParams.get('cursor') || '', limit, url.searchParams.get('media') !== 'all'));
  }
  if (!isList && request.method === 'PUT') {
    return storeImage(request, env, userId, id);
  }
  if (!isList && request.method === 'GET') {
    const key = await getObjectKey(env.IMAGE_BUCKET, userId, id);
    return readMedia(env.IMAGE_BUCKET,key,request,url.searchParams.get('download') === '1');
  }
  if (!isList && request.method === 'DELETE') {
    const key = await getObjectKey(env.IMAGE_BUCKET, userId, id);
    if (key) await env.IMAGE_BUCKET.delete(key);
    await env.IMAGE_BUCKET.delete(indexKey(userId, id));
    return json({ ok: true, id });
  }
  return json({ error: 'Method not allowed' }, 405, { allow: isList ? 'GET' : 'GET, PUT, DELETE' });
}

const UPLOAD_CHUNK=1024*1024;
const uploadRoot=p=>'pending-uploads/'+p.exp+'/'+p.owner+'/'+p.id+'/';
// Reserve full size before creating R2 multipart; do not assemble large objects in Worker RAM.
const multipartStateKey=p=>uploadRoot(p)+'multipart.json';
async function multipartUpload(request,env,url,p){
  const bucket=env.IMAGE_BUCKET,raw=env.rawMultipartBucket,action=url.searchParams.get('action');
  if(!raw?.createMultipartUpload)return json({error:'Multipart storage unavailable'},503);
  const key=objectKey(p.owner,p.id,p.mime,p.createdAt),stateKey=multipartStateKey(p),count=Math.ceil(p.size/MULTIPART_CHUNK);
  const existing=await raw.get(stateKey);
  let state=existing?await existing.json():null;
  const save=async row=>{
    const body=JSON.stringify(row),stateBytes=utf8.encode(body).byteLength;
    // bucketUsage already counts the state object's bytes. Keep the active
    // reservation constant as the part list grows, rather than double-counting it.
    const overhead=multipartReserve(p.size);
    if(row.status==='active'&&stateBytes>overhead)throw Error('Multipart state exceeds reservation');
    const reserved=row.status==='active'?p.size+overhead-stateBytes:0;
    await raw.put(stateKey,body,{httpMetadata:{contentType:'application/json'},customMetadata:{reservedBytes:String(reserved)}});state=row;
  };
  const completed=await raw.head(key);
  async function finishIndex(){
    if(!completed||completed.size!==p.size)return json({error:'Stored size mismatch'},502);
    // Release reservation after the object is visible; repair index on subsequent status.
    if(state?.status!=='finished')await save({status:'finished',key});
    if(!(await bucket.head(indexKey(p.owner,p.id))))await bucket.put(indexKey(p.owner,p.id),JSON.stringify({key,mime:p.mime,sizeBytes:p.size}),{httpMetadata:{contentType:'application/json'}});
    let warning;
    if(p.album&&await bucket.head(albumKey(p.owner,p.album)))try{await addMember(bucket,p.owner,p.album,p.id,key);}catch{warning='File saved; album assignment failed';}
    return json({id:p.id,completed:true,next:count,chunkSize:MULTIPART_CHUNK,...(warning?{warning}:{})});
  }
  if(completed){
    if(action==='status'||action==='finish')return finishIndex();
    return json({error:'File already saved',completed:true},409);
  }
  if(state?.status==='finished'||state?.status==='cancelled')return action==='cancel'&&state.status==='cancelled'?json({cancelled:true}):json({error:'Upload closed'},410);
  if(action==='cancel'){
    if(state?.uploadId)await raw.resumeMultipartUpload(key,state.uploadId).abort();
    await save({status:'cancelled',key});return json({cancelled:true});
  }
  if(!['status','part','finish'].includes(action))return json({error:'Unknown upload action'},400);
  if(state?.status==='duplicate')return duplicateResult(state.item,{completed:true,next:count,chunkSize:MULTIPART_CHUNK});
  if(action==='status'||action==='finish'||(action==='part'&&url.searchParams.get('index')==='0')){
    const duplicate=await findDuplicate(bucket,p.owner,p.name,p.id);
    if(duplicate){
      if(state?.uploadId){await raw.resumeMultipartUpload(key,state.uploadId).abort();await save({status:'duplicate',key,item:{id:duplicate.id,name:duplicate.name}});}
      return duplicateResult(duplicate,{completed:true,next:count,chunkSize:MULTIPART_CHUNK});
    }
  }
  if(!state){
    if(action!=='status')return json({error:'Initialize upload first'},409);
    if(p.album&&!(await bucket.head(albumKey(p.owner,p.album))))return json({error:'Album no longer exists'},404);
    await env.checkQuota(p.size+multipartReserve(p.size)+MULTIPART_INIT_OVERHEAD);
    const upload=await raw.createMultipartUpload(key,{httpMetadata:{contentType:p.mime,cacheControl:'private, max-age=300'},customMetadata:{mime:p.mime,name:p.name,createdAt:String(p.createdAt),archivedAt:String(Date.now()),provider:'manual',multipart:'1'}});
    try{await save({status:'active',key,uploadId:upload.uploadId,parts:[]});}catch(e){try{await upload.abort();}catch{}throw e;}
  }
  const next=state.parts.length;
  if(action==='status')return json({next,chunkSize:MULTIPART_CHUNK,completed:false});
  const upload=raw.resumeMultipartUpload(key,state.uploadId);
  if(action==='part'){
    const rawIndex=url.searchParams.get('index');
    if(!/^\d{1,4}$/.test(rawIndex||''))return json({error:'Invalid part'},400);
    const i=Number(rawIndex);if(i>=count||i>next)return json({error:'Unexpected part',next},409);
    if(i<next)return json({next,completed:false});
    const size=Math.min(MULTIPART_CHUNK,p.size-i*MULTIPART_CHUNK);
    if(Number(request.headers.get('content-length'))!==size)return json({error:'Invalid part length'},400);
    const bytes=await request.arrayBuffer();
    if(bytes.byteLength!==size)return json({error:'Invalid part length'},400);
    if(i===0&&!validImageSignature(p.mime,new Uint8Array(bytes)))return json({error:'Invalid media signature'},415);
    const part=await upload.uploadPart(i+1,bytes);
    await save({...state,parts:[...state.parts,{partNumber:part.partNumber,etag:part.etag}]});
    return json({next:i+1,completed:false});
  }
  if(next!==count)return json({error:'Missing parts',next},409);
  if(p.album&&!(await bucket.head(albumKey(p.owner,p.album))))return json({error:'Album no longer exists'},404);
  const saved=await upload.complete(state.parts);
  if(saved.size!==p.size)return json({error:'Stored size mismatch'},502);
  // Reservation is counted in quota until complete; then the final object replaces it.
  await save({status:'finished',key});
  await bucket.put(indexKey(p.owner,p.id),JSON.stringify({key,mime:p.mime,sizeBytes:p.size}),{httpMetadata:{contentType:'application/json'}});
  let warning;
  if(p.album)try{await addMember(bucket,p.owner,p.album,p.id,key);}catch{warning='File saved; album assignment failed';}
  return json({id:p.id,completed:true,next:count,chunkSize:MULTIPART_CHUNK,...(warning?{warning}:{})},201);
}
async function chunkUpload(request,env,url,p){
  if(p.sub==='vault-upload-v2')return multipartUpload(request,env,url,p);
  const bucket=env.IMAGE_BUCKET,root=uploadRoot(p),cancelKey=root+'cancelled',action=url.searchParams.get('action');
  const key=objectKey(p.owner,p.id,p.mime,p.createdAt),count=Math.ceil(p.size/UPLOAD_CHUNK);
  const completed=await bucket.head(key);
  if(completed){
    if(action==='finish'||action==='status'){
      if(!(await bucket.head(indexKey(p.owner,p.id))))await bucket.put(indexKey(p.owner,p.id),JSON.stringify({key,mime:p.mime,sizeBytes:completed.size}),{httpMetadata:{contentType:'application/json'}});
      if(p.album&&await bucket.head(albumKey(p.owner,p.album)))try{await addMember(bucket,p.owner,p.album,p.id,key);}catch{}
      const page=await bucket.list({prefix:root,limit:100});if(page.objects.length)await bucket.delete(page.objects.map(x=>x.key));
      return json({completed:true,next:count});
    }
    return json({error:'File already saved',completed:true},409);
  }
  if(action==='cancel'){
    await bucket.put(cancelKey,'cancelled');
    const page=await bucket.list({prefix:root+'part-',limit:100});if(page.objects.length)await bucket.delete(page.objects.map(x=>x.key));
    return json({cancelled:true});
  }
  if(await bucket.head(cancelKey))return json({error:'Upload cancelled'},410);
  if(action==='status'||action==='finish'||(action==='part'&&url.searchParams.get('index')==='0')){
    const duplicate=await findDuplicate(bucket,p.owner,p.name,p.id);
    if(duplicate){
      const parts=await bucket.list({prefix:root+'part-',limit:100});
      if(parts.objects.length)await bucket.delete(parts.objects.map(x=>x.key));
      return duplicateResult(duplicate,{completed:true,next:count,chunkSize:UPLOAD_CHUNK});
    }
  }
  const page=await bucket.list({prefix:root+'part-',limit:100});
  const present=new Map(page.objects.map(o=>[o.key,o.size]));
  const partKey=i=>root+'part-'+String(i).padStart(3,'0');
  const partSize=i=>Math.min(UPLOAD_CHUNK,p.size-i*UPLOAD_CHUNK);
  let next=0;while(next<count&&present.get(partKey(next))===partSize(next))next++;
  if(action==='status')return json({next,chunkSize:UPLOAD_CHUNK,completed:false});
  if(action==='part'){
    const raw=url.searchParams.get('index');if(!/^\d{1,2}$/.test(raw||''))return json({error:'Invalid part'},400);
    const i=Number(raw);if(i>=count||i>next)return json({error:'Unexpected part',next},409);
    if(i<next)return json({next,completed:false});
    const size=partSize(i);
    if(Number(request.headers.get('content-length'))!==size)return json({error:'Invalid part length'},400);
    const bytes=await request.arrayBuffer();
    if(bytes.byteLength!==size)return json({error:'Invalid part length'},400);
    if(i===0&&!validImageSignature(p.mime,new Uint8Array(bytes)))return json({error:'Invalid media signature'},415);
    await bucket.put(partKey(i),bytes,{sha256:await crypto.subtle.digest('SHA-256',bytes)});
    return json({next:i+1,completed:false});
  }
  if(action==='finish'){
    if(next!==count)return json({error:'Missing parts',next},409);
    if(p.album&&!(await bucket.head(albumKey(p.owner,p.album))))return json({error:'Album no longer exists'},404);
    const bytes=new Uint8Array(p.size);
    for(let i=0;i<count;i++){
      const o=await bucket.get(partKey(i));if(!o)return json({error:'Missing part',next:i},409);
      const b=new Uint8Array(await new Response(o.body).arrayBuffer());if(b.length!==partSize(i))return json({error:'Invalid stored part'},502);bytes.set(b,i*UPLOAD_CHUNK);
    }
    const result=await storeImage(new Request('https://vault-upload.internal',{headers:{'content-type':p.mime}}),env,p.owner,p.id,{name:p.name,provider:'manual',createdAt:p.createdAt,expectedSize:p.size},bytes.buffer);
    if(!result.ok)return result;
    const saved=await result.json();let warning;
    if(p.album)try{await addMember(bucket,p.owner,p.album,p.id,saved.key);}catch{warning='File saved; album assignment failed';}
    if(page.objects.length)await bucket.delete(page.objects.map(x=>x.key));
    return json({...saved,completed:true,next:count,...(warning?{warning}:{})},201);
  }
  return json({error:'Unknown upload action'},400);
}

const PROJECT_HISTORY_LIMIT=100_000_000;
const projectRoot=owner=>'users/'+owner+'/projects/';
const projectKey=(owner,id)=>projectRoot(owner)+id+'/project.json';
const projectFiles=(owner,id)=>projectRoot(owner)+id+'/files/';
async function projectListAll(bucket,prefix){
  const objects=[];let cursor;
  do{
    const page=await bucket.list({prefix,limit:1000,include:['customMetadata'],...(cursor?{cursor}:{})});
    objects.push(...page.objects);
    if(page.truncated&&(!page.cursor||page.cursor===cursor))throw Error('Invalid project cursor');
    cursor=page.truncated?page.cursor:null;
  }while(cursor);
  return objects;
}
function projectFilename(value){
  if(typeof value!=='string'||/[\u0000-\u001f\u007f/\\]/.test(value))return '';
  const name=value.trim();
  return name&&name!=='.'&&name!=='..'&&name.length<=180?name:'';
}
async function readProject(bucket,owner,id){
  const obj=await bucket.get(projectKey(owner,id));return obj?obj.json():null;
}
async function projectVersions(bucket,owner,project){
  const rows=await projectListAll(bucket,projectFiles(owner,project.id));
  return rows.map(o=>({id:o.key.split('/').pop(),name:o.customMetadata?.name||'file',sizeBytes:o.size,createdAt:Number(o.uploaded?.getTime?.()||0),key:o.key})).sort((a,b)=>
    Number(b.id===project.latestId)-Number(a.id===project.latestId)||b.createdAt-a.createdAt||b.id.localeCompare(a.id));
}
async function projectDetails(bucket,owner,project){
  const versions=await projectVersions(bucket,owner,project);
  return {...project,latestId:versions[0]?.id||null,totalBytes:versions.reduce((n,v)=>n+v.sizeBytes,0),limitBytes:PROJECT_HISTORY_LIMIT,versions:versions.map(({key,...v})=>v)};
}
async function writeProject(bucket,owner,project){
  await bucket.put(projectKey(owner,project.id),JSON.stringify(project),{httpMetadata:{contentType:'application/json'}});
}
async function pruneProject(bucket,owner,project){
  const versions=await projectVersions(bucket,owner,project);
  let total=versions.reduce((n,v)=>n+v.sizeBytes,0),removed=0;
  // Always keep the newest successfully saved version, even if it alone exceeds 100 MB.
  for(let i=versions.length-1;i>0&&total>PROJECT_HISTORY_LIMIT;i--){
    await bucket.delete(versions[i].key);total-=versions[i].sizeBytes;removed++;
  }
  return removed;
}
async function projectUpload(request,env,url,owner,project,expiry,id){
  const bucket=env.IMAGE_BUCKET,raw=env.rawMultipartBucket;
  const stateKey='pending-uploads/'+expiry+'/'+owner+'/'+id+'/multipart.json';
  const key=projectFiles(owner,project.id)+id,action=url.searchParams.get('action');
  if(!Number.isSafeInteger(expiry)||expiry<=Math.floor(Date.now()/1000))return json({error:'งานอัปโหลดหมดอายุ'},410);
  const stored=await raw.get(stateKey);if(!stored)return json({error:'ไม่พบงานอัปโหลด'},404);
  let row=await stored.json();
  if(row.projectId!==project.id||row.key!==key)return json({error:'ไม่พบงานอัปโหลด'},404);
  const count=Math.ceil(row.size/MULTIPART_CHUNK);
  async function save(status,extra={}){
    row={...row,...extra,status};
    const body=JSON.stringify(row),overhead=multipartReserve(row.size),size=utf8.encode(body).byteLength;
    if(status==='active'&&size>overhead)throw Error('Project reservation exceeded');
    await raw.put(stateKey,body,{customMetadata:{reservedBytes:String(status==='active'?row.size+overhead-size:0)},httpMetadata:{contentType:'application/json'}});
  }
  const completed=await raw.head(key);
  if(row.status==='finished'){
    if(!completed)return json({error:'ไฟล์ถูกลบแล้ว'},410);
    if(action==='finish'||action==='status'){
      const removed=await pruneProject(bucket,owner,project);
      return json({completed:true,next:count,removed,project:await projectDetails(bucket,owner,project)});
    }
    return json({error:'งานเสร็จแล้ว'},409);
  }
  if(row.status!=='active'&&row.status!=='active-completed')return json({error:'งานถูกยกเลิกแล้ว'},410);
  if(completed){
    if(action!=='finish'&&action!=='status')return json({error:'ไฟล์บันทึกแล้ว กรุณาตรวจสอบสถานะ'},409);
    // Recover a completion if the connection failed after R2 completed the file.
    if(completed.size!==row.size)throw Error('Project size mismatch');
  }else{
    const upload=raw.resumeMultipartUpload(key,row.uploadId);
    if(action==='cancel'){
      await upload.abort();await save('cancelled',{parts:[]});return json({cancelled:true});
    }
    const next=row.parts.length;
    if(action==='status')return json({next,chunkSize:MULTIPART_CHUNK,completed:false});
    if(action==='part'){
      const index=url.searchParams.get('index');
      if(!/^\d{1,4}$/.test(index||''))return json({error:'Invalid part'},400);
      const i=Number(index);
      if(i>=count||i>next)return json({error:'Unexpected part',next},409);
      if(i<next)return json({next});
      const size=Math.min(MULTIPART_CHUNK,row.size-i*MULTIPART_CHUNK);
      if(Number(request.headers.get('content-length'))!==size)return json({error:'Invalid part size'},400);
      const bytes=await request.arrayBuffer();if(bytes.byteLength!==size)return json({error:'Invalid part size'},400);
      const part=await upload.uploadPart(i+1,bytes);
      await save('active',{parts:[...row.parts,{partNumber:part.partNumber,etag:part.etag}]});
      return json({next:i+1});
    }
    if(action!=='finish')return json({error:'Unknown upload action'},400);
    if(next!==count)return json({error:'Missing parts',next},409);
    const saved=await upload.complete(row.parts);
    if(saved.size!==row.size)throw Error('Project size mismatch');
  }
  // Release reservation before metadata writes. Never prune old files before the new object exists.
  const recovering=row.status==='active-completed'||!!completed;
  const savedHead=completed||await raw.head(key);
  if(!savedHead||savedHead.size!==row.size)throw Error('Project size mismatch');
  const committedAt=savedHead.uploaded?.getTime?.()||Date.now();
  await save('active-completed',{parts:[]});
  const prior=project.latestId&&await raw.head(projectFiles(owner,project.id)+project.latestId);
  if(!recovering||!prior||committedAt>=Number(prior.uploaded?.getTime?.()||0)){
    project.latestId=id;project.updatedAt=Math.max(project.updatedAt,committedAt);
    await writeProject(bucket,owner,project);
  }
  await save('finished',{parts:[]});
  const removed=await pruneProject(bucket,owner,project);
  return json({completed:true,next:count,removed,project:await projectDetails(bucket,owner,project)},201);
}
async function handleProjects(request,env,url,owner){
  const bucket=env.IMAGE_BUCKET,method=request.method,root='/api/projects';
  if(url.pathname===root){
    if(method==='GET'){
      const rows=(await projectListAll(bucket,projectRoot(owner))).filter(o=>o.key.endsWith('/project.json'));
      const projects=[];
      for(const o of rows){const obj=await bucket.get(o.key);if(obj){const p=await obj.json();const detail=await projectDetails(bucket,owner,p);const {versions,...summary}=detail;projects.push({...summary,latest:versions[0]||null,count:versions.length});}}
      return json({projects:projects.sort((a,b)=>b.updatedAt-a.updatedAt)});
    }
    if(method==='POST'){
      const body=await request.text();if(body.length>4096)return json({error:'Invalid project'},400);
      let data;try{data=JSON.parse(body);}catch{return json({error:'Invalid project'},400);}
      const name=safeText(data?.name,100);if(!name)return json({error:'กรุณาตั้งชื่อโปรเจกต์'},400);
      const p={id:crypto.randomUUID(),name,createdAt:Date.now(),updatedAt:Date.now(),latestId:null};
      await writeProject(bucket,owner,p);return json(p,201);
    }
    return json({error:'Method not allowed'},405);
  }
  const parts=url.pathname.slice(root.length+1).split('/'),id=parts[0];
  if(!ID_RE.test(id))return json({error:'Not found'},404);
  const project=await readProject(bucket,owner,id);if(!project)return json({error:'ไม่พบโปรเจกต์'},404);
  if(parts.length===1){
    if(method==='GET')return json(await projectDetails(bucket,owner,project));
    if(method==='DELETE'){
      const body=await request.text();if(body.length>4096)return json({error:'Invalid password'},400);
      let data;try{data=JSON.parse(body);}catch{return json({error:'กรุณายืนยันรหัสผ่าน'},400);}
      if(typeof data?.password!=='string'||!data.password)return json({error:'กรุณายืนยันรหัสผ่าน'},400);
      const guard=await loginGuard(request,env,data.password);
      if(!guard.ok)return json({error:guard.status===429?'ลองรหัสผ่านเกินกำหนด กรุณารอ 15 นาที':'รหัสผ่านไม่ถูกต้อง'},guard.status===429?429:403);
      // Delete pending project uploads as well, under the same global write lock.
      const raw=env.rawMultipartBucket;
      for(const o of await projectListAll(raw,'pending-uploads/')){
        if(!o.key.includes('/'+owner+'/')||!o.key.endsWith('/multipart.json'))continue;
        const obj=await raw.get(o.key);if(!obj)continue;const row=await obj.json();
        if(row.projectId!==id||!row.key?.startsWith(projectFiles(owner,id)))continue;
        if(row.status==='active'&&row.uploadId&&!(await raw.head(row.key)))await raw.resumeMultipartUpload(row.key,row.uploadId).abort();
        await raw.delete(o.key);
      }
      for(const o of await projectListAll(bucket,projectFiles(owner,id)))await bucket.delete(o.key);
      await bucket.delete(projectKey(owner,id));return json({ok:true});
    }
  }
  if(parts.length===2&&parts[1]==='uploads'&&method==='POST'){
    const raw=env.rawMultipartBucket;
    const body=await request.text();if(body.length>4096)return json({error:'Invalid upload'},400);
    let data;try{data=JSON.parse(body);}catch{return json({error:'Invalid upload'},400);}
    const name=projectFilename(data?.name),size=data?.size;
    if(!name||!Number.isSafeInteger(size)||size<1||size>MAX_MULTIPART_BYTES)return json({error:'ชื่อหรือขนาดไฟล์ไม่ถูกต้อง'},400);
    await env.checkQuota(size+multipartReserve(size)+MULTIPART_INIT_OVERHEAD);
    const uploadId=crypto.randomUUID(),expiry=Math.floor(Date.now()/1000)+MULTIPART_TTL,key=projectFiles(owner,id)+uploadId;
    const stateKey='pending-uploads/'+expiry+'/'+owner+'/'+uploadId+'/multipart.json';
    const upload=await raw.createMultipartUpload(key,{httpMetadata:{contentType:'application/octet-stream',cacheControl:'private, no-store'},customMetadata:{name}});
    const row={status:'active',key,projectId:id,size,name,uploadId:upload.uploadId,parts:[]},encoded=JSON.stringify(row);
    try{await raw.put(stateKey,encoded,{httpMetadata:{contentType:'application/json'},customMetadata:{reservedBytes:String(size+multipartReserve(size)-utf8.encode(encoded).byteLength)}});}
    catch(e){try{await upload.abort();}catch{}throw e;}
    return json({uploadId,expiry,chunkSize:MULTIPART_CHUNK},201);
  }
  if(parts.length===4&&parts[1]==='uploads'&&ID_RE.test(parts[3])&&/^\d+$/.test(parts[2])&&method==='POST')
    return projectUpload(request,env,url,owner,project,Number(parts[2]),parts[3]);
  if(parts.length===3&&parts[1]==='files'&&ID_RE.test(parts[2])){
    const key=projectFiles(owner,id)+parts[2];
    if(method==='GET'){
      const obj=await bucket.get(key);if(!obj)return json({error:'ไม่พบไฟล์'},404);
      const name=projectFilename(obj.customMetadata?.name)||'project-file';
      const encoded=encodeURIComponent(name.toWellFormed()).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
      return new Response(obj.body,{headers:{'content-type':'application/octet-stream','content-disposition':"attachment; filename=\"project-file\"; filename*=UTF-8''"+encoded,'content-length':String(obj.size),'cache-control':'private, no-store','x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin','x-frame-options':'DENY','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; sandbox"}});
    }
    if(method==='DELETE'){
      if(!(await bucket.head(key)))return json({error:'ไม่พบไฟล์'},404);
      await bucket.delete(key);
      if(project.latestId===parts[2]){project.latestId=null;const versions=await projectVersions(bucket,owner,project);project.latestId=versions[0]?.id||null;}
      project.updatedAt=Date.now();await writeProject(bucket,owner,project);
      return json(await projectDetails(bucket,owner,project));
    }
  }
  return json({error:'Not found'},404);
}

async function handleViewer(request, env, url) {
  if (!env.IMAGE_BUCKET) return json({ error: 'R2 bucket binding is missing' }, 503);
  if (request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)) return json({error:'Forbidden'},403);
  if (url.pathname === '/api/login' && request.method === 'POST') {
    if(!env.VAULT_VIEW_PASSWORD||!env.VAULT_SESSION_SECRET||!env.VAULT_AUTH)return json({error:'Viewer authentication is not configured'},503);
    if(Number(request.headers.get('content-length')||0)>4096)return json({error:'Invalid login request'},413);
    let total=0,parts=[];
    const reader=request.body?.getReader();
    if(reader){try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>4096){await reader.cancel();return json({error:'Invalid login request'},413);}parts.push(value);}}finally{reader.releaseLock();}}
    let password='';
    try{const raw=new Uint8Array(total);let at=0;for(const part of parts){raw.set(part,at);at+=part.byteLength;}const body=JSON.parse(new TextDecoder().decode(raw));if(typeof body.password==='string'&&body.password.length<=1024)password=body.password;}catch{}
    const gate=await loginGuard(request,env,password);
    if(!gate.ok)return gate;
    const now=Math.floor(Date.now()/1000),sid=crypto.randomUUID(),exp=now+SESSION_SECONDS;
    const token=await signSession(await sessionSecret(env),{sub:'image-vault-viewer',sid,iat:now,exp});
    const created=await authCall(env,'session:'+sid,'create',{exp});
    if(!created.ok)return json({error:'ไม่สามารถสร้างเซสชันได้'},503);
    return json({ok:true},200,{'set-cookie':SESSION_COOKIE+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+SESSION_SECONDS});
  }
  if(url.pathname==='/api/logout'&&request.method==='POST'){
    const p=await sessionPayload(request,env);
    if(p){const revoked=await authCall(env,'session:'+p.sid,'revoke',{exp:p.exp});if(!revoked.ok)return json({error:'ไม่สามารถยกเลิกเซสชันได้'},503,{'set-cookie':clearCookie()});}
    return json({ok:true},200,{'set-cookie':clearCookie()});
  }
  if(url.pathname==='/api/background-download'&&request.method==='GET'){
    const p=await downloadTicket(request,env);if(!p)return json({error:'Download ticket expired or invalid'},401);
    const raw=request.headers.get('range')||'',m=/^bytes=(\d+)-(\d+)$/.exec(raw);
    if(!m)return json({error:'Range required'},416);
    const start=Number(m[1]),end=Number(m[2]);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=p.size||end-start+1>OFFLINE_PART)return json({error:'Invalid range'},416);
    const object=await env.IMAGE_BUCKET.get(p.key,{range:{offset:start,length:end-start+1}});
    if(!object)return json({error:'Not found'},404);
    if(object.size!==p.size||object.httpEtag!==p.etag){try{await object.body?.cancel();}catch{}return json({error:'Object changed'},409);}
    return contentResponse(object,false,{offset:start,length:end-start+1});
  }
  if(url.pathname==='/api/background-upload-chunks'&&request.method==='POST'){
    const p=await uploadTicket(request,env);if(!p)return json({error:'Upload ticket expired or invalid'},401);
    // The upgraded UI already handled this known duplicate locally. Preserve
    // native picker ordering without allowing this signed job to upload bytes.
    if(p.skipExistingId){
      const action=url.searchParams.get('action');
      if(action==='cancel')return json({cancelled:true});
      if(!['status','part','finish'].includes(action))return json({error:'Unknown upload action'},400);
      const chunkSize=p.sub==='vault-upload-v2'?MULTIPART_CHUNK:UPLOAD_CHUNK;
      return duplicateResult({id:p.skipExistingId,name:p.name},{completed:true,next:Math.ceil(p.size/chunkSize),chunkSize});
    }
    return chunkUpload(request,env,url,p);
  }
  if(url.pathname==='/api/background-upload'&&request.method==='POST'){
    const p=await uploadTicket(request,env);
    if(!p)return json({error:'Upload ticket expired or invalid'},401);
    if(p.sub!=='vault-upload-v1')return json({error:'Use multipart endpoint'},409);
    if(p.skipExistingId)return duplicateResult({id:p.skipExistingId,name:p.name});
    if(await env.IMAGE_BUCKET.head(uploadRoot(p)+'cancelled'))return json({error:'Upload cancelled'},410);
    if((await env.IMAGE_BUCKET.list({prefix:uploadRoot(p)+'part-',limit:1})).objects.length)return json({error:'Use resumable upload endpoint'},409);
    if(request.headers.get('content-type')!==p.mime||Number(request.headers.get('content-length'))!==p.size)return json({error:'Upload metadata mismatch'},400);
    if(await getObjectKey(env.IMAGE_BUCKET,p.owner,p.id))return json({error:'Upload already completed'},409);
    if(p.album&&!(await env.IMAGE_BUCKET.head(albumKey(p.owner,p.album))))return json({error:'ไม่พบอัลบั้ม'},404);
    const duplicate=await findDuplicate(env.IMAGE_BUCKET,p.owner,p.name,p.id);
    if(duplicate)return duplicateResult(duplicate);
    const result=await storeImage(request,env,p.owner,p.id,{name:p.name,provider:'manual',createdAt:p.createdAt,expectedSize:p.size});
    if(!result.ok||!p.album)return result;
    const saved=await result.json();
    try{await addMember(env.IMAGE_BUCKET,p.owner,p.album,p.id,saved.key);}
    catch{return json({...saved,warning:'บันทึกไฟล์แล้ว แต่เพิ่มเข้าอัลบั้มไม่สำเร็จ'},201);}
    return json(saved,201);
  }
  if (!(await verifySession(request, env))) return json({ error: 'ต้องเข้าสู่ระบบก่อน' }, 401);
  const owner = await viewerOwner(env);
  if(url.pathname==='/api/projects'||url.pathname.startsWith('/api/projects/'))return handleProjects(request,env,url,owner);
  if (url.pathname === '/api/session' && request.method === 'GET') return json({ loggedIn: true });
  if (url.pathname === '/api/capabilities' && request.method === 'GET') return json({version:'1.0.0-alpha.14',features:{backgroundDownloads:true,backgroundUploads:true,offlineLibrary:true,offlineDuplicateReuse:true}});
  if (url.pathname === '/api/storage' && request.method === 'GET') {
    const usedBytes=await env.storageUsage();
    return json(storageInfo(env,usedBytes));
  }
  if (url.pathname === '/api/albums' || url.pathname.startsWith('/api/albums/')) return handleAlbums(request,env,url,owner);
  if(url.pathname==='/api/download-tickets'&&request.method==='POST'){
    if(Number(request.headers.get('content-length')||0)>8192)return json({error:'Invalid batch'},413);
    const raw=await request.text();if(raw.length>8192)return json({error:'Invalid batch'},413);
    let body;try{body=JSON.parse(raw);}catch{return json({error:'Invalid batch'},400);}
    const ids=body?.ids;
    if(!Array.isArray(ids)||ids.length<1||ids.length>100||ids.some(id=>typeof id!=='string'||!ID_RE.test(id)))return json({error:'Invalid IDs'},400);
    const tickets=[],secret=await sessionSecret(env),exp=Math.floor(Date.now()/1000)+OFFLINE_TTL;
    for(const id of new Set(ids)){
      const key=await getObjectKey(env.IMAGE_BUCKET,owner,id),object=key&&await env.IMAGE_BUCKET.head(key);
      if(!object||!Number.isSafeInteger(object.size)||object.size<1||!object.httpEtag)continue;
      const p={sub:'vault-offline-v1',owner,id,key,size:object.size,etag:object.httpEtag,exp};
      tickets.push({id,size:p.size,etag:p.etag,exp,ticket:await signSession(secret,p)});
    }
    return json({tickets});
  }
  if(url.pathname==='/api/upload-tickets'&&request.method==='POST'){
    if(Number(request.headers.get('content-length')||0)>32768)return json({error:'Invalid batch'},413);
    const raw=await request.text();if(raw.length>32768)return json({error:'Invalid batch'},413);
    let body;try{body=JSON.parse(raw);}catch{return json({error:'Invalid batch'},400);}
    const album=body?.album||'',files=body?.files;
    if(!Array.isArray(files)||!files.length||files.length>30)return json({error:'เลือกได้สูงสุด 30 ไฟล์ต่อชุด'},400);
    if(album&&(!ID_RE.test(album)||!(await env.IMAGE_BUCKET.head(albumKey(owner,album)))))return json({error:'ไม่พบอัลบั้ม'},404);
    const entries=[],modern=body?.protocol===2,max=modern?maxMultipartForBudget(storageLimit(env)):MAX_VIDEO_BYTES;
    for(const f of files){
      const name=renamedName(f?.name,f?.mime);
      if(!name||!Number.isSafeInteger(f.size)||f.size<1||f.size>max)return json({error:modern?'ขนาดไฟล์เกินโควตาคลังหรือข้อจำกัด Multipart หรือชนิดไฟล์ไม่รองรับ':'ขนาดไฟล์เกิน 50 MiB หรือชนิดไฟล์ไม่รองรับ'},400);
      entries.push({sub:modern?'vault-upload-v2':'vault-upload-v1',owner,id:crypto.randomUUID(),name,mime:f.mime,size:f.size,album,createdAt:Date.now(),exp:Math.floor(Date.now()/1000)+(modern?MULTIPART_TTL:7200)});
    }
    // Older APK/UI clients retain their existing ticket contract. The new UI
    // gets one snapshot of name collisions, including mixed native batches.
    const reuseOffline=body.reuseOffline===true;
    if(reuseOffline){const existing=await findDuplicates(env.IMAGE_BUCKET,owner,entries.map(p=>p.name));for(const p of entries){const item=existing.get(nameKey(p.name));if(item)p.skipExistingId=item.id;}}
    return json({...(reuseOffline?{reuseOffline:true}:{}),tickets:await Promise.all(entries.map(async p=>({id:p.id,name:p.name,createdAt:p.createdAt,ticket:await signSession(await sessionSecret(env),p),mime:p.mime,size:p.size,chunkSize:modern?MULTIPART_CHUNK:UPLOAD_CHUNK,...(p.skipExistingId?{skipExistingId:p.skipExistingId}:{})})))});
  }
  if(url.pathname==='/api/upload-check'&&request.method==='GET'){
    const mime=url.searchParams.get('mime'),raw=url.searchParams.get('name')||'';
    if(!MEDIA_TYPES.has(mime)||!raw||raw.length>1024)return json({error:'Invalid filename'},400);
    const name=renamedName(raw,mime)||safeText(raw,180);
    const duplicate=await findDuplicate(env.IMAGE_BUCKET,owner,name);
    return duplicate?duplicateResult(duplicate):json({duplicate:false});
  }
  if (url.pathname === '/api/images' && request.method === 'POST') {
    const album = url.searchParams.get('album');
    if (album && (!ID_RE.test(album) || !(await env.IMAGE_BUCKET.head(albumKey(owner,album))))) return json({error:'ไม่พบอัลบั้ม'},404);
    const id = crypto.randomUUID();
    let name = '';
    try { name = decodeURIComponent(request.headers.get('x-image-name') || ''); } catch { return json({error:'ชื่อไฟล์ไม่ถูกต้อง'},400); }
    const mime=(request.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    name=renamedName(name,mime)||safeText(name,180);
    if(name&&MEDIA_TYPES.has(mime)){
      const duplicate=await findDuplicate(env.IMAGE_BUCKET,owner,name);
      if(duplicate)return duplicateResult(duplicate);
    }
    const result = await storeImage(request,env,owner,id,{name,provider:'manual',createdAt:Date.now()});
    if (!result.ok || !album) return result;
    const saved = await result.json();
    try { await addMember(env.IMAGE_BUCKET,owner,album,id,saved.key); }
    catch { return json({...saved,warning:'บันทึกภาพแล้ว แต่เพิ่มเข้าอัลบั้มไม่สำเร็จ'},201); }
    return json(saved,201);
  }
  if (url.pathname === '/api/images' && request.method === 'GET') {
    const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit')) || 60, 100));
    return json(await listObjects(env.IMAGE_BUCKET, owner, url.searchParams.get('cursor') || '', limit));
  }
  const proof = /^\/api\/images\/([0-9a-f-]{36})\/offline-proof$/i.exec(url.pathname);
  if(proof&&request.method==='GET'&&ID_RE.test(proof[1]))return offlineProof(env.IMAGE_BUCKET,owner,proof[1],url);
  const cover = /^\/api\/images\/([0-9a-f-]{36})\/cover$/i.exec(url.pathname);
  if(cover&&ID_RE.test(cover[1])){
    const id=cover[1],key=await getObjectKey(env.IMAGE_BUCKET,owner,id);
    const source=key&&await env.IMAGE_BUCKET.head(key);
    const mime=source?.customMetadata?.mime||source?.httpMetadata?.contentType;
    if(!source||!MEDIA_TYPES.has(mime))return json({error:'ไม่พบไฟล์'},404);
    const path=videoCoverKey(owner,id);
    if(request.method==='GET'){
      const image=await env.IMAGE_BUCKET.get(path);
      if(!image)return json({error:'ยังไม่ได้เลือกภาพปก'},404);
      return new Response(image.body,{headers:{'content-type':'image/webp','cache-control':'private, no-store','x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin','referrer-policy':'no-referrer',...(IMAGE_TYPES.has(mime)&&image.customMetadata?.crop?{'x-cover-crop':image.customMetadata.crop}:{})}});
    }
    if(request.method==='PUT'){
      if(Number(request.headers.get('content-length')||0)>256*1024)return json({error:'ภาพปกใหญ่เกินไป'},413);
      const bytes=new Uint8Array(await request.arrayBuffer());
      if(bytes.length<20||bytes.length>256*1024||String.fromCharCode(...bytes.slice(0,4))!=='RIFF'||String.fromCharCode(...bytes.slice(8,12))!=='WEBP')return json({error:'ภาพปกต้องเป็น WebP ขนาดไม่เกิน 256 KB'},400);
      let crop='';
      const raw=request.headers.get('x-cover-crop');
      if(raw!==null){
        try{
          if(!IMAGE_TYPES.has(mime)||raw.length>256)throw Error();
          const p=JSON.parse(raw);
          if(!Number.isFinite(p?.zoom)||p.zoom<=0||p.zoom>4||!Number.isFinite(p.x)||Math.abs(p.x)>1||!Number.isFinite(p.y)||Math.abs(p.y)>1)throw Error();
          crop=JSON.stringify({zoom:p.zoom,x:p.x,y:p.y});
        }catch{return json({error:'ตำแหน่งจัดภาพปกไม่ถูกต้อง'},400);}
      }
      await env.IMAGE_BUCKET.put(path,bytes,{httpMetadata:{contentType:'image/webp',cacheControl:'private, no-store'},...(crop?{customMetadata:{crop}}:{})});
      return json({ok:true});
    }
    return json({error:'Method not allowed'},405);
  }
  const media = /^\/api\/images\/([0-9a-f-]{36})(?:\/file)?$/i.exec(url.pathname);
  if (media) {
    const [, id] = media;
    if(!ID_RE.test(id))return json({error:'Not found'},404);
    if(request.method==='PATCH'&&url.pathname==='/api/images/'+id){
      const key=await getObjectKey(env.IMAGE_BUCKET,owner,id);
      const object=key&&await env.IMAGE_BUCKET.get(key);
      if(!object)return json({error:'ไม่พบไฟล์'},404);
      const raw=await request.text();if(raw.length>4096)return json({error:'Invalid name'},413);
      let body;try{body=JSON.parse(raw);}catch{return json({error:'Invalid name'},400);}
      const name=renamedName(body?.name,object.customMetadata?.mime||object.httpMetadata?.contentType);
      if(!name)return json({error:'ชื่อไฟล์ไม่ถูกต้อง (สูงสุด 180 ตัวอักษร)'},400);
      if(object.customMetadata?.multipart==='1'){
        await env.IMAGE_BUCKET.put(indexKey(owner,id),JSON.stringify({key,mime:object.customMetadata.mime,sizeBytes:object.size}),{httpMetadata:{contentType:'application/json'},customMetadata:{displayName:name}});
        try{await object.body?.cancel();}catch{}
        return json({...itemFromObject(object),name});
      }
      const bytes=await new Response(object.body).arrayBuffer();
      await env.IMAGE_BUCKET.put(key,bytes,{httpMetadata:object.httpMetadata,customMetadata:{...object.customMetadata,name},sha256:await crypto.subtle.digest('SHA-256',bytes)});
      return json({...itemFromObject(object),name});
    }
    if (request.method === 'GET') {
      const key = await getObjectKey(env.IMAGE_BUCKET, owner, id);
      const index=await env.IMAGE_BUCKET.head(indexKey(owner,id));
      return readMedia(env.IMAGE_BUCKET,key,request,url.searchParams.get('download') === '1',index?.customMetadata?.displayName||'');
    }
    if (request.method === 'DELETE') {
      const key = await getObjectKey(env.IMAGE_BUCKET, owner, id);
      if (key) await env.IMAGE_BUCKET.delete(key);
      await env.IMAGE_BUCKET.delete(indexKey(owner, id));
      await env.IMAGE_BUCKET.delete(videoCoverKey(owner, id));
      return json({ ok: true });
    }
  }
  return json({ error: 'Not found' }, 404);
}

class QuotaExceeded extends Error {}
async function bucketUsage(bucket) {
  let total=0,cursor;
  do {
    const page=await bucket.list({limit:1000,include:['customMetadata'],...(cursor?{cursor}:{})});
    for(const object of page.objects) {
      if(!Number.isSafeInteger(object.size)||object.size<0)throw Error('Invalid R2 size');
      total+=object.size;
      if(object.key.startsWith('pending-uploads/')&&object.key.endsWith('/multipart.json')){const reserve=Number(object.customMetadata?.reservedBytes||0);if(!Number.isSafeInteger(reserve)||reserve<0)throw Error('Invalid reservation');total+=reserve;}
      if(!Number.isSafeInteger(total))throw Error('Invalid total R2 usage');
    }
    if(page.truncated&&(!page.cursor||page.cursor===cursor))throw Error('Invalid R2 cursor');
    cursor=page.truncated?page.cursor:null;
  }while(cursor);
  return total;
}
// All write routes use one global Durable Object per bucket, not one per user.
// Per-IP login and per-session state, kept outside the R2 media quota.
// Objects are reached only via the binding; no public routing exposes these methods.
export class VaultAuth {
  constructor(ctx,env){this.storage=ctx.storage;this.env=env;this.tail=Promise.resolve();}
  fetch(request){
    const result=this.tail.then(()=>this.handle(request));
    this.tail=result.catch(()=>{});
    return result;
  }
  async handle(request){
    if(request.method!=='POST')return json({error:'Method not allowed'},405);
    const route=new URL(request.url).pathname, body=await request.json(),now=Date.now();
    if(route==='/attempt'){
      if(!this.env.VAULT_VIEW_PASSWORD)return json({error:'Authentication not configured'},503);
      const saved=await this.storage.get('attempt');
      const row=saved&&saved.until>now?saved:{count:0,until:now+LOGIN_WINDOW_MS};
      if(row.count>=LOGIN_MAX_FAILURES)return json({error:'ลองรหัสผ่านเกินกำหนด กรุณารอ 15 นาที'},429,{'retry-after':String(Math.ceil((row.until-now)/1000))});
      if(typeof body.password==='string'&&constantTimeEqual(body.password,this.env.VAULT_VIEW_PASSWORD)){
        await this.storage.delete('attempt');await this.storage.deleteAlarm();return json({ok:true});
      }
      row.count++;await this.storage.put('attempt',row);await this.storage.setAlarm(row.until);
      return json({error:'รหัสผ่านไม่ถูกต้อง'},401);
    }
    if(!Number.isSafeInteger(body.exp))return json({error:'Invalid session'},400);
    if(route==='/create'){
      if(body.exp*1000<=now||body.exp*1000>now+(SESSION_SECONDS+5)*1000)return json({error:'Invalid session expiry'},400);
      await this.storage.put('session',body.exp);await this.storage.setAlarm(body.exp*1000);
      return json({ok:true});
    }
    if(route==='/check'){
      const exp=await this.storage.get('session');
      return exp===body.exp&&exp*1000>now?json({ok:true}):json({error:'Unauthorized'},401);
    }
    if(route==='/revoke'){await this.storage.delete('session');await this.storage.deleteAlarm();return json({ok:true});}
    return json({error:'Not found'},404);
  }
  async alarm(){
    // Serialize cleanup with requests; never delete a newer attempt/session.
    const result=this.tail.then(async()=>{
      const attempt=await this.storage.get('attempt'),exp=await this.storage.get('session'),now=Date.now();
      if(attempt&&attempt.until>now){await this.storage.setAlarm(attempt.until);return;}
      if(exp&&exp*1000>now){await this.storage.setAlarm(exp*1000);return;}
      await this.storage.deleteAll();
    });
    this.tail=result.catch(()=>{});return result;
  }
}
// Studio working copies are private to the service binding. No viewer,
// album, API token, or gallery delete route addresses these keys.
const studioPath = /^\/internal\/v1\/studio-media\/([a-f0-9]{32})\/([a-f0-9]{64})\/([a-f0-9]{64})$/;
async function studioMedia(request, bucket, path) {
  const match = studioPath.exec(path);
  if (!match) return json({error:'Invalid Studio key'},400);
  const [,owner,file,sha256] = match;
  const key = 'studio-private/v1/'+owner+'/'+file+'/'+sha256;
  if (request.method==='GET' || request.method==='HEAD') {
    const object = request.method==='HEAD' ? await bucket.head(key) : await bucket.get(key);
    if (!object) return json({error:'Missing Studio object'},404);
    if (object.customMetadata?.sha256!==sha256 || !MEDIA_TYPES.has(object.customMetadata?.mime)) {
      await object.body?.cancel();
      return json({error:'Invalid Studio object'},502);
    }
    return new Response(request.method==='HEAD' ? null : object.body,{headers:{
      'content-type':object.customMetadata.mime,'content-length':String(object.size),
      'x-studio-sha256':sha256,'cache-control':'private, no-store','x-content-type-options':'nosniff'
    }});
  }
  if (request.method==='DELETE') {
    await bucket.delete(key);
    return new Response(null,{status:204});
  }
  if (request.method!=='PUT') return json({error:'Method not allowed'},405);
  const mime = request.headers.get('content-type');
  const size = Number(request.headers.get('x-studio-size'));
  if (!MEDIA_TYPES.has(mime)) return json({error:'Unsupported media'},415);
  if (!Number.isSafeInteger(size) || size<1 || size>MAX_IMAGE_BYTES || Number(request.headers.get('content-length'))>MAX_IMAGE_BYTES)
    return json({error:'Invalid size'},413);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength!==size || !validImageSignature(mime,new Uint8Array(bytes))) return json({error:'Invalid media'},415);
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  if (hex(digest)!==sha256) return json({error:'Checksum mismatch'},422);
  // The global quota DO serializes this check and the write. A retry must
  // never overwrite a previous object or charge its bytes a second time.
  const valid = obj => obj?.size===size && obj.customMetadata?.sha256===sha256 && obj.customMetadata.mime===mime;
  const previous = await bucket.head(key);
  if (previous) return valid(previous) ? json({sha256,size}) : json({error:'Object conflict'},409);
  await bucket.put(key,bytes,{sha256:digest,customMetadata:{mime,sha256},
    httpMetadata:{contentType:mime,cacheControl:'private, no-store'}});
  if (!valid(await bucket.head(key))) return json({error:'Stored object verification failed'},502);
  return json({sha256,size},201);
}

export class VaultQuota {
  constructor(ctx,env){this.env=env;this.tail=Promise.resolve();}
  fetch(request){
    const result=this.tail.then(()=>this.handle(request));
    this.tail=result.then(()=>{},()=>{});
    return result;
  }
  async handle(request){
    const raw=this.env.IMAGE_BUCKET;
    if(!raw)return json({error:'R2 bucket binding is missing'},503);
    if(new URL(request.url).hostname==='vault-cleanup.internal'){
      let cursor;const now=Math.floor(Date.now()/1000);
      do{const page=await raw.list({prefix:'pending-uploads/',limit:1000,...(cursor?{cursor}:{})});
        const expired=page.objects.filter(o=>Number(o.key.split('/')[1])<=now).map(o=>o.key);
        const deletable=[];
        for(const key of expired){
          if(key.endsWith('/multipart.json')){
            const o=await raw.get(key);if(o){const row=await o.json();
              if(row.status==='active'&&row.uploadId){
                try{if(!(await raw.head(row.key)))await raw.resumeMultipartUpload(row.key,row.uploadId).abort();}
                catch{continue;} // keep reservation until abort is confirmed
              }
            }
          }
          deletable.push(key);
        }
        if(deletable.length)await raw.delete(deletable);cursor=page.truncated?page.cursor:null;
      }while(cursor);
      return json({ok:true});
    }
    let used;
    const storageUsage=async()=>{if(used===undefined)used=await bucketUsage(raw);return used;};
    const checkQuota=async bytes=>{
      if(!Number.isSafeInteger(bytes)||bytes<0)throw Error('Invalid write size');
      if(bytes>storageLimit(this.env)-(await storageUsage()))throw new QuotaExceeded('พื้นที่คลังไม่เพียงพอสำหรับการอัปโหลด');
    };
    const bucket={
      get:(...args)=>raw.get(...args),head:(...args)=>raw.head(...args),list:(...args)=>raw.list(...args),
      delete:(...args)=>raw.delete(...args),
      put:async(key,value,options)=>{
        const size=typeof value==='string'?utf8.encode(value).byteLength:value.byteLength;
        const old=await raw.head(key);
        const delta=size-(old?.size||0);
        await checkQuota(Math.max(0,delta));
        const result=await raw.put(key,value,options);
        used+=delta;return result;
      }
    };
    const env={...this.env,IMAGE_BUCKET:bucket,rawMultipartBucket:raw,checkQuota,storageUsage};
    const url=new URL(request.url);
    try {
      if(url.hostname==='studio-media.internal')return await studioMedia(request,bucket,url.pathname);
      if(url.pathname.startsWith('/internal/'))return await handleInternal(request,env,url);
      if(url.pathname.startsWith('/api/'))return await handleViewer(request,env,url);
      return json({error:'Not found'},404);
    }catch(e){
      if(e instanceof QuotaExceeded)return json({error:e.message,code:'STORAGE_FULL'},507);
      console.error('quota request failed');return json({error:'ไม่สามารถตรวจสอบหรือบันทึกพื้นที่คลังได้'},503);
    }
  }
}
function isQuotaRoute(request,url) {
  if((url.pathname==='/api/storage'||url.pathname==='/internal/v1/storage')&&request.method==='GET')return true;
  if(['GET','HEAD'].includes(request.method))return false;
  if(url.pathname==='/api/login'||url.pathname==='/api/logout'||url.pathname==='/api/download-tickets')return false;
  return url.pathname.startsWith('/api/')||url.pathname.startsWith('/internal/');
}
export async function studioRequest(request, env) {
  const {pathname} = new URL(request.url);
  if (env.VAULT_SERVICE_TOKEN && studioPath.test(pathname)) {
    if (!env.IMAGE_BUCKET) return json({error:'R2 bucket binding is missing'},503);
    if (['GET','HEAD'].includes(request.method)) return studioMedia(request,env.IMAGE_BUCKET,pathname);
    if (!['PUT','DELETE'].includes(request.method)) return json({error:'Method not allowed'},405);
    if (!env.VAULT_QUOTA) return json({error:'Storage quota binding is missing; writes disabled'},503);
    const quota = env.VAULT_QUOTA.get(env.VAULT_QUOTA.idFromName('image-save-global'));
    return quota.fetch(new Request('https://studio-media.internal'+pathname,request));
  }
  const prefix = '/internal/v1/users/' + await viewerOwner(env) + '/';
  if (!env.VAULT_SERVICE_TOKEN || !['GET','POST','PUT'].includes(request.method) ||
      !(pathname.startsWith(prefix) || (pathname === '/internal/v1/storage' && request.method === 'GET'))) {
    return json({error:'Forbidden'},403);
  }
  const headers = new Headers(request.headers);
  headers.set('authorization', 'Bearer ' + env.VAULT_SERVICE_TOKEN);
  return worker.fetch(new Request(request,{headers}),env);
}

const worker = {
  async scheduled(event,env,ctx){
    ctx.waitUntil(env.VAULT_QUOTA.get(env.VAULT_QUOTA.idFromName('image-save-global')).fetch(new Request('https://vault-cleanup.internal/expire',{method:'POST'})));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if(url.hostname==='vault-cleanup.internal'||url.hostname==='studio-media.internal'||url.pathname.startsWith('/internal/v1/studio-media/'))return json({error:'Forbidden'},403);
      if((url.pathname.startsWith('/api/')||url.pathname.startsWith('/internal/'))&&url.protocol!=='https:')return json({error:'HTTPS required'},403);
      if(url.pathname.startsWith('/api/')&&(request.headers.get('sec-fetch-site')==='cross-site'||(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)))return json({error:'Forbidden'},403);
      if(isQuotaRoute(request,url)){
        const authorized=url.pathname.startsWith('/internal/')?serviceAuthorized(request,env):['/api/background-upload','/api/background-upload-chunks'].includes(url.pathname)?!!(await uploadTicket(request,env)):await verifySession(request,env);
        if(!authorized)return json({error:'Unauthorized'},401);
        if(!env.VAULT_QUOTA)return json({error:'Storage quota binding is missing; writes disabled'},503);
        return await env.VAULT_QUOTA.get(env.VAULT_QUOTA.idFromName('image-save-global')).fetch(request);
      }
      if (url.pathname.startsWith('/internal/')) return await handleInternal(request, env, url);
      if (url.pathname.startsWith('/api/')) return await handleViewer(request, env, url);
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
      // Cloudflare's default HTML canonicalization redirects /index.html to
      // its containing directory. Installed APKs deliberately reject redirects.
      // Keep that policy intact: serve the same content-addressed HTML bytes
      // via the canonical asset-binding path, without a client-side redirect.
      const updateHtml = /^\/__vault_update__\/[1-9]\d*\/[a-f0-9]{64}\/index\.html$/.test(url.pathname);
      const assetUrl = new URL(request.url);
      if (updateHtml) assetUrl.pathname = assetUrl.pathname.slice(0, -'index.html'.length);
      const asset = await env.ASSETS.fetch(updateHtml ? new Request(assetUrl, request) : request);
      const headers = new Headers(asset.headers);
      if (/^\/__vault_update__\/[1-9]\d*\/manifest\.json$/.test(url.pathname)) {
        headers.set('cache-control', 'no-cache, must-revalidate');
      }
      headers.set('x-content-type-options', 'nosniff');
      headers.set('referrer-policy', 'no-referrer');
      headers.set('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
      return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
    } catch (error) {
      console.error('image-save request failed');
      return json({ error: 'เกิดข้อผิดพลาดภายในระบบคลังภาพ' }, 500);
    }
  },
};

export default worker;
