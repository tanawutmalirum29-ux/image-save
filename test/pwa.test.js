import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=p=>readFileSync(new URL('../public/'+p,import.meta.url),'utf8');
test('PWA manifest and offline shell include install assets',()=>{
  const manifest=JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.scope,'/');
  for(const n of [192,512]){
    const icon=manifest.icons.find(x=>x.sizes===n+'x'+n);
    assert.ok(icon);
    const bytes=readFileSync(new URL('../public'+icon.src,import.meta.url));
    assert.equal(bytes.readUInt32BE(16),n);assert.equal(bytes.readUInt32BE(20),n);
  }
});
test('service worker never handles private API or non-GET requests',()=>{
  const listeners={};const context={self:{location:{origin:'https://vault.test'},addEventListener:(n,f)=>listeners[n]=f},URL,caches:{open:async()=>({match:async()=>null})},fetch:async()=>({ok:true})};
  vm.runInNewContext(read('sw.js'),context);
  const check=(url,method='GET',mode='cors')=>{let intercepted=false;listeners.fetch({request:{url,method,mode},respondWith:p=>{intercepted=true;void p;}});return intercepted;};
  assert.equal(check('https://vault.test/api/images/id/file'),false);
  assert.equal(check('https://vault.test/internal/v1/storage'),false);
  assert.equal(check('https://vault.test/app.js','POST'),false);
  assert.equal(check('https://other.test/app.js'),false);
  assert.equal(check('https://vault.test/app.js'),true);
  assert.equal(check('https://vault.test/','GET','navigate'),true);
});
test('offline crypto and UI require explicit unlock',()=>{
  const offline=read('offline.js'),app=read('app.js');
  assert.match(offline,/AES-GCM/);assert.match(offline,/iterations:600000/);
  assert.match(offline,/if\(!online\)throw Error/);
  assert.match(app,/await local\.unlock\(password,false\)/);
  assert.doesNotMatch(app,/api\('\/api\/session'\)\.then\(enter\)/);
  assert.match(app,/local\.lock\(\);revokeThumbs\(\);revokeView\(\)/);
});
test('service worker selects its own versioned shell cache',async()=>{
  const listeners={},opened=[],matched=[];
  const ctx={self:{location:{origin:'https://vault.test'},addEventListener:(n,f)=>listeners[n]=f},URL,caches:{open:async name=>{opened.push(name);return {match:async path=>{matched.push(path);return 'shell-response';}};}},fetch:async()=>{throw Error('unexpected network');}};
  vm.runInNewContext(read('sw.js'),ctx);
  let promise;listeners.fetch({request:{url:'https://vault.test/app.js',method:'GET',mode:'cors'},respondWith:p=>{promise=p;}});
  assert.equal(await promise,'shell-response');assert.deepEqual(matched,['/app.js']);assert.equal(opened.length,1);assert.match(opened[0],/^vault-shell-/);
  let handled=false;listeners.fetch({request:{url:'https://vault.test/unknown',method:'GET',mode:'navigate'},respondWith:()=>{handled=true;}});assert.equal(handled,false);
});
test('web preserves server quota but removes artificial local limits',()=>{
  const app=read('app.js'),html=read('index.html');
  assert.match(app,/storageProgress'\)\.max=q\.limitBytes/);
  assert.match(app,/q\.maxUploadBytes/);
  assert.match(app,/ImageVaultAndroid\/3/);
  assert.doesNotMatch(app,/file\.size>MAX_UPLOAD|ไฟล์เกิน 9\.989 GB/);
  assert.match(app,/file\.size>LEGACY_MAX\?await uploadLargeWeb/);
  assert.doesNotMatch(app,/local\.MAX_FILE|prefs\.limit|usage\.limit/);
  assert.doesNotMatch(read('offline.js'),/MAX_FILE|COVER_LIMIT|normalizeSettings\(pref\.result\)\.limit/);
  assert.doesNotMatch(html,/id="prefLimit"|ไฟล์ละไม่เกิน 1 GiB/);
  assert.match(html,/id="uploadLimitHint"/);
});

test('gallery shared cover cache is bounded, LRU and clears private data',()=>{
  const ctx={window:{},Intl};vm.runInNewContext(read('gallery-cache.js'),ctx);
  const {createCache,key}=ctx.window.VaultGalleryCache,c=createCache(2,10);
  c.put('a','1234');c.put('b','5678');assert.equal(c.get('a'),'1234');
  c.put('c','xy');assert.equal(c.get('b'),undefined);assert.equal(c.get('a'),'1234');
  c.put('d','12345678901');assert.equal(c.get('d'),undefined);
  assert.equal(key({id:'i',mime:'image/png',sizeBytes:1,archivedAt:2,name:'old'}),key({id:'i',mime:'image/png',sizeBytes:1,archivedAt:2,name:'new'}));
  c.clear();assert.equal(c.size,0);
});
test('gallery sorts and filters the entire collection before slicing visible cards',()=>{
  const ctx={window:{},Intl};vm.runInNewContext(read('gallery-cache.js'),ctx);
  const {select}=ctx.window.VaultGalleryCache;
  const items=Array.from({length:125},(_,i)=>({id:String(i),name:'file'+i,mime:i%2?'video/mp4':'image/png',sizeBytes:i,createdAt:125-i,archivedAt:i}));
  assert.equal(select(items,{sort:'size-desc'})[0].id,'124');
  assert.equal(select(items,{sort:'oldest'})[0].id,'124');
  assert.equal(select(items,{sort:'newest'})[0].id,'0');
  assert.equal(select(items,{sort:'archived'})[0].id,'124');
  assert.equal(select(items,{sort:'name-asc'})[2].id,'2');
  assert.equal(select(items,{type:'video'}).length,62);
  assert.equal(select(items,{query:'file124'})[0].id,'124');
  assert.match(read('app.js'),/gallery\.select\(collection/);
  assert.match(read('app.js'),/clearGallery\(\)/);
  assert.match(read('sw.js'),/gallery-cache\.js/);
});

test('offline preferences, encrypted covers and full-file status are wired to the UI',()=>{
  const app=read('app.js'),html=read('index.html'),offline=read('offline.js');
  for(const id of ['prefCover','prefAuto','prefBackground','prefKeepUpload','localFree','offlineSettingsDialog','openSort','sortOptions','onlyReady','uploadQueueMenu'])assert.ok(html.includes('id="'+id+'"'),id);
  assert.match(app,/local\.saveCover\(item,key,data\)/);
  assert.match(app,/local\.cover\(id,key\)/);
  assert.match(app,/localIds\.has\(id\)/);
  assert.match(app,/navigator\.connection\?\.type==='wifi'/);
  assert.match(app,/local\.save\(\{id:t\.id/);
  assert.match(app,/local\.save\(\{id:result\.id/);
  assert.match(app,/pendingUpload:true/);
  assert.match(app,/autoController\?\.abort\(\)/);
  assert.match(app,/applySort\(option\.value\)/);
  assert.match(offline,/indexedDB\.open\('vault-encrypted-v1',4\)/);
  assert.match(offline,/b\.slice\(offset,offset\+BLOCK\)/);
  assert.match(offline,/id\+':media:'\+offset/);
  assert.match(offline,/b\.format!==2/);
  assert.match(offline,/coverMeta/);
});

test('transfer profiles and bounded offline ranges are wired',()=>{
  const app=read('app.js'),html=read('index.html'),offline=read('offline.js');
  for(const id of ['mobileDown','mobileUp','wifiDown','wifiUp','prefParallel','clearPartials','pauseOfflineAction'])assert.ok(html.includes('id="'+id+'"'),id);
  assert.match(read('sw.js'),/transfer\.js/);
  assert.match(app,/transfer\.download\(/);
  assert.match(app,/range:'bytes='\+start\+'-'\+end/);
  assert.match(app,/syncNativePolicy\(/);
  assert.match(offline,/format:3/);
  assert.match(offline,/partialBytes/);
  assert.match(offline,/seal\(k,await b\.arrayBuffer\(\),item\.id\+':media:'\+offset\)/);
});
test('range pacing obeys low cap and keeps committed checkpoint after interruption',async()=>{
  const ctx={window:{},Blob};vm.runInNewContext(read('transfer.js'),ctx);
  const {download,rangeLength}=ctx.window.VaultTransfer;
  assert.equal(rangeLength(90000,30),30000);assert.equal(rangeLength(90000,0),90000);
  const item={id:'test',sizeBytes:50000},part=20000;let saved=null,clock=0,stop=false,first=[];
  const opts={item,part,checkpoint:async()=>saved,load:async(start,end)=>{first.push(start);return {status:206,headers:{get:n=>n==='etag'?'"v1"':'bytes '+start+'-'+end+'/'+item.sizeBytes},arrayBuffer:async()=>new ArrayBuffer(end-start+1)};},append:async(i,offset,etag,blob)=>{saved={offset:offset+blob.size,etag,total:i.sizeBytes};if(saved.offset===20000)stop=true;return saved;},finish:async()=>saved.offset,discard:async()=>{saved=null;},rate:async()=>10,guard:async()=>!stop,now:()=>clock,sleep:async ms=>{clock+=ms;}};
  await assert.rejects(download(opts),/พักดาวน์โหลด/);
  assert.equal(saved.offset,20000);assert.equal(clock,2000);
  stop=false;first=[];opts.append=async(i,offset,etag,blob)=>saved={offset:offset+blob.size,etag,total:i.sizeBytes};
  assert.equal(await download(opts),50000);assert.equal(first[0],20000);assert.equal(clock,5000);
});
test('range validator refuses a changed object or a full response',()=>{
  const ctx={window:{}};vm.runInNewContext(read('transfer.js'),ctx);
  const {checkRange}=ctx.window.VaultTransfer;
  const res={status:206,headers:{get:n=>n==='etag'?'"new"':'bytes 0-9/20'}};
  assert.throws(()=>checkRange(res,0,9,20,'"old"'),/เปลี่ยนแล้ว/);
  assert.throws(()=>checkRange({...res,status:200},0,9,20,''),/ดาวน์โหลดต่อ/);
});

test('native download queue survives UI lock without exposing the vault key',()=>{
  const app=read('app.js'),offline=read('offline.js'),html=read('index.html');
  assert.match(app,/window\.VaultDownload&&prefs\.nativeBackground/);
  assert.match(app,/downloadNativeCall\(\{op:'start',jobs:payload\}\)/);
  assert.match(app,/\$\('logout'\)\.onclick=lockApp/);
  assert.match(app,/await local\.importNativePiece\(job,offset,r\.data\)/);
  assert.match(offline,/item\.id\+':native-job'/);
  assert.match(offline,/vault-native-v1:/);
  assert.match(offline,/nativeBackground:true/);
  assert.match(html,/id="nativeDownloadPause"/);
});
