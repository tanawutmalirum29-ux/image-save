import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,mkdirSync,cpSync,rmSync,writeFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {ASSETS,packAndroidWeb} from '../scripts/pack-android-web.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const sandbox=t=>{const dir=mkdtempSync(join(tmpdir(),'vault-apk-shell-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
function fixture(dir){
    mkdirSync(join(dir,'public'),{recursive:true});mkdirSync(join(dir,'android'),{recursive:true});
    for(const name of ASSETS)cpSync(join(root,'public',name),join(dir,'public',name));
    cpSync(join(root,'android/version.properties'),join(dir,'android/version.properties'));
}

test('APK ships all UI dependencies under its versioned same-origin namespace',t=>{
    const output=sandbox(t),result=packAndroidWeb({root,output});
    assert.match(result.prefix,/^\/__vault_app__\/\d+\/$/);
    const html=readFileSync(join(result.directory,'index.html'),'utf8');
    assert.match(result.versionName,/^\d+\.\d+\.\d+$/);assert.match(result.uiVersion,/^[1-9]\d*$/);
    assert.ok(html.includes('name="vault-apk-version" content="'+result.versionName+'"'));
    for(const match of html.matchAll(/\b(?:src|href)=["'](\/[^"']*)["']/g))assert.ok(match[1].startsWith(result.prefix),match[1]);
    for(const name of ['app.js','gallery-cache.js','transfer.js','offline.js','style.css']){
        assert.ok(html.includes(result.prefix+name),name);
        assert.deepEqual(readFileSync(join(result.directory,name)),readFileSync(join(root,'public',name)),name+' unchanged bytes');
    }
    const manifest=JSON.parse(readFileSync(join(result.directory,'manifest.webmanifest'),'utf8'));
    assert.equal(manifest.start_url,result.prefix+'index.html');assert.equal(manifest.scope,result.prefix);
    for(const icon of manifest.icons)assert.ok(icon.src.startsWith(result.prefix));
    assert.deepEqual(readdirSync(result.directory).sort(),[...ASSETS,'bundle.json'].sort());
    assert.ok(!ASSETS.includes('sw.js'));assert.ok(!ASSETS.some(name=>name.startsWith('api/')));
});

test('APK packaging rejects missing web dependencies before replacing a valid bundle',t=>{
    const dir=sandbox(t);fixture(dir);const output=join(dir,'out');
    const result=packAndroidWeb({root:dir,output}),before=readFileSync(join(result.directory,'bundle.json'));
    rmSync(join(dir,'public/transfer.js'));
    assert.throws(()=>packAndroidWeb({root:dir,output}),/transfer\.js/);
    assert.deepEqual(readFileSync(join(result.directory,'bundle.json')),before);
});

test('APK packaging fails when the UI refers to an asset outside its allowlist',t=>{
    const dir=sandbox(t);fixture(dir);
    const file=join(dir,'public/index.html');writeFileSync(file,readFileSync(file,'utf8')+'\n<script src="/old-ui.js"></script>');
    assert.throws(()=>packAndroidWeb({root:dir,output:join(dir,'out')}),/Unbundled static dependency: \/old-ui\.js/);
});

test('root service worker leaves the versioned APK shell to native interception',()=>{
    const listeners={};
    const context={self:{location:{origin:'https://vault.example.com'},addEventListener:(event,fn)=>listeners[event]=fn},URL};
    vm.runInNewContext(readFileSync(join(root,'public/sw.js'),'utf8'),context);
    for(const name of ASSETS){
        let handled=false;
        listeners.fetch({request:{method:'GET',url:'https://vault.example.com/__vault_app__/14/'+name,mode:name==='index.html'?'navigate':'cors'},respondWith:()=>{handled=true;}});
        assert.equal(handled,false,name+' must not use the root web cache');
    }
});


test('public Android update bundle uses exact APK assets and content-addressed files',async t=>{
    const {publishAndroidWeb}=await import('../scripts/publish-android-web.mjs');
    const {createHash}=await import('node:crypto');
    const dir=sandbox(t);fixture(dir);const output=join(dir,'updates');
    const one=publishAndroidWeb({root:dir,output});
    for(const [name,asset] of Object.entries(one.assets)){
        const bytes=readFileSync(join(output,String(one.versionCode),asset.sha256,name));
        assert.equal(bytes.length,asset.bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),asset.sha256);
    }
    assert.deepEqual(JSON.parse(readFileSync(join(output,String(one.versionCode),'manifest.json'),'utf8')),one);
    const file=join(dir,'public/style.css');writeFileSync(file,readFileSync(file,'utf8')+'\n/* changed */');
    const two=publishAndroidWeb({root:dir,output});
    assert.notEqual(two.assets['style.css'].sha256,one.assets['style.css'].sha256);
    assert.notEqual(two.uiRevision,one.uiRevision);
    assert.notEqual(two.assets['index.html'].sha256,one.assets['index.html'].sha256,'HTML must identify the changed UI');
    for(const name of ASSETS.filter(n=>!['style.css','index.html'].includes(n)))assert.equal(two.assets[name].sha256,one.assets[name].sha256);
    const html=readFileSync(join(output,String(two.versionCode),two.assets['index.html'].sha256,'index.html'),'utf8');
    assert.ok(html.includes('name="vault-ui-revision" content="'+two.uiRevision+'"'));
    for(const code of [16,17,18,19].filter(v=>v<two.versionCode)){const legacy=JSON.parse(readFileSync(join(output,String(code),'manifest.json'),'utf8'));assert.equal(legacy.versionCode,code);assert.equal(legacy.prefix,'/__vault_app__/'+code+'/');assert.equal(legacy.uiVersion,two.uiVersion);assert.equal(legacy.uiRevision,two.uiRevision);const oldHtml=readFileSync(join(output,String(code),legacy.assets['index.html'].sha256,'index.html'),'utf8');assert.ok(oldHtml.includes('/__vault_app__/'+code+'/app.js'));assert.ok(!oldHtml.includes('/__vault_app__/'+two.versionCode+'/app.js'));}
});


test('Cloudflare routes native update requests through the worker before HTML canonicalization',()=>{
    const config=readFileSync(join(root,'wrangler.toml'),'utf8');
    assert.match(config,/run_worker_first\s*=\s*\[[^\]]*"\/__vault_update__\/\*"[^\]]*\]/);
});
