// Optional browser checks: node test/ui-smoke.mjs
// Requires Playwright + Chromium (or UI_CHROME_PATH=/usr/bin/google-chrome).
// UI_CHROME_ARGS optionally supplies an array of extra launch flags as JSON.
// UI_SMOKE_ARTIFACTS controls the screenshot directory outside the source tree.
// All HTTP APIs and Android bridges are fixtures;
// VaultOffline, its encryption, IndexedDB, and the application UI are real.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, extname } from 'node:path';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); }
catch (error) {
  if (!process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES) throw error;
  playwright = createRequire(join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES, 'fixture.cjs'))('playwright');
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(root, 'public');
const artifacts = process.env.UI_SMOKE_ARTIFACTS || await mkdtemp(join(tmpdir(), 'image-vault-ui-'));
await mkdir(artifacts, { recursive: true });
const png = await readFile(join(publicDir, 'icon-192.png'));
// Four-second VP8 fixture with blue and red keyframes, generated with FFmpeg; no external media.
const webm=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMXEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggLL7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAr0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIbQzvVjH+PxucgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JCwgWC6gUCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIbQzvVjH+PxtnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjA0LjAwMDAwMDAwMAAfQ7Z1QSLngQCjwoEAAICwAwCdASpgAEAAAYcIhYWImYSICAICdaoCBp/tTXyDXR7FnTp06OD+/EUF/9Tp/+p0//U6f/U6f43m81qxAKPHgQPogPADAJ0BKmAAQAAARwiFhYiZhIgCAgJ1qgP4AgbBMwZ06dOnTp06dOjg/v9NEv/8SqfxKp/Eqn/xKp/9GH8MP4Yf3hCjx4EH0IAwBACdASpgAEAAAEcIhYWImYSIAgICdaoD+AP6AgbycwZ06dOnTp06dOjg/v1u8//kb+PnRv/I4//8Sp7jieP//EaAo8eBC7iAMAQAnQEqYABAAABHCIWFiJmEiAICAnWqA/gD+gIG8nMGdOnTp06dOnTo4P79bvP/5G/j50b/yOP//Eqe44nj//xGgBxTu2vHu4+zgQC3iveBAfGCAaPwgQO7kLOCA+i3iveBAfGCAaPwgUe7kLOCB9C3iveBAfGCAaPwgZC7kLOCC7i3iveBAfGCAaPwgdk=','base64');
const password = 'fixture-password-only';
const activeUiVersion = /name="vault-ui-version" content="(\d+)"/.exec(await readFile(join(publicDir, 'index.html'), 'utf8'))[1];
const nextUiVersion = String(Number(activeUiVersion) + 1);
const albumFixture = { id: '10000000-1111-4111-8111-000000000000', name: 'ภาพจากกองถ่ายและเบื้องหลัง' };
const items = Array.from({ length: 75 }, (_, n) => {
  const i = 75 - n;
  return { id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `image-${String(i).padStart(3, '0')}.png`, mime: 'image/png', sizeBytes: png.length, createdAt: 1700000000000 + i * 60000, archivedAt: 1700000000000 + i * 60000 };
});
const emptyAlbum = { id: '20000000-1111-4111-8111-000000000000', name: 'อัลบั้มใหม่' };
const manualCovers = new Map(),manualCrop = new Map();
const deletedCacheFixtures = new Set();
const bulkDeleted=new Set(),bulkFailRemove=new Set(),bulkMembership=new Map([[albumFixture.id,new Set(items.slice(0,3).map(x=>x.id))],[emptyAlbum.id,new Set()]]);
const requests = [];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const scenario = /(?:^|;\s*)smoke_scenario=([^;]+)/.exec(request.headers.cookie || '')?.[1] || 'current';
  const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); };
  try {
    if (url.pathname.startsWith('/api/')) {
      requests.push({ scenario, path: url.pathname, search: url.search, method: request.method });
      const cover=/^\/api\/images\/([a-f0-9-]+)\/cover$/.exec(url.pathname);
      if(cover){
        if(request.method==='PUT'){
          const chunks=[];for await(const part of request)chunks.push(part);
          manualCovers.set(cover[1],Buffer.concat(chunks));if(request.headers['x-cover-crop'])manualCrop.set(cover[1],request.headers['x-cover-crop']);return json(200,{ok:true});
        }
        const bytes=manualCovers.get(cover[1]);
        if(!bytes)return json(404,{error:'ยังไม่ได้เลือกภาพปก'});
        response.writeHead(200,{'content-type':'image/webp','cache-control':'private, no-store',...(manualCrop.has(cover[1])?{'x-cover-crop':manualCrop.get(cover[1])}:{})});response.end(bytes);return;
      }
      if(scenario==='upload-progress'&&url.pathname==='/api/images'&&request.method==='POST'){
        let size=0;for await(const part of request)size+=part.length;
        await new Promise(resolve=>setTimeout(resolve,1400));
        return json(200,{id:'80000000-1111-4111-8111-000000000001',name:decodeURIComponent(request.headers['x-image-name']||'upload.png'),mime:request.headers['content-type'],sizeBytes:size,createdAt:Date.now()});
      }
      let raw = '';
      for await (const part of request) raw += part;
      const body = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/api/login') return json(body.password === password ? 200 : 401, { ok: body.password === password });
      if (url.pathname === '/api/logout') return json(200, { ok: true });
      if (url.pathname === '/api/capabilities') return ['current','video','albums','cover-cache','bulk','upload-progress'].includes(scenario) ? json(200, { version: '1.0.0-alpha.14', features: { backgroundDownloads: true, backgroundUploads: true, offlineLibrary: true } }) : json(404, { error: 'Not found' });
      if (url.pathname === '/api/images') {
        const start=Number(url.searchParams.get('cursor')||0);
        const list=items.map((item,i)=>((scenario==='video'||scenario==='bulk')&&i===0||scenario==='cover-cache'&&i<2)?{...item,name:scenario==='video'?'test-video.webm':'test-video-'+i+'.webm',mime:'video/webm',sizeBytes:webm.length}:item).filter(item=>(scenario!=='cover-cache'||!deletedCacheFixtures.has(item.id))&&(scenario!=='bulk'||!bulkDeleted.has(item.id)));
        return json(200,{items:list.slice(start,start+40),cursor:start+40<list.length?String(start+40):null});
      }
      if(scenario==='cover-cache'&&request.method==='DELETE'&&/^\/api\/images\/[a-f0-9-]+$/.test(url.pathname)){
        deletedCacheFixtures.add(url.pathname.split('/').at(-1));return json(200,{ok:true});
      }
      if(scenario==='bulk'){
        const member=/^\/api\/albums\/([^/]+)\/(members|images\/([^/]+))$/.exec(url.pathname);
        if(member&&bulkMembership.has(member[1])){
          const ids=bulkMembership.get(member[1]);
          if(member[2]==='members')return json(200,{ids:[...ids],cursor:null});
          if(request.method==='PUT'){ids.add(member[3]);return json(200,{ok:true});}
          if(request.method==='DELETE'){if(member[1]===albumFixture.id&&bulkFailRemove.delete(member[3]))return json(503,{error:'จำลองนำออกจากต้นทางไม่สำเร็จ'});ids.delete(member[3]);return json(200,{ok:true});}
        }
        if(request.method==='DELETE'&&/^\/api\/images\/[a-f0-9-]+$/.test(url.pathname)){
          const id=url.pathname.split('/').at(-1);bulkDeleted.add(id);for(const ids of bulkMembership.values())ids.delete(id);return json(200,{ok:true});
        }
      }
      if (url.pathname === '/api/albums') return json(200, { items: ['albums','bulk'].includes(scenario) ? [albumFixture, emptyAlbum] : [], cursor: null });
      if (scenario === 'albums' && url.pathname === '/api/albums/' + albumFixture.id + '/members') return json(200, { ids: [items[0].id, items[2].id], cursor: null });
      if (scenario === 'albums' && url.pathname === '/api/albums/' + emptyAlbum.id + '/members') return json(200, { ids: [], cursor: null });
      if (scenario === 'albums' && url.pathname === '/api/projects') return json(200, { projects: [] });
      if (url.pathname === '/api/storage') return json(200, { usedBytes: png.length * items.length, limitBytes: 9990000000, remainingBytes: 9990000000 - png.length * items.length, reserveBytes: 0, maxUploadBytes: 9990000000 - png.length * items.length });
      if (url.pathname === '/api/download-tickets') {
        if (scenario === 'unsupported') return json(404, { error: 'Not found' });
        if (!body.ids?.length) return json(400, { error: 'Invalid IDs' });
        return json(200, { tickets: body.ids.map(id => { const item = items.find(item => item.id === id); return { id, size: item.sizeBytes, etag: '"fixture-etag"', exp: Math.floor(Date.now() / 1000) + 3600, ticket: 'fixture-ticket-never-used-on-network' }; }) });
      }
      const existingName=name=>items.find(item=>item.name.toLowerCase()===String(name).toLowerCase());
      if(url.pathname==='/api/upload-check'){const item=existingName(url.searchParams.get('name'));return json(200,item?{duplicate:true,id:item.id,name:item.name}:{duplicate:false});}
      if(/^\/api\/images\/[a-f0-9-]+\/offline-proof$/.test(url.pathname)){
        const item=items.find(x=>url.pathname.includes(x.id));
        if(!item)return json(404,{error:'Not found'});
        if(Number(url.searchParams.get('size'))!==item.sizeBytes||url.searchParams.get('mime')!==item.mime)return json(409,{error:'ชื่อซ้ำ แต่ขนาดหรือชนิดไฟล์ไม่ตรงกับคลาวด์'});
        return json(200,{item,offset:0,length:png.length,revision:'fixture-version',sha256:createHash('sha256').update(png).digest('hex')});
      }
      if (url.pathname === '/api/upload-tickets') return json(200, { ...(body.reuseOffline?{reuseOffline:true}:{}),tickets: body.files.map((file, n) => ({ id: `10000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`, name: file.name, mime: file.mime, size: file.size, ticket: 'fixture-upload-ticket', protocol: 2,...(body.reuseOffline&&existingName(file.name)?{skipExistingId:existingName(file.name).id}:{}) })) });
      if (/^\/api\/images\/[a-f0-9-]+\/file$/.test(url.pathname)) {
        if((scenario==='video'||scenario==='bulk')&&url.pathname.includes(items[0].id)||scenario==='cover-cache'&&items.slice(0,2).some(item=>url.pathname.includes(item.id))){
          const range=/^bytes=(\d+)-(\d*)$/.exec(request.headers.range||'');
          if(range){const start=Number(range[1]),end=range[2]?Number(range[2]):webm.length-1;if(start>=webm.length||start>end)return json(416,{error:'Invalid range'});const bytes=webm.subarray(start,Math.min(end+1,webm.length));response.writeHead(206,{'content-type':'video/webm','accept-ranges':'bytes','content-range':`bytes ${start}-${start+bytes.length-1}/${webm.length}`,'content-length':bytes.length,'cache-control':'no-store'});response.end(bytes);return;}
          response.writeHead(200,{'content-type':'video/webm','accept-ranges':'bytes','content-length':webm.length,'cache-control':'no-store'});response.end(webm);return;
        }
        const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range || '');
        if (range) {
          const start = Number(range[1]), end = Number(range[2]);
          if (start > end || end >= png.length) return json(416, { error: 'Invalid range' });
          const bytes = png.subarray(start, end + 1);
          response.writeHead(206, { 'content-type': 'image/png', 'etag': '"fixture-etag"', 'content-range': `bytes ${start}-${end}/${png.length}`, 'content-length': bytes.length, 'cache-control': 'no-store' }); response.end(bytes); return;
        }
        response.writeHead(200, { 'content-type': 'image/png', 'etag': '"fixture-etag"', 'content-length': png.length, 'cache-control': 'no-store' }); response.end(png); return;
      }
      return json(404, { error: 'Unhandled fixture endpoint' });
    }
    const assetPath=url.pathname.replace(/^\/__vault_app__\/(?:16|17|18|19)\//,'/');
    const path = resolve(publicDir, '.' + (assetPath === '/' ? '/index.html' : assetPath));
    if (!path.startsWith(publicDir + '/')) return json(403, { error: 'Forbidden' });
    const content = await readFile(path);
    response.writeHead(200, { 'content-type': mime[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' }); response.end(content);
  } catch (error) { json(500, { error: error.message }); }
});
const extraArgs = JSON.parse(process.env.UI_CHROME_ARGS || '[]');
assert.ok(Array.isArray(extraArgs) && extraArgs.every(value => typeof value === 'string'), 'UI_CHROME_ARGS must be a JSON array of strings');
const browser = await playwright.chromium.launch({ headless: true, ...(process.env.UI_CHROME_PATH ? { executablePath: process.env.UI_CHROME_PATH } : {}), args: ['--no-sandbox', ...extraArgs] });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const results = [];

async function fixture(width = 393, scenario = 'current') {
  const context = await browser.newContext({ viewport: { width, height: width > 650 ? 900 : 780 }, serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/145.0.0.0 Mobile Safari/537.36 ImageVaultAndroid/3', locale: 'th-TH' });
  await context.addCookies([{ name: 'smoke_scenario', value: scenario, url: origin }]);
  await context.addInitScript(({scenario, nextUiVersion}) => {
    const state = window.__nativeFixture = { started: 0, running: false, paused: false, jobs: [], uploadCalls: 0 };
    const bridge = handler => ({ onmessage: null, postMessage(raw) { const request = JSON.parse(raw); setTimeout(() => this.onmessage?.({ data: JSON.stringify(handler(request)) }), 5); } });
    if(scenario==='bulk'){
      state.exports=[];let active=null;
      window.VaultGallery=bridge(q=>{
        if(q.type==='start'){if(active)return {ok:false,error:'busy'};active={id:q.id,name:q.name,mime:q.mime,size:q.size,bytes:0};return {ok:true};}
        if(!active||active.id!==q.id)return {ok:false,error:'invalid id'};
        if(q.type==='chunk'){active.bytes+=atob(q.data).length;return {ok:true};}
        if(q.type==='finish'){if(active.bytes!==active.size)return {ok:false,error:'size mismatch'};state.exports.push(active);active=null;return {ok:true};}
        if(q.type==='cancel'){active=null;return {ok:true};}
        return {ok:false};
      });
    }
    window.VaultNetwork = { onmessage:null, postMessage(raw) { const request=JSON.parse(raw); if(request.rates)state.lastRates=request.rates; setTimeout(()=>this.onmessage?.({data:JSON.stringify({ok:true,wifi:!scenario.startsWith('ui-update-'),limiter:true,uploading:false,uploadRate:0})}),request.rates&&state.slowRates?2500:5); } };
    if(scenario.startsWith('ui-update-')){
      state.uiCalls=[];state.uiOnline=true;Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>state.uiOnline});window.VaultUiUpdate={onmessage:null,postMessage(op){state.uiCalls.push(op);const legacy=scenario.endsWith('-16');const status=op==='status'?'bundled':op==='reset'?'reset':'ready';const value=legacy?status:JSON.stringify({status,source:'bundled',apkVersion:scenario.endsWith('-19')?'1.0.2':scenario.endsWith('-18')?'1.0.1':'1.0.0-alpha.17',...(status==='ready'?{pending:true,pendingVersion:nextUiVersion,pendingRevision:'bbbbbbbbbbbb'}:{})});setTimeout(()=>this.onmessage?.({data:value}),5);}};
    }
    state.uploadJobs=[{key:'fixture-job',name:'fixture-upload.png',status:'กำลังอัปโหลด',percent:20,speed:15,paused:false,editable:true}];
    if(scenario==='picker-recovery'){
      state.savedDraft={count:3,album:'',active:false,busy:false};state.draftCalls=[];
      window.VaultDraft=bridge(request=>{state.draftCalls.push(request.op);if(request.op==='discard'||request.op==='complete')state.savedDraft={count:0,busy:false};return {ok:true,...state.savedDraft};});
    }
    window.VaultUpload = bridge(request => { if(request.queueOp){const job=state.uploadJobs.find(j=>j.key===request.key);if(job&&request.queueOp==='remove')state.uploadJobs=[];else if(job&&['pause','resume'].includes(request.queueOp)){job.paused=request.queueOp==='pause';job.status=job.paused?'พัก':'กำลังอัปโหลด';}return {ok:true,wifi:true,rate:25,jobs:state.uploadJobs};}if (request.queue || request.cancel) return { ok: true }; state.uploadCalls++;state.lastUpload=request.tickets;if(state.acceptUpload){state.uploadJobs=request.tickets.map((t,i)=>({key:'live-'+i,name:t.name,status:'กำลังอัปโหลด',percent:20,speed:15,paused:false,editable:true}));return {ok:true};}return { ok: false, error: 'จำลองคิว Android ไม่พร้อม' }; });
    window.VaultDownload = bridge(request => {
      if (request.op === 'start') { state.started++; state.running = true; state.jobs = request.jobs; return { ok: true }; }
      if (request.op === 'pause') { state.paused = request.paused; return { ok: true }; }
      if (request.op === 'clear') { state.running = false; state.jobs = []; return { ok: true }; }
      if (request.op === 'status') return { ok: true, running: state.running, paused: state.paused, jobs: (request.jobs || []).map(job => ({ jobId: job.jobId, offset: job.start, active: state.running && state.jobs.some(j=>j.jobId===job.jobId), state: state.running && state.jobs.some(j=>j.jobId===job.jobId) ? 'กำลังดาวน์โหลด' : 'รอคิว', speed: 0 })) };
      return { ok: true };
    });
  },{scenario, nextUiVersion});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin+(scenario.startsWith('ui-update-')?'/__vault_app__/'+scenario.split('-').at(-1)+'/index.html':''), { waitUntil: 'domcontentloaded' });
  await page.locator('#password').fill(password);
  await page.locator('#loginButton').click();
  await page.waitForFunction(() => !document.getElementById('appView').classList.contains('hidden') && document.getElementById('galleryTotal').textContent.includes('75') && window.VaultOffline.ready(), null, { timeout: 15000 });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  return { context, page, errors };
}

async function visibleAndHit(locator, label) {
  await locator.waitFor({ state: 'visible' });
  const geometry = await locator.evaluate(element => {
    const r = element.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height, viewportWidth: innerWidth, viewportHeight: innerHeight, hit: element.contains(document.elementFromPoint(x, y)) };
  });
  assert.ok(geometry.x >= -1 && geometry.y >= -1 && geometry.right <= geometry.viewportWidth + 1 && geometry.bottom <= geometry.viewportHeight + 1 && geometry.hit, `${label} must be fully visible and tappable: ${JSON.stringify(geometry)}`);
  return geometry;
}

async function check(name, callback) {
  try { const detail = await callback(); results.push({ name, ok: true, ...detail }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, ok: false, error: error.stack }); console.error(`FAIL ${name}: ${error.message}`); }
}

try {
  for (const width of [320, 360, 393, 1280]) await check(`settings-visible-${width}`, async () => {
    const { context, page, errors } = await fixture(width);
    try {
      assert.equal(await page.locator('#offlineSettings').evaluate(element => Boolean(element.closest('details'))), false, 'Settings must be directly accessible without opening a menu');
      await visibleAndHit(page.locator('#offlineSettings'), 'Settings button');
      assert.match(await page.locator('#offlineSettings').innerText(), /ตั้งค่า/);
      await visibleAndHit(page.locator('.top .extra-dim-toggle'),'Extra dim button');
      const layout = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
        thaiFontReady: [...document.fonts].some(face => face.family.includes('Vault Thai') && face.status === 'loaded')
      }));
      assert.ok(layout.thaiFontReady, 'Thai labels must render using the offline shell font');
      assert.ok(layout.documentWidth <= layout.viewportWidth + 1, 'Gallery overflows: ' + JSON.stringify(layout));
      await page.screenshot({ path: join(artifacts, `gallery-${width}.png`) });
      await page.evaluate(() => window.scrollTo(0, 900));
      await visibleAndHit(page.locator('#offlineSettings'), 'Settings button while gallery is scrolled');
      await page.locator('#offlineSettings').click();
      await page.locator('#offlineSettingsDialog[open]').waitFor();
      await page.waitForFunction(() => !document.getElementById('saveOfflineSettings').disabled && document.getElementById('mobileDown').value !== '');
      const close = page.locator('.settings-header [data-close="offlineSettingsDialog"]');
      await visibleAndHit(close, 'Settings close button');
      await visibleAndHit(page.locator('#saveOfflineSettings'), 'Settings save button');
      await page.screenshot({ path: join(artifacts, `settings-${width}.png`) });
      await page.locator('.settings-body').evaluate(element => { element.scrollTop = element.scrollHeight; });
      await visibleAndHit(close, 'Settings close button after scrolling');
      await visibleAndHit(page.locator('#saveOfflineSettings'), 'Settings save button after scrolling');
      await page.screenshot({ path: join(artifacts, `settings-bottom-${width}.png`) });
      await close.click();
      assert.equal(await page.locator('#offlineSettingsDialog').evaluate(element => element.open), false);
      assert.deepEqual(errors, []);
      return { width };
    } catch (error) { await page.screenshot({ path: join(artifacts, `failure-${width}.png`) }).catch(() => {}); throw error; }
    finally { await context.close(); }
  });

  await check('extra-dim-mobile-offline-viewer-and-login', async () => {
    const {context,page,errors}=await fixture(360);
    const moon=page.locator('.top .extra-dim-toggle'),slider=page.locator('#extraDimLevel');
    const shade=selector=>page.locator(selector).evaluate(el=>getComputedStyle(el,'::after').backgroundColor);
    try {
      assert.equal(await moon.getAttribute('aria-pressed'),'false');
      await page.emulateMedia({colorScheme:'light'});
      await moon.click();
      assert.equal(await slider.inputValue(),'25');
      assert.equal(await shade('.top'),'rgba(0, 0, 0, 0.75)');
      assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(0, 0, 0)');
      await page.screenshot({path:join(artifacts,'extra-dim-mobile.png')});
      await page.locator('#extraDimDone').click();
      await page.locator('#grid .photo').first().click();
      await page.locator('#viewer[open]').waitFor();
      assert.equal(await shade('#viewer'),'rgba(0, 0, 0, 0.75)');
      const name=await page.locator('#viewerName').innerText();
      await page.locator('.viewer-top .extra-dim-toggle').click();
      await slider.press('Home');
      await slider.press('ArrowRight');
      assert.equal(await slider.inputValue(),'10');
      assert.equal(await page.locator('#viewerName').innerText(),name);
      await slider.press('Escape');
      assert.equal(await page.locator('#viewer').isVisible(),true);
      assert.equal(await shade('#viewer'),'rgba(0, 0, 0, 0.9)');
      await page.screenshot({path:join(artifacts,'extra-dim-viewer.png')});
      await page.locator('#closeViewer').click();
      // Losing the connection intentionally dismisses the cloud viewer.
      await context.setOffline(true);
      await moon.click();
      await slider.press('Home');
      await page.locator('#extraDimDone').click();
      await page.locator('#offlineSettings').click();
      assert.equal(await shade('#offlineSettingsDialog'),'rgba(0, 0, 0, 0.95)');
      await context.setOffline(false);
      await page.reload();
      await page.locator('#loginView .extra-dim-toggle').click();
      assert.equal(await slider.inputValue(),'5');
      await page.locator('#extraDimOff').click();
      assert.equal(await page.locator('[data-extra-dim]').count(),0);
      assert.equal(await page.locator('meta[name=theme-color]').getAttribute('content'),'#172b43');
      await page.emulateMedia({colorScheme:'dark'});
      await page.locator('#loginView .extra-dim-toggle').click();
      assert.equal(await slider.inputValue(),'5');
      await page.locator('#extraDimOff').click();
      assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).colorScheme),'dark');
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  });

  await check('settings-save-reopen-and-reload', async () => {
    const { context, page, errors } = await fixture();
    try {
      await page.locator('#offlineSettings').click();
      await page.waitForFunction(() => !document.getElementById('saveOfflineSettings').disabled && document.getElementById('mobileDown').value !== '');
      await page.locator('#prefAuto').check();
      await page.locator('#prefKeepUpload').uncheck();
      await page.locator('[name=offlineNetwork][value=all]').check();
      for (const [id, value] of Object.entries({ mobileDown: '45', mobileUp: '17', wifiDown: '250', wifiUp: '75' })) await page.locator('#' + id).fill(value);
      await page.evaluate(()=>{window.__nativeFixture.slowRates=true;});
      await page.locator('#saveOfflineSettings').click();
      await page.waitForFunction(() => !document.getElementById('offlineSettingsDialog').open, null, {timeout:2000});
      await page.waitForFunction(()=>window.__nativeFixture.lastRates?.mobileDown===45);
      await page.evaluate(()=>{window.__nativeFixture.slowRates=false;});
      await page.locator('#offlineSettings').click();
      await page.waitForFunction(() => document.getElementById('mobileDown').value === '45');
      assert.equal(await page.locator('#prefAuto').isChecked(), true);
      assert.equal(await page.locator('#prefKeepUpload').isChecked(), false);
      assert.equal(await page.locator('[name=offlineNetwork][value=all]').isChecked(), true);
      for (const [id, value] of Object.entries({ mobileDown: '45', mobileUp: '17', wifiDown: '250', wifiUp: '75' })) assert.equal(await page.locator('#' + id).inputValue(), value);
      const saved = await page.evaluate(() => window.VaultOffline.settings());
      assert.deepEqual(Object.fromEntries(['auto', 'keepUpload', 'network', 'mobileDown', 'mobileUp', 'wifiDown', 'wifiUp'].map(key => [key, saved[key]])), { auto: true, keepUpload: false, network: 'all', mobileDown: 45, mobileUp: 17, wifiDown: 250, wifiUp: 75 });
      await page.locator('.settings-header [data-close="offlineSettingsDialog"]').click();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('#password').fill(password);
      await page.locator('#loginButton').click();
      await page.waitForFunction(() => window.VaultOffline.ready() && !document.getElementById('appView').classList.contains('hidden'));
      await page.locator('#offlineSettings').click();
      await page.waitForFunction(() => document.getElementById('mobileDown').value === '45');
      assert.equal(await page.locator('#prefAuto').isChecked(), true);
      assert.equal(await page.locator('[name=offlineNetwork][value=all]').isChecked(), true);
      assert.deepEqual(errors, []);
      return { storage: 'Real encrypted VaultOffline and IndexedDB' };
    } finally { await context.close(); }
  });

  await check('settings-read-error-visible', async () => {
    const { context, page } = await fixture();
    try {
      await page.evaluate(() => { window.VaultOffline.settings = async () => { throw new Error('จำลองอ่านการตั้งค่าไม่สำเร็จ'); }; });
      await page.locator('#offlineSettings').click();
      await page.locator('#offlineSettingsDialog[open]').waitFor({ timeout: 3000 });
      await page.waitForFunction(() => document.getElementById('offlineSettingsStatus').textContent.includes('จำลองอ่านการตั้งค่าไม่สำเร็จ'));
      await visibleAndHit(page.locator('#offlineSettingsStatus'), 'Visible settings load error');
      assert.equal(await page.locator('#saveOfflineSettings').isDisabled(), true, 'Failed read must not allow overwriting settings with defaults');
      await page.screenshot({ path: join(artifacts, 'settings-error.png') });
    } finally { await context.close(); }
  });

  await check('sorting-includes-all-api-pages', async () => {
    const { context, page, errors } = await fixture();
    try {
      assert.equal(await page.locator('#grid .photo').count(), 60);
      await page.locator('#openSort').click();
      await page.locator('#sortOptions button').filter({ hasText: 'ชื่อ A → Z / ก → ฮ' }).click();
      await page.waitForFunction(() => document.querySelector('#grid .photo-name')?.textContent === 'image-001.png');
      assert.equal(await page.locator('#grid .photo-name').nth(59).innerText(), 'image-060.png');
      await page.locator('#more').click();
      assert.equal(await page.locator('#grid .photo').count(), 75);
      assert.equal(await page.locator('#grid .photo-name').last().innerText(), 'image-075.png');
      assert.ok(requests.some(request => request.path === '/api/images' && request.search.includes('cursor=40')));
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  for(const width of [320,360,393,1280]) await check('compact-gallery-'+width,async()=>{
    const {context,page,errors}=await fixture(width);
    try{
      assert.equal(await page.locator('#quickOfflineSettings').count(),0);
      assert.equal(await page.locator('#openProjects').count(),1);
      assert.equal(await page.locator('.offline-badge:visible').count(),0);
      const bounds=async()=>page.locator('#openSort,[data-gallery-type]').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height];}));
      const initial=await bounds();assert.ok(Math.abs(initial[0][1]-initial[1][1])<5);
      for(const type of ['image','video','all']){await page.locator('[data-gallery-type="'+type+'"]').click();assert.deepEqual(await bounds(),initial);assert.equal(await page.locator('[data-gallery-type="'+type+'"]').getAttribute('aria-pressed'),'true');}
      await page.locator('#openSort').click();await page.locator('#sortOptions button').filter({hasText:'ขนาดใหญ่ → เล็ก'}).click();assert.deepEqual(await bounds(),initial);
      assert.equal(await page.locator('#sortShort').innerText(),'ใหญ่สุด');
      assert.deepEqual(errors,[]);
      await page.screenshot({path:join(artifacts,'compact-'+width+'.png')});
    }finally{await context.close();}
  });
  await check('library-navigation-and-empty-filters', async () => {
    const {context, page, errors} = await fixture(360, 'albums');
    try {
      const albums = page.locator('#albumPicker');
      const storage = page.locator('#storageBox');
      const albumTab = page.getByRole('button', {name: albumFixture.name, exact: true});
      const openAlbums = () => albums.locator('summary').click();
      assert.equal(await page.locator('#count').innerText(), '75', 'Summary covers the whole album');
      assert.equal(await page.locator('#grid .photo').count(), 60);
      const requestCount = path => requests.filter(r => r.scenario === 'albums' && r.path === path).length;
      const listsBefore = requestCount('/api/images');
      await openAlbums();
      await albumTab.click();
      await page.waitForFunction(() => document.getElementById('count').textContent === '2');
      assert.equal(await page.locator('#collectionTitle').innerText(), albumFixture.name);
      assert.equal(await albums.getAttribute('open'), null);
      await page.locator('[data-gallery-type=video]').click();
      assert.equal(await page.locator('#emptyTitle').innerText(), 'ไม่พบไฟล์ที่ตรงกัน');
      assert.equal(await page.locator('#emptyUpload').isVisible(), false);
      await page.locator('#clearFilters').click();
      assert.equal(await page.locator('#grid .photo').count(), 2);
      await page.locator('#search').fill('nonmatching');
      await page.locator('#onlyReady').check();
      await page.locator('#clearFilters').click();
      assert.equal(await page.locator('#search').inputValue(), '');
      assert.equal(await page.locator('#onlyReady').isChecked(), false);
      await openAlbums();
      await page.locator('#albums [data-album=""]').click();
      await openAlbums();
      await albumTab.click();
      assert.equal(requestCount('/api/images'), listsBefore, 'Switching albums reuses the catalog');
      assert.equal(requestCount('/api/albums/' + albumFixture.id + '/members'), 1);
      await storage.locator('summary').click();
      await visibleAndHit(page.locator('#storageProgress'), 'Cloud usage meter');
      await page.keyboard.press('Escape');
      assert.equal(await storage.getAttribute('open'), null);
      assert.equal(await storage.locator('summary').evaluate(el => el === document.activeElement), true);
      await page.locator('#openProjects').click();
      await page.getByText('ยังไม่มีโปรเจกต์', {exact: true}).waitFor();
      await page.locator('[data-close=projectsDialog]').click();
      await page.setViewportSize({width: 1024, height: 800});
      await albumTab.waitFor();
      assert.equal(await albumTab.getAttribute('aria-pressed'), 'true');
      await visibleAndHit(page.locator('#storageProgress'), 'Desktop cloud usage');
      await page.getByRole('button', {name: emptyAlbum.name, exact: true}).click();
      await page.getByRole('heading', {name: 'อัลบั้มนี้ยังว่างอยู่'}).waitFor();
      assert.equal(await page.locator('#emptyUpload').isVisible(), true);
      await page.locator('#albums [data-album="@offline"]').click();
      await page.getByRole('heading', {name: 'ไฟล์ในเครื่อง', exact: true}).waitFor();
      assert.equal(await page.locator('#emptyUpload').isVisible(), false);
      await page.emulateMedia({colorScheme: 'dark'});
      await page.screenshot({path: join(artifacts, 'offline-library-dark.png')});
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
  await check('app-owned-settings-select',async()=>{
    const {context,page,errors}=await fixture();
    try{
      await page.locator('#offlineSettings').click();
      await page.waitForFunction(()=>!document.getElementById('saveOfflineSettings').disabled);
      await page.locator('#mobilePresetChoice').click();await page.locator('#choiceDialog[open]').waitFor();
      await page.locator('#choiceOptions button').filter({hasText:'สมดุล'}).click();
      assert.equal(await page.locator('#mobileDown').inputValue(),'50');assert.equal(await page.locator('#mobileUp').inputValue(),'25');assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('three-column-gallery-and-saved-video-cover',async()=>{
    const {context,page,errors}=await fixture(393,'video');
    try{
      await page.locator('[data-gallery-type="video"]').click();
      const card=page.locator('#grid .photo.video');
      await card.click();
      await page.waitForFunction(()=>document.getElementById('viewerVideo').readyState>=2);
      await page.locator('#viewerMenu summary').click();
      await page.locator('#viewerCover').click();
      await page.locator('#coverDialog[open]').waitFor();
      await page.locator('#coverSeek').evaluate(input=>{input.value='600';input.dispatchEvent(new Event('input',{bubbles:true}));});
      await page.waitForFunction(()=>document.getElementById('coverSave').disabled===false && document.getElementById('viewerVideo').currentTime>1);
      await page.locator('#coverSave').click();
      await page.waitForFunction(()=>!document.getElementById('coverDialog').open);
      assert.ok(manualCovers.get(items[0].id)?.length>20);
      assert.equal(await card.locator('.video-cover').count(),1);
      await page.locator('#closeViewer').click();
      await page.reload();
      await page.locator('#password').fill(password);await page.locator('#loginButton').click();
      await page.locator('[data-gallery-type="video"]').click();
      await page.locator('#grid .photo.video .video-cover').waitFor();
      assert.ok(requests.some(x=>x.path.endsWith('/cover')&&x.method==='GET'));
      await page.locator('[data-gallery-type="all"]').click();
      const columns=await page.locator('#grid .photo').evaluateAll(es=>es.slice(0,4).map(e=>Math.round(e.getBoundingClientRect().left)));
      assert.equal(new Set(columns.slice(0,3)).size,3);
      assert.equal(columns[3],columns[0]);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('photo cover preview matches gallery, pans, zooms and survives reload',async()=>{
    const {context,page,errors}=await fixture(393,'current');
    const id=items[2].id,card=page.locator('#grid [data-view="'+id+'"]');
    try{
      await card.click();
      await page.waitForFunction(()=>document.getElementById('viewerImage').naturalWidth>0);
      const original=await page.locator('#viewerImage').getAttribute('src');
      await page.locator('#viewerMenu summary').click();await page.locator('#viewerCover').click();
      await page.waitForFunction(()=>!document.getElementById('coverSave').disabled);
      const ratio=await page.locator('#coverPreview').evaluate(el=>({width:el.width,height:el.height,ratio:el.getBoundingClientRect().width/el.getBoundingClientRect().height}));
      assert.equal(ratio.width/ratio.height,4/3);assert.ok(Math.abs(ratio.ratio-4/3)<0.02);
      await page.locator('#cropFit').click();assert.ok(Number(await page.locator('#cropZoom').inputValue())<100);
      await page.locator('#cropReset').click();assert.equal(await page.locator('#cropZoom').inputValue(),'100');
      await page.locator('#cropZoom').evaluate(el=>{el.value='200';el.dispatchEvent(new Event('input',{bubbles:true}));});
      const canvas=page.locator('#coverPreview'),box=await canvas.boundingBox();
      await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
      await page.mouse.move(box.x+box.width*.65,box.y+box.height*.65,{steps:4});await page.mouse.up();
      await page.locator('#coverSave').click();await page.waitForFunction(()=>!document.getElementById('coverDialog').open);
      const crop=JSON.parse(manualCrop.get(id));assert.equal(crop.zoom,2);assert.ok(crop.x>0&&crop.y>0);
      assert.ok(manualCovers.get(id)?.length>20);
      const expected='data:image/webp;base64,'+manualCovers.get(id).toString('base64');
      assert.equal(await card.locator('[data-cloud-thumb]').getAttribute('src'),expected);
      assert.equal(await page.locator('#viewerImage').getAttribute('src'),original);
      await page.locator('#closeViewer').click();await page.reload();
      await page.locator('#password').fill(password);await page.locator('#loginButton').click();
      await page.waitForFunction(({id,expected})=>document.querySelector('[data-view="'+id+'"] [data-cloud-thumb]')?.src===expected,{id,expected});
      await card.click();await page.locator('#viewerMenu summary').click();await page.locator('#viewerCover').click();
      await page.waitForFunction(()=>!document.getElementById('coverSave').disabled);
      assert.equal(await page.locator('#cropZoom').inputValue(),'200');
      assert.deepEqual(errors,[]);
    }finally{manualCovers.delete(id);manualCrop.delete(id);await context.close();}
  });
  await check('incremental-gallery-preserves-unmodified-cover-and-catalog',async()=>{
    const {context,page,errors}=await fixture(393,'cover-cache');
    const first=items[0].id,second=items[1].id;
    const card=id=>page.locator('#grid [data-view="'+id+'"]');
    const counts=()=>({
      catalog:requests.filter(r=>r.scenario==='cover-cache'&&r.path==='/api/images').length,
      cover:requests.filter(r=>r.scenario==='cover-cache'&&r.path==='/api/images/'+second+'/cover'&&r.method==='GET').length,
      media:requests.filter(r=>r.scenario==='cover-cache'&&r.path==='/api/images/'+second+'/file'&&r.method==='GET').length
    });
    try{
      await page.locator('[data-gallery-type="video"]').click();
      await card(second).locator('.video-cover').waitFor();
      await card(second).evaluate(el=>{window.__keptCard=el;window.__keptPoster=el.querySelector('.video-cover');});
      const baseline=counts();
      await card(first).click();
      await page.waitForFunction(()=>document.getElementById('viewerVideo').readyState>=2);
      await page.locator('#viewerMenu summary').click();
      await page.locator('#viewerCover').click();
      await page.locator('#coverDialog[open]').waitFor();
      await page.locator('#coverSeek').evaluate(input=>{input.value='600';input.dispatchEvent(new Event('input',{bubbles:true}));});
      await page.waitForFunction(()=>!document.getElementById('coverSave').disabled&&document.getElementById('viewerVideo').currentTime>1);
      await page.locator('#coverSave').click();
      await page.waitForFunction(()=>!document.getElementById('coverDialog').open);
      await page.locator('#closeViewer').click();
      await page.locator('#offlineSettings').click();
      await page.waitForFunction(()=>!document.getElementById('saveOfflineSettings').disabled);
      await page.locator('#prefParallel').evaluate(el=>{el.checked=!el.checked;});
      await page.locator('#saveOfflineSettings').click();
      await page.waitForFunction(()=>!document.getElementById('offlineSettingsDialog').open);
      await page.locator('#openSort').click();
      await page.locator('#sortOptions button').filter({hasText:'ชื่อ A → Z / ก → ฮ'}).click();
      await card(first).click();
      await page.locator('#viewerMenu summary').click();
      await page.locator('#viewerDelete').click();
      await page.locator('#actionSubmit').click();
      await card(first).waitFor({state:'detached'});
      assert.equal(await card(second).evaluate(el=>el===window.__keptCard&&el.querySelector('.video-cover')===window.__keptPoster),true);
      assert.deepEqual(counts(),baseline,'Unchanged clip must not re-fetch its poster/video or reload catalog');
      assert.equal(await page.locator('#count').innerText(),'74');
      assert.deepEqual(errors,[]);
    }finally{await context.close();deletedCacheFixtures.clear();}
  });
  await check('bulk-long-press-copy-move-delete-and-native-gallery-export',async()=>{
    const {context,page,errors}=await fixture(393,'bulk');
    const source=albumFixture.id,target=emptyAlbum.id,first=items[0].id,second=items[1].id,third=items[2].id;
    const card=id=>page.locator('#grid [data-view="'+id+'"]');
    const album=async id=>{await page.locator('#albumPicker summary').click();await page.locator('#albums [data-album="'+id+'"]').click();};
    const chooseTwo=async()=>{await page.locator('#selectMode').click();await card(first).click();await card(second).click();};
    const runBulk=async(action,destination,result='สำเร็จ 2 / 2')=>{
      await page.locator('#'+action).click();
      if(destination){
        await page.locator('#bulkAlbumChoice').click();
        await page.locator('#choiceOptions button').filter({hasText:emptyAlbum.name}).click();
      }
      await page.locator('#bulkStart').click();
      await page.waitForFunction(expected=>document.getElementById('bulkStatus').textContent.includes(expected),result);
      await page.locator('#bulkClose').click();
    };
    try{
      await album(source);
      await card(third).waitFor();
      await card(third).locator('[data-cloud-thumb][src]').waitFor({state:'attached'});
      await card(third).evaluate(el=>{window.__untouchedBulkCard=el;window.__untouchedBulkImg=el.querySelector('img');});
      await card(first).click({delay:650});
      await page.locator('#selectionBar').waitFor();
      assert.equal(await page.locator('#viewer').evaluate(el=>el.open),false,'Long press must not open media');
      assert.equal(await card(first).getAttribute('aria-pressed'),'true');
      await card(second).click();assert.match(await page.locator('#selectedCount').innerText(),/2/);
      await runBulk('bulkSave',false);
      const exported=await page.evaluate(()=>window.__nativeFixture.exports);
      assert.deepEqual(exported.map(x=>x.mime),['video/webm','image/png']);
      assert.ok(exported.every(x=>x.bytes===x.size&&x.bytes>12));
      assert.ok(await card(third).evaluate(el=>el===window.__untouchedBulkCard&&el.querySelector('img')===window.__untouchedBulkImg));
      await chooseTwo();await runBulk('bulkCopy',true);
      assert.deepEqual([...bulkMembership.get(source)].sort(),[first,second,third].sort());
      assert.deepEqual([...bulkMembership.get(target)].sort(),[first,second].sort());
      bulkFailRemove.add(second);
      await chooseTwo();await runBulk('bulkMove',true,'สำเร็จ 1 / 2');
      assert.deepEqual([...bulkMembership.get(source)].sort(),[second,third].sort(),'A failed source removal must keep the original membership');
      assert.ok(bulkMembership.get(target).has(second),'The destination must have the file before source removal');
      assert.equal(await card(second).getAttribute('aria-pressed'),'true','Keep failed files selected for retry');
      assert.match(await page.locator('#selectedCount').innerText(),/1/);
      await runBulk('bulkMove',true,'สำเร็จ 1 / 1');
      assert.deepEqual([...bulkMembership.get(source)],[third]);
      assert.ok(await card(third).evaluate(el=>el===window.__untouchedBulkCard&&el.querySelector('img')===window.__untouchedBulkImg));
      const calls=requests.filter(x=>x.scenario==='bulk'&&x.path.includes('/images/')&&['PUT','DELETE'].includes(x.method));
      for(const id of [first,second]){
        const remove=calls.findIndex(x=>x.method==='DELETE'&&x.path==='/api/albums/'+source+'/images/'+id);
        assert.ok(remove>0&&calls.slice(0,remove).some(x=>x.method==='PUT'&&x.path==='/api/albums/'+target+'/images/'+id));
      }
      await album(target);await card(second).waitFor();
      await chooseTwo();await runBulk('bulkDelete',false);
      assert.equal(bulkMembership.get(target).size,0);assert.equal(bulkDeleted.size,0,'Default album delete preserves originals');
      await album('');await card(first).waitFor();
      await chooseTwo();await page.locator('#bulkDelete').click();await page.locator('#bulkStart').click();await page.locator('#confirmAccept').click();
      await page.waitForFunction(()=>document.getElementById('bulkStatus').textContent.includes('สำเร็จ 2 / 2'));
      assert.deepEqual([...bulkDeleted].sort(),[first,second].sort());
      await page.locator('#bulkClose').click();
      assert.equal(await page.locator('#selectionBar').isVisible(),false);
      assert.deepEqual(errors,[]);
    }finally{await context.close();bulkDeleted.clear();bulkFailRemove.clear();bulkMembership.set(source,new Set([first,second,third]));bulkMembership.set(target,new Set());}
  });
  await check('video-cover-playback-and-fullscreen',async()=>{
    const {context,page,errors}=await fixture(393,'video');
    try{
      await page.locator('[data-gallery-type="video"]').click();
      assert.equal(await page.locator('#grid .photo.video').count(),1);
      assert.equal(await page.locator('.video-tile svg').count(),0);
      await page.locator('#grid .photo.video').click();
      await page.waitForFunction(()=>document.getElementById('viewerVideo').duration>0);
      await page.locator('#videoPlay').click();
      await page.waitForFunction(()=>!document.getElementById('viewerVideo').paused);
      await page.locator('.viewer-top .extra-dim-toggle').click();
      await page.locator('#extraDimDone').click();
      await page.locator('#videoFullscreen').click();
      await page.waitForFunction(()=>document.getElementById('viewer').classList.contains('media-fullscreen'));
      assert.equal(await page.locator('.viewer-top').isVisible(),false);
      assert.equal(await page.locator('.viewer-footer').isVisible(),false);
      assert.equal(await page.evaluate(()=>getComputedStyle(document.fullscreenElement||document.querySelector('#viewer'),'::after').backgroundColor),'rgba(0, 0, 0, 0.75)');
      await page.screenshot({path:join(artifacts,'fullscreen-video.png')});
      await page.waitForFunction(()=>document.getElementById('videoStage').classList.contains('controls-hidden'),null,{timeout:5000});
      await page.evaluate(()=>window.vaultExitMediaFullscreen());
      await page.waitForFunction(()=>!document.getElementById('viewer').classList.contains('media-fullscreen'));
      assert.equal(await page.locator('.viewer-top').isVisible(),true);
      await page.locator('#closeViewer').click();
      await page.waitForFunction(()=>!document.getElementById('viewerVideo').hasAttribute('src'));
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('saved-upload-selection-recovery-and-explicit-discard',async()=>{
    const {context,page,errors}=await fixture(360,'picker-recovery');
    try{
      await page.locator('#toggleUpload').click();
      await page.locator('#uploadRecovery').waitFor({state:'visible'});
      assert.match(await page.locator('#uploadRecoveryText').innerText(),/3 ไฟล์/);
      assert.equal(await page.locator('#uploadButton').isDisabled(),true,'references alone must not authorize upload');
      await page.locator('#cancelUpload').click();
      await page.locator('#toggleUpload').click();
      await page.locator('#uploadRecovery').waitFor({state:'visible'});
      await page.locator('#discardDraft').click();
      await page.locator('#confirmDialog[open]').waitFor();
      await page.locator('#confirmAccept').click();
      await page.locator('#uploadRecovery').waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>window.__nativeFixture.draftCalls.filter(op=>op==='discard').length),1);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('compact-upload-actual-transfer-progress-and-live-native-queue',async()=>{
    const {context,page,errors}=await fixture(360,'upload-progress');
    try{
      await page.locator('#toggleUpload').click();
      assert.equal(await page.locator('#uploadHelp').evaluate(el=>el.open),false);
      assert.equal(await page.locator('#uploadLimitHint').isVisible(),false);
      assert.equal(await page.locator('#backgroundHint').isVisible(),false);
      const buffer=Buffer.concat([png,Buffer.alloc(2*1024*1024)]);
      await page.locator('#files').setInputFiles({name:'live-upload.png',mimeType:'image/png',buffer});
      await page.locator('#uploadButton').click();
      await page.waitForFunction(()=>{const p=document.getElementById('uploadProgress');return p.value>0&&p.value<100&&!document.getElementById('uploadLive').classList.contains('hidden');});
      assert.match(await page.locator('#uploadPercent').innerText(),/^\d+%$/);
      assert.match(await page.locator('#uploadMetrics').innerText(),/MB/);
      await page.waitForFunction(()=>document.getElementById('uploadProgress').value===100);
      await page.waitForFunction(()=>!document.getElementById('uploadPanel').open);
      await page.evaluate(()=>{window.__nativeFixture.acceptUpload=true;});
      await page.locator('#toggleUpload').click();
      await page.locator('#files').setInputFiles({name:'live-native.png',mimeType:'image/png',buffer:png});
      await page.locator('#backgroundUpload').click();
      await page.waitForFunction(()=>document.getElementById('uploadQueueDialog').open&&document.querySelector('.queue-percent')?.textContent==='20%');
      await page.evaluate(()=>{window.__nativeFixture.uploadJobs[0].percent=68;window.__nativeFixture.uploadJobs[0].speed=125;window.__queueRow=document.querySelector('.queue-card');});
      await page.waitForFunction(()=>document.querySelector('.queue-percent')?.textContent==='68%');
      assert.equal(await page.locator('.queue-card').evaluate(el=>el===window.__queueRow),true);
      assert.match(await page.locator('.queue-state').innerText(),/125 KB\/s/);
      assert.equal(await page.locator('.queue-card progress').evaluate(el=>el.value),68);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('app-owned-queue-pause-resume-confirm-remove',async()=>{
    const {context,page,errors}=await fixture();
    try{
      await page.locator('#toggleUpload').click();
      await page.locator('#uploadQueue').click();
      await page.locator('#queueRows button').filter({hasText:'พัก'}).click();
      await page.locator('#queueRows button').filter({hasText:'ทำต่อ'}).click();
      await page.locator('#queueRows button').filter({hasText:'ลบจากคิว'}).click();
      await page.locator('#confirmDialog[open]').waitFor();
      await page.locator('#confirmDialog [data-close="confirmDialog"]').click();
      await page.waitForFunction(()=>!document.getElementById('confirmDialog').open);
      await page.locator('#queueRows button').filter({hasText:'ลบจากคิว'}).click();
      await page.locator('#confirmAccept').click();
      await page.waitForFunction(()=>document.getElementById('queueRows').textContent.includes('ไม่มีงานอัปโหลด'));
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('manual-offline-direct-and-remaining-catalog',async()=>{
    const {context,page,errors}=await fixture();
    try{
      await page.locator('#grid .photo').first().click();
      await page.locator('#saveLocal').click();
      await page.waitForFunction(()=>window.__nativeFixture.started===1);
      await page.waitForFunction(()=>document.getElementById('offlineManualStatus').textContent.includes('ส่งเข้า Android'));
      assert.equal(await page.locator('#actionDialog').evaluate(el=>el.open),false);
      await page.locator('#syncLocal').click();
      await page.waitForFunction(()=>document.getElementById('offlineManualStatus').textContent.includes('74 ไฟล์ รอคิวถัดไป'));
      assert.equal(await page.evaluate(async()=> (await window.VaultOffline.nativeJobs()).length),75);
      assert.equal(await page.evaluate(()=>window.__nativeFixture.started),1);
      await page.evaluate(()=>window.__nativeFixture.running=false);
      await page.waitForFunction(()=>window.__nativeFixture.started===2,null,{timeout:15000});
      assert.equal(await page.evaluate(()=>window.__nativeFixture.jobs.length),75);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('manual-offline-insufficient-space',async()=>{
    const {context,page,errors}=await fixture();
    try{
      await page.evaluate(async()=>{const offline=window.VaultOffline;const usage=offline.usage;offline.usage=async()=>{const u=await usage();return {...u,availableBytes:0};};});
      await page.locator('#syncLocal').click();
      await page.waitForFunction(()=>document.getElementById('offlineManualStatus').textContent.includes('พื้นที่ไม่พอ 75 ไฟล์'));
      assert.equal(await page.evaluate(()=>window.__nativeFixture.started),0);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('offline-storage-no-artificial-quota',async()=>{
    const {context,page,errors}=await fixture();
    try{
      const result=await page.evaluate(async item=>{
        const offline=window.VaultOffline;
        // Seed legacy accounting, not huge test files: exercise real encrypted
        // writes beyond the former thresholds and migration of old preferences.
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('vault-encrypted-v1',4);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
        await new Promise((resolve,reject)=>{const tx=db.transaction('config','readwrite'),c=tx.objectStore('config');c.put(11_000_000_000,'bytes');c.put(130*1024*1024,'coverBytes');const req=c.get('settings');req.onsuccess=()=>c.put({...req.result,limit:1_000_000_000},'settings');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();
        const settings=await offline.settings(),data=await (await fetch('/api/images/'+item.id+'/file')).blob();
        await offline.save(item,data);
        const other={...item,id:'00000000-0000-4000-8000-999999999999'};
        await offline.appendPartial(other,0,'"test"',data);await offline.finishPartial(other);
        const cover=await offline.saveCover(item,'test','data:image/png;base64,AA==');
        const read=await offline.blob(other.id,item.mime),usage=await offline.usage();
        return {legacyLimit:Object.hasOwn(settings,'limit'),bytes:usage.bytes,coverBytes:usage.coverBytes,partialBytes:usage.partialBytes,cover,readSize:read.size,expected:data.size};
      },items[0]);
      assert.equal(result.legacyLimit,false);assert.ok(result.bytes>11_000_000_000);assert.ok(result.coverBytes>130*1024*1024);assert.equal(result.partialBytes,0);assert.equal(result.cover,true);assert.equal(result.readSize,result.expected);
      await page.locator('#offlineSettings').click();await page.waitForFunction(()=>!document.getElementById('saveOfflineSettings').disabled);
      await page.waitForFunction(()=>document.getElementById('localUsage').textContent!=='—'&&document.getElementById('coverUsage').textContent!=='');
      assert.equal(await page.locator('#prefLimit').count(),0);assert.ok(!(await page.locator('#localUsage').innerText()).includes(' / '));assert.ok(!(await page.locator('#coverUsage').innerText()).includes('128 MiB'));assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('full-offline-check-only',async()=>{
    const {context,page,errors}=await fixture();
    try{
      const item=items[0];await page.evaluate(async item=>{const response=await fetch('/api/images/'+item.id+'/file');await window.VaultOffline.save(item,await response.blob());},item);
      await page.locator('#offlineSettings').click();await page.waitForFunction(()=>!document.getElementById('saveOfflineSettings').disabled);
      await page.locator('#showOfflineFiles').click();
      await page.waitForFunction(()=>document.querySelector('.offline-badge[data-ready=true]'));
      assert.equal(await page.locator('.offline-badge:visible').count(),1);assert.equal(await page.locator('.offline-badge:visible').innerText(),'✓');assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  for(const mode of ['uploadButton','backgroundUpload'])await check('restore-existing-offline-'+mode,async()=>{
    const {context,page,errors}=await fixture();
    try{
      const item=items[0];const start=requests.length;
      await page.locator('#toggleUpload').click();
      await page.locator('#files').setInputFiles({name:item.name,mimeType:item.mime,buffer:png});
      await page.locator('#'+mode).click();
      await page.waitForFunction(id=>document.querySelector('[data-view="'+id+'"] [data-offline-status]')?.dataset.ready==='true',item.id);
      const saved=await page.evaluate(async id=>({rows:await window.VaultOffline.list(),bytes:Array.from(new Uint8Array(await (await window.VaultOffline.blob(id,'image/png')).arrayBuffer())),calls:window.__nativeFixture.uploadCalls}),item.id);
      assert.equal(saved.rows.length,1);assert.equal(saved.rows[0].id,item.id);assert.equal(saved.rows[0].pendingUpload,false);assert.deepEqual(saved.bytes,Array.from(png));assert.equal(saved.calls,0);
      assert.ok(requests.slice(start).some(r=>r.path.endsWith('/offline-proof')));
      assert.ok(!requests.slice(start).some(r=>r.path==='/api/images'&&r.method==='POST'));
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('same-name-different-bytes-not-offline',async()=>{
    const {context,page,errors}=await fixture();
    try{
      const item=items[0],different=Buffer.from(png);different[different.length-1]^=1;
      await page.locator('#toggleUpload').click();
      await page.locator('#files').setInputFiles({name:item.name,mimeType:item.mime,buffer:different});
      await page.locator('#uploadButton').click();
      await page.waitForFunction(()=>document.getElementById('uploadStatus').textContent.includes('เนื้อหาไม่ตรง'));
      assert.equal(await page.evaluate(async()=> (await window.VaultOffline.list()).length),0);
      assert.equal(await page.locator('.offline-badge:visible').count(),0);assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('mixed-native-selection-retains-picker-order-and-real-id',async()=>{
    const {context,page,errors}=await fixture();
    try{
      const item=items[0];
      await page.locator('#toggleUpload').click();
      await page.locator('#files').setInputFiles([{name:item.name,mimeType:item.mime,buffer:png},{name:'fixture-upload.png',mimeType:'image/png',buffer:png}]);
      await page.locator('#backgroundUpload').click();
      await page.waitForFunction(()=>document.getElementById('uploadStatus').textContent.includes('จำลองคิว Android ไม่พร้อม'));
      const saved=await page.evaluate(async()=>({rows:await window.VaultOffline.list(),tickets:window.__nativeFixture.lastUpload}));
      assert.equal(saved.tickets.length,2);assert.equal(saved.tickets[0].skipExistingId,item.id);assert.equal(saved.tickets[1].skipExistingId,undefined);
      assert.equal(saved.rows.length,2);assert.equal(saved.rows.find(x=>x.id===item.id).pendingUpload,false);assert.equal(saved.rows.find(x=>x.id===saved.tickets[1].id).pendingUpload,true);assert.ok(!saved.rows.some(x=>x.id===saved.tickets[0].id));assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  for(const code of [16,17,18,19])await check('automatic-ui-update-and-active-version-'+code,async()=>{
    const {context,page,errors}=await fixture(393,'ui-update-'+code);
    try{
      await page.waitForFunction(code=>window.__nativeFixture.uiCalls.includes(code===16?'check':'auto'),code);
      await page.locator('#offlineSettings').click();await page.waitForFunction(()=>!document.getElementById('saveOfflineSettings').disabled);
      assert.ok((await page.locator('#appVersionStatus').innerText()).includes('เวอร์ชัน '+(code===19?'1.0.2':code===18?'1.0.1':'1.0.0-alpha.'+code)));
      assert.ok((await page.locator('#appVersionStatus').innerText()).includes('ImageVaultUI '+activeUiVersion));
      await page.waitForFunction(()=>document.getElementById('uiUpdateStatus').textContent.includes('ดาวน์โหลด UI ใหม่แล้ว'));
      assert.ok((await page.locator('#uiUpdateGroup').innerText()).includes('เน็ตมือถือ'));
      assert.equal(await page.evaluate(()=>window.__nativeFixture.uiCalls.filter(op=>op==='auto'||op==='check').length),1,'automatic check must not duplicate at launch');
      if(code>=17){assert.ok((await page.locator('#uiUpdatePending').innerText()).includes('ImageVaultUI '+nextUiVersion));assert.ok(!(await page.locator('#appVersionStatus').innerText()).includes('ImageVaultUI '+nextUiVersion));}
      if(code===18)assert.equal(await page.locator('#appVersionStatus').innerText(),'เวอร์ชัน 1.0.1 · ImageVaultUI '+activeUiVersion);
      if(code===19)assert.equal(await page.locator('#appVersionStatus').innerText(),'เวอร์ชัน 1.0.2 · ImageVaultUI '+activeUiVersion);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('mpeg-ts-rejected-before-upload-and-mislabeled-mp4-normalized',async()=>{
    const {context,page,errors}=await fixture();
    try{
      await page.locator('#toggleUpload').click();
      const ts=Buffer.alloc(188*5);for(let i=0;i<5;i++)ts[i*188]=0x47;
      await page.locator('#files').setInputFiles({name:'renamed.mp4',mimeType:'video/mp4',buffer:ts});
      const start=requests.length;
      await page.locator('#backgroundUpload').click();
      await page.waitForFunction(()=>document.getElementById('uploadStatus').textContent.includes('MPEG-TS'));
      assert.ok(!requests.slice(start).some(r=>r.path==='/api/upload-tickets'));
      await page.locator('#uploadButton').click();
      await page.waitForFunction(()=>document.getElementById('uploadStatus').textContent.includes('MPEG-TS'));
      assert.ok(!requests.slice(start).some(r=>r.path==='/api/upload-check'||r.path==='/api/upload-tickets'));
      const mp4=Buffer.from([0,0,0,16,102,116,121,112,105,115,111,109,0,0,0,0]);
      await page.locator('#files').setInputFiles({name:'recording.mp4.ts',mimeType:'video/mp2t',buffer:mp4});
      await page.locator('#backgroundUpload').click();
      await page.waitForFunction(()=>window.__nativeFixture.lastUpload?.[0]?.name==='recording.mp4');
      const tickets=await page.evaluate(()=>window.__nativeFixture.lastUpload);
      assert.equal(tickets[0].mime,'video/mp4');assert.equal(tickets[0].size,mp4.length);assert.deepEqual(errors,[]);
    }finally{await context.close();}
  });
  await check('native-upload-error-is-shown', async () => {
    const { context, page, errors } = await fixture();
    try {
      await page.locator('#toggleUpload').click();
      await page.locator('#files').setInputFiles({ name: 'fixture-upload.png', mimeType: 'image/png', buffer: png });
      assert.equal(await page.locator('#backgroundUpload').isVisible(), true);
      assert.equal(await page.locator('#backgroundUpload').isEnabled(), true);
      await page.locator('#backgroundUpload').click();
      await page.waitForFunction(() => document.getElementById('uploadStatus').textContent.includes('จำลองคิว Android ไม่พร้อม'));
      assert.equal(await page.locator('#uploadPanel').evaluate(element => element.open), true);
      assert.equal(await page.locator('#backgroundUpload').isEnabled(), true);
      assert.equal(await page.evaluate(() => window.__nativeFixture.uploadCalls), 1);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });

  for (const scenario of ['current', 'legacy', 'unsupported']) await check(`backend-capability-${scenario}`, async () => {
    const { context, page, errors } = await fixture(393, scenario);
    try {
      await page.locator('#offlineSettings').click();
      await page.waitForFunction(() => !document.getElementById('saveOfflineSettings').disabled && document.getElementById('serverCompatibilityStatus').textContent.length > 0, null, { timeout: 5000 });
      const status = page.locator('#serverCompatibilityStatus');
      const ready = await status.getAttribute('data-state');
      assert.equal(ready, scenario === 'unsupported' ? 'warning' : 'ready', `Capability status text: ${await status.innerText()}`);
      assert.equal(await status.isVisible(), true, 'Server capability status must be visible in settings');
      await page.locator('#prefAuto').check();
      await page.locator('#saveOfflineSettings').click();
      await page.waitForFunction(() => !document.getElementById('offlineSettingsDialog').open);
      if (scenario === 'unsupported') {
        await page.waitForFunction(async () => (await window.VaultOffline.list()).length > 0, null, { timeout: 15000 });
        assert.equal(await page.evaluate(() => window.__nativeFixture.started), 0, 'An unsupported backend must not start Android downloads');
      } else {
        await page.waitForFunction(() => window.__nativeFixture.started === 1, null, { timeout: 10000 });
        assert.equal(await page.evaluate(() => window.__nativeFixture.jobs.length), 75, 'All eligible files should be handed to Android from the complete catalog');
        assert.equal(await page.evaluate(() => window.__nativeFixture.jobs.every(job => job.ticket && job.secret && job.jobId && job.total > 0)), true);
      }
      assert.deepEqual(errors, []);
      return { status: await status.innerText() };
    } finally { await context.close(); }
  });
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
const report = { results, passed: results.filter(result => result.ok).length, total: results.length, artifacts };
await writeFile(join(artifacts, 'results.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
if (results.some(result => !result.ok)) process.exitCode = 1;
