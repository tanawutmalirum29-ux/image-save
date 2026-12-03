const CACHE='vault-shell-v14-visible-settings';
const SHELL=['/','/app.js','/gallery-cache.js','/transfer.js','/offline.js','/style.css','/manifest.webmanifest','/icon-192.png','/icon-512.png'];
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const c=await caches.open(CACHE);
  await c.addAll(SHELL.map(path=>new Request(new URL(path,self.location.origin),{cache:'reload',credentials:'same-origin'})));
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  await self.clients.claim();
  for(const k of await caches.keys())if(k.startsWith('vault-shell-')&&k!==CACHE)await caches.delete(k);
})()));
async function shell(path,request){const c=await caches.open(CACHE);const hit=await c.match(path);return hit||fetch(request);}
self.addEventListener('fetch',e=>{
  const r=e.request,u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==self.location.origin||u.pathname.startsWith('/api/')||u.pathname.startsWith('/internal/'))return;
  if(r.mode==='navigate'&&(u.pathname==='/'||u.pathname==='/index.html')){e.respondWith(shell('/',r));return;}
  if(SHELL.includes(u.pathname))e.respondWith(shell(u.pathname,r));
});
self.addEventListener('message',e=>{if(e.data?.type==='VAULT_ACTIVATE')e.waitUntil(self.skipWaiting());});
