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
test('web uses server quota and preserves legacy offline safety',()=>{
  const app=read('app.js'),html=read('index.html');
  assert.match(app,/storageProgress'\)\.max=q\.limitBytes/);
  assert.match(app,/q\.maxUploadBytes/);
  assert.match(app,/ImageVaultAndroid\/3/);
  assert.doesNotMatch(app,/file\.size>MAX_UPLOAD|ไฟล์เกิน 9\.989 GB/);
  assert.match(app,/file\.size>LEGACY_MAX\?await uploadLargeWeb/);
  assert.match(app,/item\.sizeBytes>LEGACY_MAX/);
  assert.match(html,/id="uploadLimitHint"/);
});
