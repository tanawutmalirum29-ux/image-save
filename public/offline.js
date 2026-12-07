(() => {
'use strict';
const enc=new TextEncoder(), dec=new TextDecoder(), BLOCK=4*1024*1024, PART=256*1024;
let dbp,key=null,epoch=0,tail=Promise.resolve();
function db(){return dbp||=new Promise((res,rej)=>{const q=indexedDB.open('vault-encrypted-v1',4);q.onupgradeneeded=()=>{for(const s of ['config','meta','media','coverMeta','covers','partial','pieces','nativeJobs'])if(!q.result.objectStoreNames.contains(s))q.result.createObjectStore(s);};q.onsuccess=()=>{q.result.onversionchange=()=>{q.result.close();dbp=null;};res(q.result);};q.onerror=()=>rej(q.error);q.onblocked=()=>rej(Error('คลังในเครื่องถูกใช้งานอยู่'));}).catch(e=>{dbp=null;throw e;});}
async function op(store,mode,fn){const d=await db();return new Promise((res,rej)=>{const t=d.transaction(store,mode),q=fn(t.objectStore(store));t.oncomplete=()=>res(q.result);t.onabort=()=>rej(t.error||Error('บันทึกไม่สำเร็จ'));t.onerror=()=>rej(t.error);});}
const get=(s,k)=>op(s,'readonly',o=>o.get(k)), put=(s,k,v)=>op(s,'readwrite',o=>o.put(v,k));
const rnd=n=>crypto.getRandomValues(new Uint8Array(n));
async function derive(p,salt){const b=await crypto.subtle.importKey('raw',enc.encode(p),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',iterations:600000,salt},b,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
async function seal(k,b,label){const iv=rnd(12);return {iv,data:await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('vault-v1:'+label)},k,b)};}
async function unseal(k,b,label){return crypto.subtle.decrypt({name:'AES-GCM',iv:b.iv,additionalData:enc.encode('vault-v1:'+label)},k,b.data);}
function lock(){epoch++;key=null;}
function valid(g){if(epoch!==g)throw Error('แอปถูกล็อกแล้ว');}
function access(){if(!key)throw Error('คลังออฟไลน์ยังล็อกอยู่');return {k:key,g:epoch};}
async function unlock(p,online){lock();const g=epoch;let c=await get('config','auth');if(!c){if(!online)throw Error('ต้องเข้าสู่ระบบออนไลน์ครั้งแรกก่อน');const salt=rnd(16),k=await derive(p,salt),check=await seal(k,enc.encode('vault-check'),'auth');valid(g);await put('config','auth',{salt,check});valid(g);key=k;return;}const k=await derive(p,c.salt);try{if(dec.decode(await unseal(k,c.check,'auth'))!=='vault-check')throw Error();}catch{throw Error('รหัสผ่านคลังออฟไลน์ไม่ถูกต้อง หากเปลี่ยนรหัสบนเว็บให้ล้างคลังในเครื่องก่อน');}valid(g);key=k;}
async function list(){const {k,g}=access(),rows=await op('meta','readonly',o=>o.getAll());const out=[];for(const row of rows){valid(g);out.push(JSON.parse(dec.decode(await unseal(k,row.box,row.id+':meta'))));}valid(g);return out.sort((a,b)=>b.createdAt-a.createdAt);}
const DEFAULTS=Object.freeze({cover:true,auto:false,keepUpload:true,background:false,nativeBackground:true,network:'wifi',mobileDown:30,mobileUp:15,wifiDown:0,wifiUp:0,parallel:false});
function rate(v,fallback){return Number.isSafeInteger(v)&&v>=0&&v<=100000?v:fallback;}
function normalizeSettings(s={}){return {cover:s.cover!==false,auto:s.auto===true,keepUpload:s.keepUpload!==false,background:s.background===true,nativeBackground:s.nativeBackground!==false,network:s.network==='all'?'all':'wifi',mobileDown:rate(s.mobileDown,30),mobileUp:rate(s.mobileUp,15),wifiDown:rate(s.wifiDown,0),wifiUp:rate(s.wifiUp,0),parallel:s.parallel===true};}
async function settings(){access();return normalizeSettings(await get('config','settings'));}
async function setSettings(value){const {g}=access();const s=normalizeSettings(value);await put('config','settings',s);valid(g);return s;}
async function usage(){const {g}=access(),[bytes,coverBytes,partialBytes]=await Promise.all([get('config','bytes'),get('config','coverBytes'),get('config','partialBytes')]);let availableBytes=null;try{const q=await navigator.storage?.estimate?.();if(Number.isFinite(q?.quota)&&Number.isFinite(q?.usage))availableBytes=Math.max(0,q.quota-q.usage);}catch{}valid(g);return {bytes:bytes||0,coverBytes:coverBytes||0,partialBytes:partialBytes||0,availableBytes};}
async function blob(id,mime){const {k,g}=access(),b=await get('media',id);if(!b)throw Error('ไม่มีสำเนาในเครื่อง');if(b.format!==2&&b.format!==3){const data=await unseal(k,b,id+':media');valid(g);return new Blob([data],{type:mime});}const out=[],block=b.format===3?PART:BLOCK;let pos=0;for(let offset=0;offset<b.size;offset+=block){valid(g);const length=Math.min(block,b.size-offset)+16;const iv=await b.packed.slice(pos,pos+12).arrayBuffer();const data=await b.packed.slice(pos+12,pos+12+length).arrayBuffer();out.push(new Blob([await unseal(k,{iv,data},id+':media:'+offset)]));pos+=12+length;}valid(g);if(pos!==b.packed.size)throw Error('ข้อมูลออฟไลน์ไม่ครบ');return new Blob(out,{type:mime});}
function serial(fn){const task=tail.then(fn);tail=task.catch(()=>{});return task;}
function save(item,b,onProgress=()=>{}){const session=access();return serial(async()=>{const {k,g}=session;valid(g);if(!Number.isSafeInteger(b.size)||b.size<1)throw Error('ขนาดไฟล์ไม่ถูกต้อง');if(Number(item.sizeBytes)>0&&Number(item.sizeBytes)!==b.size)throw Error('ขนาดไฟล์ไม่ตรงกับต้นฉบับ');const info={...item,sizeBytes:b.size,offlineAt:Date.now()},box=await seal(k,enc.encode(JSON.stringify(info)),item.id+':meta'),parts=[];for(let offset=0;offset<b.size;offset+=BLOCK){valid(g);const part=await seal(k,await b.slice(offset,offset+BLOCK).arrayBuffer(),item.id+':media:'+offset);parts.push(new Blob([part.iv,part.data]));onProgress(Math.min(b.size,offset+BLOCK),b.size);}const media={format:2,size:b.size,packed:new Blob(parts)},size=box.data.byteLength+12+media.packed.size;valid(g);const d=await db();valid(g);await new Promise((res,rej)=>{const t=d.transaction(['config','meta','media'],'readwrite'),c=t.objectStore('config'),m=t.objectStore('meta'),v=t.objectStore('media'),n=c.get('bytes'),prev=m.get(item.id);let why;prev.onsuccess=()=>{try{valid(g);const used=(n.result||0)-(prev.result?.size||0);m.put({id:item.id,box,size},item.id);v.put(media,item.id);c.put(used+size,'bytes');}catch(e){why=e;t.abort();}};t.oncomplete=res;t.onabort=()=>rej(why||t.error||Error('บันทึกไม่สำเร็จ'));t.onerror=()=>rej(t.error);});valid(g);return info;});}

// Staging contains only authenticated ciphertext. A completed file is
// published atomically after all pieces have been verified and stored.
const pieceRange=id=>IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]);
async function partialInfo(id){const {g}=access(),row=await get('partial',id);valid(g);return row||null;}
function discardPartial(id){const {g}=access();return serial(async()=>{valid(g);const d=await db();valid(g);await new Promise((res,rej)=>{const t=d.transaction(['config','partial','pieces'],'readwrite'),c=t.objectStore('config'),p=t.objectStore('partial'),v=t.objectStore('pieces'),n=c.get('partialBytes'),old=p.get(id);old.onsuccess=()=>{try{valid(g);p.delete(id);v.delete(pieceRange(id));c.put(Math.max(0,(n.result||0)-(old.result?.bytes||0)),'partialBytes');}catch{t.abort();}};t.oncomplete=res;t.onabort=()=>rej(t.error||Error('ยกเลิก'));t.onerror=()=>rej(t.error);});});}
function clearPartials(){const {g}=access();return serial(async()=>{valid(g);const d=await db();valid(g);await new Promise((res,rej)=>{const t=d.transaction(['config','partial','pieces'],'readwrite');t.objectStore('partial').clear();t.objectStore('pieces').clear();t.objectStore('config').delete('partialBytes');t.oncomplete=res;t.onabort=()=>rej(t.error||Error('ยกเลิก'));t.onerror=()=>rej(t.error);});});}
function appendPartial(item,offset,etag,b){const {k,g}=access();return serial(async()=>{
  valid(g);const total=Number(item.sizeBytes);
  if(!Number.isSafeInteger(total)||total<1||!Number.isSafeInteger(offset)||offset<0||offset>=total||offset%PART||b.size!==Math.min(PART,total-offset)||typeof etag!=='string'||!etag||etag.length>256)throw Error('ส่วนดาวน์โหลดไม่ถูกต้อง');
  const sealed=await seal(k,await b.arrayBuffer(),item.id+':media:'+offset),packed=new Blob([sealed.iv,sealed.data]),size=packed.size;
  valid(g);const d=await db();valid(g);
  return new Promise((res,rej)=>{const t=d.transaction(['config','partial','pieces','meta'],'readwrite'),c=t.objectStore('config'),p=t.objectStore('partial'),v=t.objectStore('pieces'),m=t.objectStore('meta'),n=c.get('partialBytes'),existing=m.get(item.id),old=p.get(item.id);let why,row;
    old.onsuccess=()=>{try{valid(g);const prev=old.result;
      if(existing.result||offset!==(prev?.offset||0)||prev&&(prev.etag!==etag||prev.total!==total))throw Error('ข้อมูลดาวน์โหลดเปลี่ยน กรุณาลองใหม่');
      row={id:item.id,etag,total,offset:offset+b.size,bytes:(prev?.bytes||0)+size};v.put(packed,[item.id,offset]);p.put(row,item.id);c.put((n.result||0)+size,'partialBytes');
    }catch(e){why=e;t.abort();}};
    t.oncomplete=()=>res(row);t.onabort=()=>rej(why||t.error||Error('บันทึกส่วนดาวน์โหลดไม่สำเร็จ'));t.onerror=()=>rej(t.error);
  });
});}
function finishPartial(item){const {k,g}=access();return serial(async()=>{
  valid(g);const row=await get('partial',item.id);if(!row||row.offset!==item.sizeBytes||row.total!==item.sizeBytes)throw Error('ข้อมูลออฟไลน์ไม่ครบ');
  const parts=await op('pieces','readonly',s=>s.getAll(pieceRange(item.id))),packed=new Blob(parts);
  if(parts.length!==Math.ceil(row.total/PART)||packed.size!==row.bytes||packed.size!==row.total+parts.length*28)throw Error('ข้อมูลออฟไลน์ไม่ครบ');
  const info={...item,sizeBytes:row.total,offlineAt:Date.now()},box=await seal(k,enc.encode(JSON.stringify(info)),item.id+':meta'),size=box.data.byteLength+12+packed.size;
  valid(g);const d=await db();valid(g);await new Promise((res,rej)=>{const t=d.transaction(['config','meta','media','partial','pieces'],'readwrite'),c=t.objectStore('config'),m=t.objectStore('meta'),v=t.objectStore('media'),p=t.objectStore('partial'),n=c.get('bytes'),pending=c.get('partialBytes'),old=m.get(item.id),current=p.get(item.id);let why;
    current.onsuccess=()=>{try{valid(g);if(old.result||current.result?.offset!==row.offset||current.result?.etag!==row.etag||current.result?.bytes!==row.bytes)throw Error('ข้อมูลดาวน์โหลดเปลี่ยน');
      const used=n.result||0,remaining=Math.max(0,(pending.result||0)-row.bytes);
      m.put({id:item.id,box,size},item.id);v.put({format:3,size:row.total,packed},item.id);p.delete(item.id);t.objectStore('pieces').delete(pieceRange(item.id));c.put(used+size,'bytes');c.put(remaining,'partialBytes');
    }catch(e){why=e;t.abort();}};
    t.oncomplete=res;t.onabort=()=>rej(why||t.error||Error('บันทึกไม่สำเร็จ'));t.onerror=()=>rej(t.error);
  });valid(g);return info;
});}


// Background jobs use independent random AES keys. The raw key is never saved
// outside the password-encrypted vault; Android only holds it in service RAM.
async function nativeJobs(){const {k,g}=access(),rows=await op('nativeJobs','readonly',o=>o.getAll()),out=[];for(const row of rows){valid(g);out.push(JSON.parse(dec.decode(await unseal(k,row.box,row.id+':native-job'))));}valid(g);return out;}
function saveNativeJob(job){const {k,g}=access();return serial(async()=>{valid(g);const box=await seal(k,enc.encode(JSON.stringify(job)),job.item.id+':native-job');valid(g);await put('nativeJobs',job.item.id,{id:job.item.id,box});valid(g);return job;});}
function deleteNativeJob(id){const {g}=access();return serial(async()=>{valid(g);await op('nativeJobs','readwrite',o=>o.delete(id));valid(g);});}
async function importNativePiece(job,offset,encoded){
  const {g}=access(),raw=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),length=Math.min(PART,job.item.sizeBytes-offset);
  if(length<1||raw.byteLength!==length+28)throw Error('ส่วนดาวน์โหลด Android ไม่ครบ');
  const secret=Uint8Array.from(atob(job.secret),c=>c.charCodeAt(0));
  if(secret.byteLength!==32)throw Error('กุญแจดาวน์โหลดไม่ถูกต้อง');
  const aes=await crypto.subtle.importKey('raw',secret,'AES-GCM',false,['decrypt']);secret.fill(0);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12),additionalData:enc.encode('vault-native-v1:'+job.jobId+':'+job.item.id+':'+offset)},aes,raw.slice(12));valid(g);
  return appendPartial(job.item,offset,job.etag,new Blob([plain]));
}

async function cover(id,version){const {k,g}=access(),row=await get('covers',id);if(!row||row.version!==version)return null;const data=dec.decode(await unseal(k,row.box,id+':cover:'+version));valid(g);return data;}
function saveCover(item,version,data){const session=access();return serial(async()=>{const {k,g}=session;valid(g);if(typeof data!=='string'||!/^data:image\/(?:webp|png|jpeg);base64,/.test(data)||data.length>512*1024)return false;const settingsValue=await settings();if(!settingsValue.cover)return false;const info={id:item.id,name:item.name,mime:item.mime,sizeBytes:item.sizeBytes,createdAt:item.createdAt,archivedAt:item.archivedAt,coverOnly:true};const box=await seal(k,enc.encode(data),item.id+':cover:'+version),meta=await seal(k,enc.encode(JSON.stringify(info)),item.id+':cover-meta');const size=box.data.byteLength+meta.data.byteLength+24;valid(g);const d=await db();valid(g);return new Promise((res,rej)=>{const t=d.transaction(['config','coverMeta','covers'],'readwrite'),c=t.objectStore('config'),m=t.objectStore('coverMeta'),v=t.objectStore('covers'),n=c.get('coverBytes'),old=m.get(item.id);let saved=false;old.onsuccess=()=>{try{valid(g);const used=(n.result||0)-(old.result?.size||0);m.put({id:item.id,box:meta,size,version},item.id);v.put({version,box},item.id);c.put(used+size,'coverBytes');saved=true;}catch{t.abort();}};t.oncomplete=()=>res(saved);t.onabort=()=>rej(t.error||Error('บันทึกภาพปกไม่สำเร็จ'));t.onerror=()=>rej(t.error);});});}
async function listCovers(){const {k,g}=access(),rows=await op('coverMeta','readonly',o=>o.getAll()),out=[];for(const row of rows){valid(g);try{const item=JSON.parse(dec.decode(await unseal(k,row.box,row.id+':cover-meta')));out.push({...item,coverVersion:row.version});}catch{valid(g);}}valid(g);return out;}
function clearCovers(){const {g}=access();return serial(async()=>{valid(g);const d=await db();valid(g);await new Promise((res,rej)=>{const t=d.transaction(['config','coverMeta','covers'],'readwrite');t.objectStore('coverMeta').clear();t.objectStore('covers').clear();t.objectStore('config').delete('coverBytes');t.oncomplete=res;t.onabort=()=>rej(t.error);t.onerror=()=>rej(t.error);});});}
function confirm(item){const session=access();return serial(async()=>{const {k,g}=session;valid(g);const row=await get('meta',item.id);if(!row)return;const info=JSON.parse(dec.decode(await unseal(k,row.box,item.id+':meta')));if(!info.pendingUpload)return;const box=await seal(k,enc.encode(JSON.stringify({...info,...item,pendingUpload:false})),item.id+':meta');valid(g);const d=await db();valid(g);await new Promise((res,rej)=>{const t=d.transaction(['config','meta'],'readwrite'),m=t.objectStore('meta'),c=t.objectStore('config'),n=c.get('bytes'),old=m.get(item.id);old.onsuccess=()=>{try{valid(g);if(!old.result)return;const delta=box.data.byteLength-row.box.data.byteLength;m.put({...row,box,size:row.size+delta},item.id);c.put((n.result||0)+delta,'bytes');}catch{t.abort();}};t.oncomplete=res;t.onabort=()=>rej(t.error||Error('ยกเลิก'));t.onerror=()=>rej(t.error);});});}
async function remove(id){const {g}=access(),d=await db();valid(g);await new Promise((res,rej)=>{const t=d.transaction(['config','meta','media'],'readwrite'),c=t.objectStore('config'),m=t.objectStore('meta'),v=t.objectStore('media'),n=c.get('bytes'),old=m.get(id);old.onsuccess=()=>{try{valid(g);m.delete(id);v.delete(id);c.put(Math.max(0,(n.result||0)-(old.result?.size||0)),'bytes');}catch{t.abort();}};t.oncomplete=res;t.onabort=()=>rej(t.error||Error('ยกเลิก'));t.onerror=()=>rej(t.error);});}
async function clear(){lock();const d=await db();await new Promise((res,rej)=>{const t=d.transaction(['config','meta','media','coverMeta','covers','partial','pieces','nativeJobs'],'readwrite');for(const s of ['config','meta','media','coverMeta','covers','partial','pieces','nativeJobs'])t.objectStore(s).clear();t.oncomplete=res;t.onabort=()=>rej(t.error);t.onerror=()=>rej(t.error);});}
window.VaultOffline={unlock,lock,list,blob,save,remove,clear,cover,saveCover,listCovers,clearCovers,confirm,settings,setSettings,usage,nativeJobs,saveNativeJob,deleteNativeJob,importNativePiece,partialInfo,appendPartial,finishPartial,discardPartial,clearPartials,PART,DEFAULTS,ready:()=>!!key};
})();