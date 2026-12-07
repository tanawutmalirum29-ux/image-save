// Exercise the actual Workers asset router, not only the filesystem or mocked fetch.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {ASSETS} from './pack-android-web.mjs';
const origin=process.argv[2];
if(!origin)throw Error('Usage: node scripts/verify-ui-http.mjs <origin>');
const current=Number(readFileSync(new URL('../android/version.properties',import.meta.url),'utf8').match(/^VERSION_CODE=(\d+)$/m)?.[1]);
const versions=[...new Set([16,17,current].filter(v=>v<=current))];
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
async function get(path){
  const response=await fetch(new URL(path,origin),{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000)});
  assert.equal(response.status,200,path+' must return HTTP 200 without following redirects');
  assert.equal(response.headers.get('location'),null,path+' must not redirect');
  return response;
}
for(const version of versions){
  const prefix='/__vault_update__/'+version+'/';
  const response=await get(prefix+'manifest.json');
  const manifest=await response.json();
  assert.equal(manifest.versionCode,version);
  assert.equal(manifest.prefix,'/__vault_app__/'+version+'/');
  assert.match(manifest.uiVersion,/^1\.0\.0-ui\.\d+$/);
  assert.deepEqual(Object.keys(manifest.assets).sort(),[...ASSETS].sort());
  for(const name of ASSETS){
    const asset=manifest.assets[name],path=prefix+asset.sha256+'/'+name;
    const bytes=Buffer.from(await (await get(path)).arrayBuffer());
    assert.equal(bytes.length,asset.bytes,path+' length mismatch');
    assert.equal(sha256(bytes),asset.sha256,path+' SHA-256 mismatch');
    if(name==='index.html')assert.ok(bytes.toString('utf8').includes('name="vault-ui-version" content="'+manifest.uiVersion+'"'));
  }
  console.log('PASS HTTP Android '+version+' '+manifest.uiVersion+' '+ASSETS.length+' exact assets');
}
assert.equal((await get('/')).headers.get('location'),null);
