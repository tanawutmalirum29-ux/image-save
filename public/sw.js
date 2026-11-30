const CACHE='vault-shell-v2-native';
const SHELL=['/','/app.js','/offline.js','/style.css','/manifest.webmanifest','/icon-192.png','/icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL))));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k.startsWith('vault-shell-')&&k!==CACHE)await caches.delete(k);await self.clients.claim();})()));
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||u.origin!==self.location.origin||u.pathname.startsWith('/api/')||u.pathname.startsWith('/internal/'))return;if(r.mode==='navigate'){e.respondWith(caches.match('/').then(x=>x||fetch(r)));return;}if(SHELL.includes(u.pathname))e.respondWith(caches.match(u.pathname).then(x=>x||fetch(r)));});
self.addEventListener('message',e=>{if(e.data?.type==='VAULT_ACTIVATE')e.waitUntil(self.skipWaiting());});
