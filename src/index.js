const IMAGE_TYPES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
]);
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_RE = /^[a-f0-9]{32}$/;
const SESSION_COOKIE = 'image_vault_session';
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra },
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
async function verifySession(request, env) {
  if (!env.VAULT_SESSION_SECRET) return false;
  const cookie = request.headers.get('cookie') || '';
  const token = cookie.split(';').map(x => x.trim()).find(x => x.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1) || '';
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra) return false;
  try {
    const key = await hmacKey(env.VAULT_SESSION_SECRET);
    const valid = await crypto.subtle.verify('HMAC', key, unb64url(sig), utf8.encode(body));
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(unb64url(body)));
    return payload?.sub === 'image-vault-viewer' && Number(payload.exp) > Math.floor(Date.now() / 1000);
  } catch { return false; }
}
async function viewerOwner(env) {
  const login = String(env.VAULT_DEFAULT_LOGIN || 'shared');
  return hex(await crypto.subtle.digest('SHA-256', utf8.encode(login))).slice(0, 32);
}
function serviceAuthorized(request, env) {
  const expected = env.VAULT_SERVICE_TOKEN;
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return !!expected && constantTimeEqual(given, expected);
}
function objectKey(userId, id, mime, createdAt = Date.now()) {
  const ext = IMAGE_TYPES.get(mime);
  const stamp = String(Math.max(0, Number(createdAt) || Date.now())).padStart(13, '0');
  // Reverse timestamp makes R2's lexicographic listing put newest images first.
  const order = String(9_999_999_999_999 - Number(stamp)).padStart(13, '0');
  return ext ? `users/${userId}/images/${order}_${id}.${ext}` : '';
}
function indexKey(userId, id) { return `users/${userId}/indexes/${id}.json`; }
async function getObjectKey(bucket, userId, id) {
  const index = await bucket.get(indexKey(userId, id));
  if (index) {
    try { const value = await index.json(); if (typeof value.key === 'string' && value.key.startsWith(`users/${userId}/images/`)) return value.key; } catch { /* stale index falls through */ }
  }
  // Compatibility fallback for any early/manual uploads using the original ID-only key.
  for (const ext of ['png', 'jpg', 'webp']) {
    const candidate = `users/${userId}/images/${id}.${ext}`;
    if (await bucket.head(candidate)) return candidate;
  }
  return '';
}
function itemFromObject(object) {
  const m = object.customMetadata || {};
  const filename = object.key.split('/').pop();
  const id = filename.includes('_') ? filename.slice(filename.indexOf('_') + 1).replace(/\.(png|jpg|webp)$/i, '') : filename.replace(/\.(png|jpg|webp)$/i, '');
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
  };
}
async function listObjects(bucket, userId, cursor, limit) {
  const result = await bucket.list({
    prefix: `users/${userId}/images/`,
    limit,
    ...(cursor ? { cursor } : {}),
    include: ['customMetadata', 'httpMetadata'],
  });
  return {
    // Object keys encode reverse timestamps, so R2's default lexicographic order is newest-first.
    items: result.objects.map(itemFromObject),
    truncated: !!result.truncated,
    cursor: result.truncated ? result.cursor : null,
  };
}
function contentResponse(object, download = false) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'private, max-age=300');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', "default-src 'none'; sandbox");
  headers.set('content-disposition', `${download ? 'attachment' : 'inline'}; filename="${object.key.split('/').pop()}"`);
  return new Response(object.body, { headers });
}


function validImageSignature(mime, b) {
  const matches = (offset, sig) => sig.every((n,i) => b[offset+i] === n);
  if (mime === 'image/png') return b.length >= 24 && matches(0,[137,80,78,71,13,10,26,10]);
  if (mime === 'image/jpeg') return b.length >= 4 && matches(0,[255,216,255]);
  if (mime === 'image/webp') return b.length >= 16 && matches(0,[82,73,70,70]) && matches(8,[87,69,66,80]);
  return false;
}
async function storeImage(request, env, userId, id, browserMeta = null) {
    const mime = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_TYPES.has(mime)) return json({ error: 'Only PNG, JPEG and WebP images are accepted' }, 415);
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_IMAGE_BYTES) return json({ error: 'Image exceeds the 50 MB limit' }, 413);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) return json({ error: 'Invalid image size' }, 413);
    let meta = browserMeta || {};
    if (browserMeta && !validImageSignature(mime, new Uint8Array(bytes))) return json({ error: 'ไฟล์ไม่ตรงกับชนิดภาพ' }, 415);
    if (!browserMeta) { try { meta = JSON.parse(new TextDecoder().decode(unb64url(request.headers.get('x-image-meta') || ''))); } catch { /* optional metadata */ } }
    const metadata = {
      mime,
      name: safeText(meta.name || `image-${id}.${IMAGE_TYPES.get(mime)}`, 180),
      createdAt: String(Math.max(0, Number(meta.createdAt) || Date.now())),
      archivedAt: String(Date.now()),
      prompt: safeText(meta.prompt, 500),
      model: safeText(meta.model, 160),
      provider: safeText(meta.provider, 120),
      aspect: safeText(meta.aspect, 24),
    };
    const key = objectKey(userId, id, mime, metadata.createdAt);
    if (!key) return json({ error: 'Unsupported image type' }, 415);
    const sha256 = await crypto.subtle.digest('SHA-256', bytes);
    await env.IMAGE_BUCKET.put(key, bytes, {
      sha256, // Ask R2 to verify the received object against the upload checksum.
      httpMetadata: { contentType: mime, cacheControl: 'private, max-age=300' },
      customMetadata: metadata,
    });
    const saved = await env.IMAGE_BUCKET.head(key);
    if (!saved || saved.size !== bytes.byteLength) return json({ error: 'Stored image verification failed' }, 502);
    await env.IMAGE_BUCKET.put(indexKey(userId, id), JSON.stringify({ key, mime, sizeBytes: saved.size }), { httpMetadata: { contentType: 'application/json' } });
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
      const o = await bucket.get(key);
      if (!o) return null;
      const item = itemFromObject(o);
      await o.body?.cancel();
      return item;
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
  const match = /^\/internal\/v1\/users\/([a-f0-9]{32})\/images(?:\/([0-9a-f-]{36}))?(?:\/file)?$/i.exec(url.pathname);
  if (!match) return json({ error: 'Not found' }, 404);
  const [, userId, id] = match;
  const isList = !id;
  if (isList && request.method === 'GET') {
    const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit')) || 100, 500));
    return json(await listObjects(env.IMAGE_BUCKET, userId, url.searchParams.get('cursor') || '', limit));
  }
  if (!isList && request.method === 'PUT') {
    return storeImage(request, env, userId, id);
  }
  if (!isList && request.method === 'GET') {
    const key = await getObjectKey(env.IMAGE_BUCKET, userId, id);
    const object = key ? await env.IMAGE_BUCKET.get(key) : null;
    return object ? contentResponse(object, url.searchParams.get('download') === '1') : json({ error: 'Not found' }, 404);
  }
  if (!isList && request.method === 'DELETE') {
    const key = await getObjectKey(env.IMAGE_BUCKET, userId, id);
    if (key) await env.IMAGE_BUCKET.delete(key);
    await env.IMAGE_BUCKET.delete(indexKey(userId, id));
    return json({ ok: true, id });
  }
  return json({ error: 'Method not allowed' }, 405, { allow: isList ? 'GET' : 'GET, PUT, DELETE' });
}

async function handleViewer(request, env, url) {
  if (!env.IMAGE_BUCKET) return json({ error: 'R2 bucket binding is missing' }, 503);
  if (!['GET','HEAD'].includes(request.method) && ((request.headers.get('origin') && request.headers.get('origin') !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site')) return json({error:'Forbidden'},403);
  if (url.pathname === '/api/login' && request.method === 'POST') {
    if (!env.VAULT_VIEW_PASSWORD || !env.VAULT_SESSION_SECRET) return json({ error: 'Viewer authentication is not configured' }, 503);
    const body = await request.json().catch(() => ({}));
    if (!constantTimeEqual(body.password, env.VAULT_VIEW_PASSWORD)) return json({ error: 'รหัสผ่านไม่ถูกต้อง' }, 401);
    const now = Math.floor(Date.now() / 1000);
    const token = await signSession(env.VAULT_SESSION_SECRET, { sub: 'image-vault-viewer', iat: now, exp: now + SESSION_SECONDS });
    return json({ ok: true }, 200, { 'set-cookie': `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_SECONDS}` });
  }
  if (url.pathname === '/api/logout' && request.method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
  }
  if (!(await verifySession(request, env))) return json({ error: 'ต้องเข้าสู่ระบบก่อน' }, 401);
  const owner = await viewerOwner(env);
  if (url.pathname === '/api/session' && request.method === 'GET') return json({ loggedIn: true });
  if (url.pathname === '/api/albums' || url.pathname.startsWith('/api/albums/')) return handleAlbums(request,env,url,owner);
  if (url.pathname === '/api/images' && request.method === 'POST') {
    const album = url.searchParams.get('album');
    if (album && (!ID_RE.test(album) || !(await env.IMAGE_BUCKET.head(albumKey(owner,album))))) return json({error:'ไม่พบอัลบั้ม'},404);
    const id = crypto.randomUUID();
    let name = '';
    try { name = decodeURIComponent(request.headers.get('x-image-name') || ''); } catch { return json({error:'ชื่อไฟล์ไม่ถูกต้อง'},400); }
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
  const media = /^\/api\/images\/([0-9a-f-]{36})(?:\/file)?$/i.exec(url.pathname);
  if (media) {
    const [, id] = media;
    if (request.method === 'GET') {
      const key = await getObjectKey(env.IMAGE_BUCKET, owner, id);
      const object = key ? await env.IMAGE_BUCKET.get(key) : null;
      return object ? contentResponse(object, url.searchParams.get('download') === '1') : json({ error: 'ไม่พบภาพ' }, 404);
    }
    if (request.method === 'DELETE') {
      const key = await getObjectKey(env.IMAGE_BUCKET, owner, id);
      if (key) await env.IMAGE_BUCKET.delete(key);
      await env.IMAGE_BUCKET.delete(indexKey(owner, id));
      return json({ ok: true });
    }
  }
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/internal/')) return await handleInternal(request, env, url);
      if (url.pathname.startsWith('/api/')) return await handleViewer(request, env, url);
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
      const asset = await env.ASSETS.fetch(request);
      const headers = new Headers(asset.headers);
      headers.set('x-content-type-options', 'nosniff');
      headers.set('referrer-policy', 'no-referrer');
      headers.set('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
      return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
    } catch (error) {
      console.error('image-save request failed', error?.message || error);
      return json({ error: 'เกิดข้อผิดพลาดภายในระบบคลังภาพ' }, 500);
    }
  },
};
