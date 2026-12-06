import {createHash} from 'node:crypto';
import {publishAndroidWeb} from './publish-android-web.mjs';
import {ASSETS,uiIdentity,stampUiHtml} from './pack-android-web.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../public/'+p,import.meta.url));
const identity=uiIdentity(new Map(ASSETS.map(name=>[name,read(name)])));
writeFileSync(new URL('../public/index.html',import.meta.url),stampUiHtml(read('index.html').toString('utf8'),identity.uiRevision));
const sw=read('sw.js').toString('utf8');
const pattern=/const CACHE='vault-shell-[^']+';/;
if(!pattern.test(sw))throw Error('Service worker cache marker missing');
const hash=createHash('sha256');
for(const p of ['index.html','app.js','gallery-cache.js','transfer.js','offline.js','style.css','manifest.webmanifest','icon-192.png','icon-512.png'])hash.update(p).update(read(p));
hash.update(sw.replace(pattern,"const CACHE='vault-shell-build';"));
const version=hash.digest('hex').slice(0,20);
writeFileSync(new URL('../public/sw.js',import.meta.url),sw.replace(pattern,"const CACHE='vault-shell-"+version+"';"));
console.log('Web shell '+version);

publishAndroidWeb();
