(() => {
  'use strict';
  const dimKey='vault.extraDim',root=document.documentElement;
  const theme=document.querySelector('meta[name="theme-color"]'),normal=theme.content;
  let enabled=false,level=25,refresh;
  function apply(){
    root.toggleAttribute('data-extra-dim',enabled);
    root.style.setProperty('--screen-light',String(level/100));
    theme.content=enabled?'#000000':normal;
    refresh?.();
  }
  function restore(){
    let pref;
    try{pref=JSON.parse(localStorage.getItem(dimKey));}catch{}
    enabled=pref?.enabled===true;
    level=Number.isInteger(pref?.level)&&pref.level>=5&&pref.level<=60?pref.level:25;
    apply();
  }
  function save(active,brightness=level){
    enabled=active;level=brightness;apply();
    try{localStorage.setItem(dimKey,JSON.stringify({enabled,level}));}catch{}
  }
  // The same shell ships in the browser, PWA and APK. Restore the display
  // before painting the login form, without opening the vault or its database.
  restore();
  window.addEventListener('storage',e=>{if(e.key===dimKey||e.key===null)restore();});
  document.addEventListener('DOMContentLoaded',()=>{
    const toggles=document.querySelectorAll('.extra-dim-toggle'),panel=document.getElementById('extraDimPanel');
    const slider=panel.querySelector('input'),value=panel.querySelector('output');
    let anchor;
    function close(focus=false){
      panel.classList.add('hidden');
      anchor?.setAttribute('aria-expanded','false');
      if(focus)anchor?.focus({preventScroll:true});
      anchor=null;
    }
    refresh=()=>{
      for(const toggle of toggles)toggle.setAttribute('aria-pressed',String(enabled));
      slider.value=String(level);value.value=level+'%';
      slider.setAttribute('aria-valuetext',value.value);
      if(!enabled)close(true);
    };
    function place(){
      if(!anchor)return;
      const r=anchor.getBoundingClientRect();
      panel.style.left=Math.max(8,Math.min(r.right-panel.offsetWidth,innerWidth-panel.offsetWidth-8))+'px';
      panel.style.top=Math.max(8,Math.min(r.bottom+6,innerHeight-panel.offsetHeight-8))+'px';
    }
    for(const toggle of toggles)toggle.onclick=()=>{
      if(anchor===toggle)return close();
      if(!enabled)save(true);
      anchor=toggle;
      anchor.setAttribute('aria-expanded','true');
      // Stay inside the active modal so the controls remain interactive.
      anchor.after(panel);
      panel.classList.remove('hidden');
      place();
      slider.focus({preventScroll:true});
    };
    slider.oninput=()=>save(true,slider.valueAsNumber);
    panel.querySelector('#extraDimOff').onclick=()=>save(false);
    panel.querySelector('#extraDimDone').onclick=()=>close(true);
    panel.addEventListener('keydown',e=>e.stopPropagation());
    window.addEventListener('keydown',e=>{
      if(anchor&&e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}
    },true);
    document.addEventListener('pointerdown',e=>{if(anchor&&!anchor.contains(e.target)&&!panel.contains(e.target))close();},true);
    document.addEventListener('close',e=>{if(anchor&&e.target.contains(anchor))close();},true);
    window.addEventListener('resize',place);
    refresh();
  },{once:true});
})();

document.addEventListener('DOMContentLoaded',()=>{
  'use strict';
  const $=id=>document.getElementById(id);
  const UI_VERSION=document.querySelector('meta[name="vault-ui-version"]')?.content||'27';
  const UI_REVISION=document.querySelector('meta[name="vault-ui-revision"]')?.content||'dev';
  const nativeCode=Number(/^\/__vault_app__\/(\d+)\/index\.html$/.exec(location.pathname)?.[1]||0),bundledShell=nativeCode>0;
  let serverCapabilities=null,capabilityJob=null,capabilityCheckedAt=0,settingsLoadId=0;
  const state={items:[],albums:[],album:'',cursor:null,query:'',generation:0,epoch:0,loading:false,uploading:false,signedIn:false,view:'',member:'',files:[],action:null,storage:null,offlineOnly:false,onlineSession:false,localItems:[],urls:new Map(),viewURL:'',syncing:false};
  const local=window.VaultOffline, localAlbum='@offline';
  const gallery=window.VaultGalleryCache,covers=gallery.createCache(),transfer=window.VaultTransfer;
  let catalog=null,catalogJob=null,catalogRevision=0,collection=[],visibleCount=60,sortMode='newest',typeMode='all',onlyReady=false,prefs={...local.DEFAULTS},coverItems=[],localIds=new Map(),coverIds=new Map(),autoController=null,autoBusy=false,autoNotice='';
  const memberCache=new Map(),memberJobs=new Map(),thumbJobs=new Map(),thumbAbort=new Set();
  const selectedMedia=new Set();
  let selectionMode=false,selectionScope=null,hold=null,suppressClick=null,bulkBusy=false,bulkStopRequested=false,bulkAction='',bulkScope=null,savingGallery=false;
  let cloudObserver,nativePending=new Map(),nativeQueueRunning=false,nativePaused=false,nativeTask=null,nativeTail=Promise.resolve(),manualBusy=false;
  const eligibleOffline=x=>Number.isSafeInteger(x.sizeBytes)&&x.sizeBytes>0;
  // Only the older installed APK bridge has a 1 GiB per-file and 10 GB batch cap.
  const legacyNative=bundledShell&&nativeCode<18,legacyNativeMax=1024**3;
  const nativeEligible=x=>eligibleOffline(x)&&(!legacyNative||x.sizeBytes<=legacyNativeMax);
  const availableOffline=q=>Number.isFinite(q.availableBytes)?Math.max(0,q.availableBytes):Infinity;
  function invalidateGallery(){catalogRevision++;catalog=null;catalogJob=null;memberCache.clear();memberJobs.clear();}
  function clearGallery(){invalidateGallery();collection=[];visibleCount=60;covers.clear();for(const c of thumbAbort)c.abort();thumbAbort.clear();thumbJobs.clear();cloudObserver?.disconnect();}
  // Keep already loaded catalog/members for mutations with a known exact effect.
  function applyGalleryMutation(path,method,data){
    if(['GET','HEAD'].includes(method)||data.duplicate||!/^\/api\/(?:images|albums)(?:\/|[?]|$)/.test(path))return;
    // A poster write does not modify the file catalog or any album.
    if(method==='PUT'&&/^\/api\/images\/[^/]+\/cover$/.test(path))return;
    if(!catalog||catalogJob||memberJobs.size){invalidateGallery();return;}
    const media=/^\/api\/images\/([^/?]+)$/.exec(path);
    const membership=/^\/api\/albums\/([^/]+)\/images\/([^/]+)$/.exec(path);
    const album=/^\/api\/albums\/([^/?]+)$/.exec(path);
    if(media&&method==='DELETE'){
      const id=decodeURIComponent(media[1]);
      catalog.map.delete(id);
      for(const ids of memberCache.values())ids.delete(id);
    }else if(media&&method==='PATCH'&&data.id===decodeURIComponent(media[1])&&catalog.map.has(data.id)){
      catalog.map.set(data.id,{...catalog.map.get(data.id),...data});
    }else if(membership&&['PUT','DELETE'].includes(method)){
      const id=decodeURIComponent(membership[2]),ids=memberCache.get(decodeURIComponent(membership[1]));
      if(ids){if(method==='PUT')ids.add(id);else ids.delete(id);}
    }else if(album&&['PATCH','DELETE'].includes(method)){
      if(method==='DELETE')memberCache.delete(decodeURIComponent(album[1]));
    }else if(path==='/api/albums'&&method==='POST'&&data.id){
      memberCache.set(data.id,new Set());
    }else{invalidateGallery();return;}
    // Reject a poll that started before the write; retain the server's ordering.
    catalogRevision++;
    catalog.first=catalogFingerprint([...catalog.map.values()].slice(0,40));
  }
  function catalogFingerprint(items){return JSON.stringify(items.map(x=>[x.id,x.name,x.sizeBytes,x.createdAt,x.archivedAt]));}
  async function ensureCatalog(){
    if(catalog)return catalog;if(catalogJob)return catalogJob;
    const epoch=state.epoch,rev=catalogRevision;
    const job=(async()=>{
      const map=new Map();let cursor=null,first=null;
      do{
        const q=new URLSearchParams({limit:'40',...(cursor?{cursor}:{})}),data=await api('/api/images?'+q);
        if(epoch!==state.epoch||rev!==catalogRevision)throw Error('รายการคลังเปลี่ยนแล้ว');
        if(first===null)first=catalogFingerprint(data.items||[]);
        for(const x of data.items||[])map.set(x.id,x);
        if(!state.album&&state.loading&&!state.offlineOnly&&sortMode==='newest'&&typeMode==='all'&&!state.query&&!collection.length){collection=[...map.values()];renderCollection();}
        const next=data.cursor||null;if(next&&next===cursor)throw Error('Invalid catalog cursor');cursor=next;
      }while(cursor);
      if(epoch!==state.epoch||rev!==catalogRevision)throw Error('รายการคลังเปลี่ยนแล้ว');
      catalog={map,first};return catalog;
    })();
    catalogJob=job;try{return await job;}finally{if(catalogJob===job)catalogJob=null;}
  }
  async function ensureMembers(album){
    const hit=memberCache.get(album);if(hit)return hit;if(memberJobs.has(album))return memberJobs.get(album);
    const epoch=state.epoch,rev=catalogRevision;
    const job=(async()=>{
      const ids=new Set();let cursor=null;
      do{
        const data=await api('/api/albums/'+encodeURIComponent(album)+'/members'+(cursor?'?cursor='+encodeURIComponent(cursor):''));
        if(epoch!==state.epoch||rev!==catalogRevision)throw Error('รายการอัลบั้มเปลี่ยนแล้ว');
        for(const id of data.ids||[])ids.add(id);
        const next=data.cursor||null;if(next&&next===cursor)throw Error('Invalid membership cursor');cursor=next;
      }while(cursor);
      memberCache.set(album,ids);return ids;
    })();
    memberJobs.set(album,job);try{return await job;}finally{if(memberJobs.get(album)===job)memberJobs.delete(album);}
  }
  function updateCollection(cat,album,ids){
    collection=album?[...ids].map(id=>cat.map.get(id)).filter(Boolean):[...cat.map.values()];
  }
  function renderCollection(){
    const items=gallery.select(collection.filter(x=>!onlyReady||localIds.has(x.id)),{sort:sortMode,type:typeMode,query:state.query});
    state.items=items.slice(0,visibleCount);state.cursor=items.length>state.items.length?'more':null;
    $('galleryTotal').textContent='แสดง '+state.items.length.toLocaleString('th-TH')+' / '+items.length.toLocaleString('th-TH')+' ไฟล์';
    $('count').textContent=collection.length.toLocaleString('th-TH');
    $('bytes').textContent=fmtBytes(collection.reduce((total,item)=>total+(Number(item.sizeBytes)||0),0));
    draw();
  }
  let observer,installEvent,pickerUntil=0,hiddenAt=0,videoObserver,previewEpoch=0,previewQueue=[],previewBusy=false,previewStop;
  const nativeAndroid=()=>navigator.userAgent.includes('ImageVaultAndroid/');
  const expandedAndroid=()=>navigator.userAgent.includes('ImageVaultAndroid/3');
  const modernAndroid=()=>expandedAndroid()||navigator.userAgent.includes('ImageVaultAndroid/2');
  const LEGACY_MAX=50*1024*1024, ALPHA7_NATIVE_MAX=9_989_000_000; // old APK only
  const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true||navigator.userAgent.includes('ImageVaultAndroid/');
  const localView=()=>state.offlineOnly||state.album===localAlbum;
  const previewsPaused=()=>document.hidden||$('uploadPanel').open;
  const photoConcurrency=()=>navigator.deviceMemory&&navigator.deviceMemory<=4?1:3;
  function revokeThumbs(){cloudObserver?.disconnect();videoObserver?.disconnect();previewEpoch++;previewQueue=[];previewStop?.();observer?.disconnect();for(const url of state.urls.values())URL.revokeObjectURL(url);state.urls.clear();}
  function revokeView(){if(state.viewURL)URL.revokeObjectURL(state.viewURL);state.viewURL='';}
  async function readLocal(){const epoch=state.epoch;const [items,savedCovers,settings]=local.ready()?await Promise.all([local.list(),local.listCovers(),local.settings()]):[[],[],local.DEFAULTS];if(epoch!==state.epoch)return;state.localItems=items;coverItems=savedCovers;prefs={...settings};localIds=new Map(items.map(x=>[x.id,x]));coverIds=new Map(savedCovers.map(x=>[x.id,x]));offlineSummary();}
  function offlineCollection(){return [...state.localItems,...coverItems.filter(x=>!localIds.has(x.id))];}
  function offlineSummary(){
    if(!state.signedIn)return;
    const available=!!catalog,online=!state.offlineOnly&&navigator.onLine&&local.ready(),missing=available?[...catalog.map.values()].filter(x=>!localIds.has(x.id)):[],remaining=missing.filter(x=>eligibleOffline(x)&&!nativePending.has(x.id)).length,oversize=missing.filter(x=>!eligibleOffline(x)).length;
    $('offlineSummary').textContent=!local.ready()?'คลังในเครื่องยังล็อกอยู่':state.localItems.length+' ไฟล์พร้อมใช้'+(nativePending.size?' · คิว '+nativePending.size+' ไฟล์':'')+(oversize?' · ขนาดไม่ถูกต้อง '+oversize+' ไฟล์':'')+(autoNotice?' · '+autoNotice:'');
    const bulk=$('syncLocal');hidden('syncLocal',!online);bulk.disabled=manualBusy||state.syncing||!available||(!remaining&&!nativePending.size);
    $('syncLocalLabel').textContent=manualBusy?'กำลังตรวจสอบ…':!available?'กำลังโหลดรายการ…':remaining?'โหลดที่เหลือ ('+remaining+')':nativePending.size?'ตรวจคิว / ทำต่อ':oversize?'ไม่มีไฟล์ที่รองรับ':'ครบแล้ว';
    hidden('nativeDownloadPause',!state.syncing&&(!window.VaultDownload||!nativePending.size&&!nativeQueueRunning));$('nativeDownloadPause').textContent=state.syncing?'พัก':nativePaused?'ทำต่อ':'พักคิว';
    $('localUploadHint').textContent=prefs.keepUpload&&local.ready()?'เก็บสำเนาจากไฟล์ที่เลือกโดยตรง · รอการยืนยันก่อนลบต้นฉบับ':'ไม่ได้เปิดเก็บสำเนาจากไฟล์อัปโหลด';
  }
  function statusLabel(x){const own=localIds.get(x.id),cover=coverIds.get(x.id),job=nativePending.get(x.id);return own?own.pendingUpload?'ออฟไลน์ · รอคลาวด์':'พร้อมออฟไลน์':job?job.offset===x.sizeBytes?'โหลดแล้ว · รอนำเข้า':'คิวออฟไลน์ '+Math.floor((job.offset||0)*100/Math.max(1,x.sizeBytes||1))+'%':x.coverOnly||cover&&cover.coverVersion===gallery.key(x)?'เฉพาะภาพปก':'ออนไลน์';}
  function updateBadges(){for(const b of $('grid').querySelectorAll('[data-offline-status]')){const id=b.closest('[data-view]').dataset.view;b.dataset.ready=String(localIds.has(id));}offlineSummary();}
  function rememberCover(item,key,data){if(!item||!local.ready()||!prefs.cover)return;const e=state.epoch;local.saveCover(item,key,data).then(saved=>{if(saved&&e===state.epoch){coverIds.set(item.id,{...item,coverOnly:true,coverVersion:key});coverItems=[...coverIds.values()];updateBadges();}}).catch(()=>{});}
  async function savedCover(id,key){if(!local.ready())return null;try{return await local.cover(id,key);}catch{return null;}}
  function networkUI(){const offline=state.offlineOnly||!navigator.onLine;hidden('offlineBanner',!offline&&!localView());$('offlineText').textContent=offline?'ออฟไลน์ · ดูไฟล์ที่บันทึกในเครื่อง':'คลังในเครื่อง · เข้ารหัสด้วยรหัสผ่าน';hidden('reconnect',!state.offlineOnly||!navigator.onLine);for(const id of ['toggleUpload','quickAlbum','newAlbum'])hidden(id,offline);hidden('storageBox',offline||localView());offlineSummary();hidden('albumMenu',offline||localView()||!state.album);}
  function mountThumbs(){if(!localView())return;const g=state.generation,e=state.epoch;observer=new IntersectionObserver(entries=>{for(const row of entries){const img=row.target,id=img.dataset.localThumb;if(!row.isIntersecting){const old=state.urls.get(id);if(old){img.removeAttribute('src');URL.revokeObjectURL(old);state.urls.delete(id);}continue;}if(state.urls.has(id)||img.dataset.pending)continue;img.dataset.pending='1';local.blob(id,img.dataset.mime).then(b=>{if(g!==state.generation||e!==state.epoch||!img.isConnected||!localView())return;const u=URL.createObjectURL(b);state.urls.set(id,u);img.src=u;}).catch(()=>{}).finally(()=>delete img.dataset.pending);}}, {rootMargin:'100px'});document.querySelectorAll('[data-local-thumb]').forEach(x=>observer.observe(x));}
  const imgURL=id=>'/api/images/'+encodeURIComponent(id);
  const albumURL=id=>'/api/albums/'+encodeURIComponent(id);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtBytes=n=>{let v=Number(n)||0,i=0,u=['B','KB','MB','GB','TB'];while(v>=1024&&i<u.length-1){v/=1024;i++;}return v.toFixed(i?1:0)+' '+u[i];};
  const video=x=>String(x?.mime||'').startsWith('video/');
  // Detect the actual file type rather than trusting MIME or filename.
  async function inspectUpload(file){
    if(!Number.isSafeInteger(file.size)||file.size<1)throw Error('ขนาดไฟล์ไม่ถูกต้อง');
    const bytes=new Uint8Array(await file.slice(0,2048).arrayBuffer());
    const matches=(at,signature)=>signature.every((n,i)=>bytes[at+i]===n);
    const transport=[188,192,204].some(step=>[0,4].some(at=>[0,1,2,3].every(i=>bytes[at+step*i]===0x47)));
    if(transport)throw Error('ไฟล์นี้เป็น MPEG-TS จริง แม้ชื่อจะเป็น MP4 · เลือกไฟล์ผ่านแอปเวอร์ชัน 1.0.2 ขึ้นไปเพื่อแปลงเป็น MP4 ก่อนอัปโหลด');
    let mime,ext;
    if(bytes.length>=24&&matches(0,[137,80,78,71,13,10,26,10]))[mime,ext]=['image/png','png'];
    else if(bytes.length>=4&&matches(0,[255,216,255]))[mime,ext]=['image/jpeg','jpg'];
    else if(bytes.length>=16&&matches(0,[82,73,70,70])&&matches(8,[87,69,66,80]))[mime,ext]=['image/webp','webp'];
    else if(bytes.length>=16&&matches(4,[102,116,121,112])){
      [mime,ext]=matches(8,[113,116,32,32])?['video/quicktime','mov']:['video/mp4','mp4'];
    }else if(bytes.length>=8&&matches(0,[26,69,223,163]))[mime,ext]=['video/webm','webm'];
    else throw Error('ไม่รองรับชนิดไฟล์หรือข้อมูลภายในไฟล์ไม่สมบูรณ์');
    let name=file.name.replace(/\.(?:ts|mts|m2ts)$/i,'');
    if(!(ext==='jpg'?/\.jpe?g$/i:new RegExp('\\.'+ext+'$','i')).test(name))name=name.replace(/\.(?:png|jpe?g|webp|mp4|webm|mov)$/i,'')+'.'+ext;
    return {name,mime,size:file.size};
  }
  window.vaultVideoImportError=error=>{if(state.signedIn&&$('uploadPanel').open)message('uploadStatus',String(error));};
  function clearVideo(){exitMediaFullscreen();clearTimeout(videoHideTimer);const v=$('viewerVideo');v.pause();v.removeAttribute('src');v.load();hidden('viewerVideo',true);hidden('videoControls',true);message('videoError');}
  function fmtGB(n){return n>=1e12?(n/1e12).toFixed(3)+' TB':(n/1e9).toFixed(3)+' GB';}
  async function loadStorage(){
    if(!state.signedIn)return;
    try{const q=await api('/api/storage');state.storage=q;$('storageLabel').textContent=fmtGB(q.usedBytes)+' / '+fmtGB(q.limitBytes);$('storageProgress').max=q.limitBytes;$('storageProgress').value=Math.min(q.usedBytes,q.limitBytes);$('storageBox').dataset.full=String(q.remainingBytes<=0);$('storageNote').textContent=q.remainingBytes>0?'เหลือ '+fmtGB(q.remainingBytes)+(q.reserveBytes>0?' · สำรอง '+fmtBytes(q.reserveBytes):''):'พื้นที่เต็ม · ลบไฟล์หรือเพิ่มโควตาก่อนอัปโหลด';$('uploadLimitHint').textContent=Number.isSafeInteger(q.maxUploadBytes)?'พื้นที่สำหรับอัปโหลด '+fmtGB(q.maxUploadBytes):'ขนาดไฟล์ตามพื้นที่ว่าง';}
    catch(e){if(state.signedIn){state.storage=null;$('storageLabel').textContent='ตรวจสอบไม่ได้';$('storageNote').textContent=e.message;$('uploadLimitHint').textContent='ขนาดไฟล์ตามพื้นที่ว่าง';}}
  }
  const fmtDate=n=>n?new Date(n).toLocaleString('th-TH'):'ไม่ทราบวันที่';
  const hidden=(id,value)=>$(id).classList.toggle('hidden',value);
  const message=(id,text='')=>{$(id).textContent=text;hidden(id,!text);};
  let toastTimer;
  function toast(text){clearTimeout(toastTimer);$('toastText').textContent=text;hidden('toast',false);toastTimer=setTimeout(()=>hidden('toast',true),5500);}
  $('toastClose').onclick=()=>hidden('toast',true);
  const wideRail=matchMedia('(min-width: 840px)');
  const railPanels=[$('albumPicker'),$('storageBox')];
  function setRailLayout(){for(const panel of railPanels)panel.open=wideRail.matches;}
  setRailLayout();
  wideRail.addEventListener('change',setRailLayout);
  function openMenus(){
    return document.querySelectorAll(wideRail.matches?'details.menu[open]':'details.menu[open], .rail-disclosure[open]');
  }
  function closeMenus(keep){for(const menu of openMenus())if(menu!==keep)menu.open=false;}
  function dismissMenu(){
    const menu=Array.from(openMenus()).at(-1);
    if(!menu)return false;
    menu.open=false;
    menu.querySelector('summary').focus({preventScroll:true});
    return true;
  }
  document.addEventListener('click',event=>closeMenus(event.target.closest('details')));
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.defaultPrevented&&dismissMenu())event.preventDefault();
  });
  const dialogStack=[];
  function openDialog(id){closeMenus();if(!$(id).open){$(id).showModal();dialogStack.push($(id));}for(const el of $(id).querySelectorAll('select'))syncChoice(el);}
  window.vaultHandleBack=()=>{if(window.vaultExitMediaFullscreen?.())return true;if(dismissMenu())return true;const d=dialogStack.findLast(el=>el.open);if(!d){if(selectionMode&&!bulkBusy){exitSelection();return true;}return false;}if(d.dataset.busy!=='1')d.close();return true;};
  function closeDialog(id){if($(id).open)$(id).close();}
  // Modal choices retain the real form values and change events without an OS popup.
  const choiceButtons=new Map();let currentChoice=null,confirmPending=null;
  function syncChoice(el){const b=choiceButtons.get(el);if(!b)return;b.textContent=el.selectedOptions[0]?.textContent||'เลือก';b.disabled=el.disabled;b.setAttribute('aria-expanded',String(currentChoice===el&&$('choiceDialog').open));}
  function choose(el){
    if(el.disabled)return;currentChoice=el;$('choiceTitle').textContent=el.labels?.[0]?.textContent.trim()||'เลือก';
    const root=$('choiceOptions');root.replaceChildren();
    for(const option of el.options){const b=document.createElement('button');b.type='button';b.textContent=option.textContent;b.disabled=option.disabled;b.setAttribute('aria-pressed',String(option.selected));b.onclick=()=>{el.value=option.value;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));syncChoice(el);closeDialog('choiceDialog');};root.append(b);}
    openDialog('choiceDialog');syncChoice(el);
  }
  for(const el of document.querySelectorAll('select:not(.hidden)')){
    const b=document.createElement('button');b.type='button';b.className='choice-trigger';b.id=el.id+'Choice';b.setAttribute('aria-haspopup','dialog');b.setAttribute('aria-controls','choiceDialog');b.setAttribute('aria-label',el.labels?.[0]?.textContent.trim()||'เลือก');el.classList.add('choice-source');el.tabIndex=-1;el.setAttribute('aria-hidden','true');el.after(b);
    choiceButtons.set(el,b);b.onclick=()=>choose(el);for(const label of el.labels||[])label.htmlFor=b.id;
    new MutationObserver(()=>syncChoice(el)).observe(el,{attributes:true,childList:true,subtree:true});el.addEventListener('change',()=>syncChoice(el));syncChoice(el);
  }
  $('choiceDialog').addEventListener('close',()=>{const el=currentChoice;currentChoice=null;if(el)syncChoice(el);$('choiceOptions').replaceChildren();});
  function askConfirm(text,button='ยืนยัน',danger=false){
    if(confirmPending)return Promise.resolve(false);
    $('confirmText').textContent=text;$('confirmAccept').textContent=button;$('confirmAccept').classList.toggle('danger',danger);$('confirmDialog').returnValue='';openDialog('confirmDialog');
    return new Promise(resolve=>{confirmPending=resolve;});
  }
  $('confirmAccept').onclick=()=>$('confirmDialog').close('accept');
  $('confirmDialog').addEventListener('close',()=>{const resolve=confirmPending;confirmPending=null;resolve?.($('confirmDialog').returnValue==='accept');$('confirmText').textContent='';});
  function validationNote(target,text){
    const parent=target.closest('form')||target.closest('dialog')||target.parentElement;let note=parent.querySelector('.validation-note');
    if(!note&&!text)return;
    if(!note){note=document.createElement('p');note.className='validation-note error';note.setAttribute('role','alert');parent.append(note);}
    note.textContent=text;note.classList.toggle('hidden',!text);
  }
  document.addEventListener('invalid',e=>{e.preventDefault();validationNote(e.target,e.target.validationMessage||'กรุณาตรวจสอบข้อมูล');(choiceButtons.get(e.target)||e.target).focus();},true);
  document.addEventListener('input',e=>{if(e.target.validity?.valid)validationNote(e.target,'');});
  function lockDialog(id,locked){$(id).dataset.busy=locked?'1':'';}
  for(const d of document.querySelectorAll('dialog')){
    d.addEventListener('cancel',e=>{if(d.dataset.busy==='1')e.preventDefault();});
    d.addEventListener('close',()=>{for(let i=dialogStack.length-1;i>=0;i--)if(dialogStack[i]===d&&!d.open)dialogStack.splice(i,1);});
  }
  document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{if($(b.dataset.close).dataset.busy!=='1')closeDialog(b.dataset.close);});
  function resetSession(){
    bulkStopRequested=true;exitSelection();
    local.lock();revokeThumbs();revokeView();clearGallery();gridScope=null;cloudQueue=[];serverCapabilities=null;capabilityCheckedAt=0;capabilityJob=null;settingsLoadId++;$('galleryTotal').textContent='';autoController?.abort();autoNotice='';message('offlineManualStatus');nativePending.clear();nativeQueueRunning=false;nativePaused=false;coverItems=[];localIds.clear();coverIds.clear();prefs={...local.DEFAULTS};onlyReady=false;$('onlyReady').checked=false;state.offlineOnly=false;state.onlineSession=false;state.localItems=[];state.signedIn=false;state.epoch++;state.generation++;state.loading=false;state.syncing=false;state.items=[];state.albums=[];state.album='';state.cursor=null;state.view='';state.member='';state.query='';state.files=[];state.action=null;state.storage=null;clearVideo();
    document.querySelectorAll('dialog[open]').forEach(d=>d.close());closeMenus();$('viewerImage').removeAttribute('src');$('viewerDownload').removeAttribute('href');$('viewerName').textContent='';$('viewerMeta').textContent='';$('viewerDetails').textContent='';
    $('collectionTitle').textContent='สื่อทั้งหมด';$('count').textContent='0';$('bytes').textContent='0 B';
    for(const id of ['grid','albums','uploadAlbum','memberAlbum'])$(id).replaceChildren();
    $('search').value='';$('files').value='';$('actionInput').value='';$('actionText').textContent='';$('actionTitle').textContent='';$('fileSummary').textContent='ยังไม่ได้เลือกไฟล์';message('uploadStatus');message('actionError');message('memberError');hidden('toast',true);hidden('appView',true);hidden('loginView',false);window.dispatchEvent(new Event('vault-locked'));
  }
  async function api(path,options={}){
    const epoch=state.epoch;
    if(state.offlineOnly)throw Error('ต้องเข้าสู่ระบบออนไลน์ก่อน');
    const response=await fetch(path,{cache:'no-store',credentials:'same-origin',...options,headers:{...(typeof options.body==='string'?{'content-type':'application/json'}:{}),...(options.headers||{})}});
    const data=await response.json().catch(()=>({}));
    if(epoch!==state.epoch)throw Error('เซสชันเปลี่ยนแล้ว');
    if(response.status===401){resetSession();throw Error(data.error||'กรุณาเข้าสู่ระบบ');}
    if(!response.ok)throw Error(data.error||'HTTP '+response.status);
    applyGalleryMutation(path,String(options.method||'GET').toUpperCase(),data);
    return data;
  }
  const packagedVersion=document.querySelector('meta[name="vault-apk-version"]')?.content||'';
  const displayUi=value=>'ImageVaultUI '+String(value).split('.').at(-1);
  let uiSource='',apkVersion=bundledShell?(packagedVersion||({16:'1.0.0-alpha.16',17:'1.0.0-alpha.17',18:'1.0.1',19:'1.0.2'})[nativeCode]||''):'',updateBusy=false,resetUi=false,lastAuto=0,updateTimer,legacyStaged=false;
  const uiUpdateMessages={bundled:'ใช้หน้าจอที่ติดมากับ APK',cached:'ใช้ UI ที่บันทึกในเครื่อง',checking:'กำลังตรวจสอบและดาวน์โหลดเฉพาะไฟล์ UI ที่เปลี่ยน…',ready:'ดาวน์โหลด UI ใหม่แล้ว · ออกจากแอปและเปิดใหม่เพื่อใช้',unchanged:'UI ในเครื่องตรงกับเซิร์ฟเวอร์แล้ว',offline:'ไม่มีอินเทอร์เน็ต · ใช้หน้าจอเดิมได้',wifi:'เชื่อมต่ออินเทอร์เน็ตเพื่อตรวจอัปเดต',busy:'กำลังตรวจสอบอยู่ · จะลองใหม่อัตโนมัติ',throttled:'ตรวจสอบอัตโนมัติแล้ว',unavailable:'ยังรับ UI ใหม่ไม่ได้ · หน้าจอเดิมและข้อมูลออฟไลน์ยังอยู่',reset:'คืน UI จาก APK แล้ว · ออกจากแอปและเปิดใหม่'};
  const legacyUpdateKey='vault-ui-auto-'+nativeCode;
  function renderVersions(){
    const label=(bundledShell&&apkVersion?'เวอร์ชัน '+apkVersion+' · ':'')+displayUi(UI_VERSION);
    $('appVersionStatus').textContent=label;
    $('loginVersion').textContent=label;
    $('headerUiVersion').textContent='UI '+UI_VERSION.split('.').at(-1);
  }
  function legacyLast(){try{return Number(localStorage.getItem(legacyUpdateKey)||0)||0;}catch{return lastAuto;}}
  function markLegacy(time){try{localStorage.setItem(legacyUpdateKey,String(time));}catch{}}
  function requestUiUpdate(manual=false){
    if(!window.VaultUiUpdate||!bundledShell||resetUi&&!manual||updateBusy||document.hidden)return;
    if(!navigator.onLine){$('uiUpdateStatus').textContent=uiUpdateMessages.offline;return;}
    const now=Date.now(),legacy=nativeCode<17;
    if(!manual&&(now-lastAuto<60000||legacy&&now-legacyLast()<30*60*1000))return;
    lastAuto=now;if(legacy)markLegacy(now);
    resetUi=false;updateBusy=true;$('uiUpdateStatus').textContent=uiUpdateMessages.checking;
    // The native request has a five-minute deadline. Recover from a lost
    // bridge reply on a WebView that was paused or recreated.
    clearTimeout(updateTimer);updateTimer=setTimeout(()=>{updateBusy=false;$('uiUpdateStatus').textContent=uiUpdateMessages.unavailable;if(legacy)markLegacy(Date.now()-29*60*1000);},6*60*1000);
    try{window.VaultUiUpdate.postMessage(manual||legacy?'check':'auto');}catch{clearTimeout(updateTimer);updateBusy=false;$('uiUpdateStatus').textContent=uiUpdateMessages.unavailable;}
  }
  renderVersions();
  if(window.VaultUiUpdate&&bundledShell){
    hidden('uiUpdateGroup',false);
    window.VaultUiUpdate.onmessage=event=>{
      let info;try{info=JSON.parse(String(event.data));}catch{info={status:String(event.data)};}
      if(!info||typeof info.status!=='string')return;
      let status=info.status;
      if(nativeCode<17){
        if(status==='ready')legacyStaged=true;
        if(status==='reset')legacyStaged=false;
        if(status==='unchanged'&&legacyStaged)status='ready';
      }
      if(['bundled','cached'].includes(info.source))uiSource=info.source;
      else if(['bundled','cached'].includes(status))uiSource=status;
      if(typeof info.apkVersion==='string'&&/^[a-zA-Z0-9.-]{1,60}$/.test(info.apkVersion))apkVersion=info.apkVersion;
      renderVersions();
      if(status!=='checking'&&!['bundled','cached'].includes(status)){updateBusy=false;clearTimeout(updateTimer);}
      if(status!=='throttled'||$('uiUpdateStatus').textContent===uiUpdateMessages.checking)$('uiUpdateStatus').textContent=uiUpdateMessages[status]||uiUpdateMessages.unavailable;
      if(nativeCode<17&&['busy','unavailable','offline','wifi'].includes(status))markLegacy(Date.now()-29*60*1000);
      if(nativeCode<17&&status==='unchanged')$('uiUpdateStatus').textContent='UI ที่บันทึกไว้ตรงกับเซิร์ฟเวอร์ · ตรวจเวอร์ชันที่ใช้อยู่ด้านบนหลังเปิดแอปใหม่';
      if(info.pending===true){
        $('uiUpdatePending').textContent='อัปเดตที่ดาวน์โหลดแล้ว: '+(info.pendingVersion?displayUi(info.pendingVersion):'UI ใหม่')+' · เปิดแอปใหม่เพื่อใช้';
        hidden('uiUpdatePending',false);
      }else if(info.pending===false||status==='reset')hidden('uiUpdatePending',true);
    };
    $('uiUpdateCheck').onclick=()=>requestUiUpdate(true);
    $('uiUpdateReset').onclick=()=>{if(updateBusy)return;resetUi=true;window.VaultUiUpdate.postMessage('reset');};
    window.VaultUiUpdate.postMessage('status');
    // Alpha 16's manual bridge already supports mobile data. Use it
    // automatically once the compatible updated UI has been installed.
    window.vaultAutoCheckUi=()=>requestUiUpdate(false);
    window.addEventListener('load',window.vaultAutoCheckUi);
    window.addEventListener('online',window.vaultAutoCheckUi);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)window.vaultAutoCheckUi();});
    setInterval(window.vaultAutoCheckUi,60000);
  }
  function renderCompatibility(){
    renderVersions();
    let text,level='info';
    if(state.offlineOnly||!navigator.onLine)text='ออฟไลน์ · เปิดไฟล์ที่บันทึกแล้วได้ เชื่อมต่อเพื่อตรวจเซิร์ฟเวอร์';
    else if(!serverCapabilities)text='กำลังตรวจว่าเซิร์ฟเวอร์รองรับดาวน์โหลดเบื้องหลังหรือไม่…';
    else if(serverCapabilities.backgroundDownloads===true){
      text='เซิร์ฟเวอร์รองรับดาวน์โหลดเบื้องหลัง'+(serverCapabilities.version?' · '+serverCapabilities.version:'');
      if(!window.VaultDownload)text+=' · ใช้ APK alpha.13 ขึ้นไปเพื่อทำต่อเมื่อคลังล็อก';
      level='ready';
    }else if(serverCapabilities.backgroundDownloads===false){
      text='เซิร์ฟเวอร์ยังไม่รองรับดาวน์โหลดเบื้องหลัง · ต้องอัปเดตเซิร์ฟเวอร์ก่อนจึงจะทำต่อเมื่อล็อกแอปได้ ระหว่างนี้เก็บออฟไลน์ขณะเปิดคลังได้';level='warning';
    }else{text='ยังตรวจสอบเซิร์ฟเวอร์ไม่ได้ · '+(serverCapabilities.error||'ลองเชื่อมต่อใหม่')+' · ยังไม่ยืนยันว่าดาวน์โหลดเบื้องหลังพร้อมใช้งาน';level='warning';}
    $('serverCompatibilityStatus').textContent=text;$('serverCompatibilityStatus').dataset.state=level;$('serverCompatibilityStatus').dataset.ready=String(level==='ready');hidden('serverCompatibilityStatus',false);
    $('serverUpdateText').textContent=text;hidden('serverUpdateNotice',!state.signedIn||state.offlineOnly||!navigator.onLine||level!=='warning');
    const supported=window.VaultDownload&&serverCapabilities?.backgroundDownloads===true;
    $('backgroundDownloadHint').textContent=supported?'Android ทำคิวต่อเมื่อออกจากแอปหรือดับหน้าจอ โดยคลังยังล็อก · ระบบอาจพักหรือหยุดงานได้':window.VaultDownload?'ต้องอัปเดตเซิร์ฟเวอร์ให้รองรับก่อน · ขณะนี้ดาวน์โหลดได้เมื่อเปิดคลังไว้':'ใช้ APK alpha.13 ขึ้นไปเพื่อดาวน์โหลดต่อเมื่อคลังล็อก';
  }
  async function checkCapabilities(force=false){
    if(state.offlineOnly||!navigator.onLine||!state.signedIn){renderCompatibility();return serverCapabilities;}
    const age=performance.now()-capabilityCheckedAt;
    if(!force&&serverCapabilities&&age<(serverCapabilities.backgroundDownloads===null?10000:60000))return serverCapabilities;
    if(capabilityJob)return capabilityJob;
    const epoch=state.epoch;
    const task=(async()=>{
      let next;
      const request=async(path,options={})=>{const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),5000);try{const res=await fetch(path,{cache:'no-store',credentials:'same-origin',...options,signal:ctrl.signal});return {status:res.status,ok:res.ok,data:await res.json().catch(()=>null)};}finally{clearTimeout(timer);}};
      try{
        const res=await request('/api/capabilities');
        if(res.ok&&typeof res.data?.features?.backgroundDownloads==='boolean')next={backgroundDownloads:res.data.features.backgroundDownloads,version:String(res.data.version||'').slice(0,80)};
        else if(res.status===404||res.status===405){
          // Alpha.13 predates /capabilities. An empty batch cannot create tickets
          // or write files, but its exact validation response identifies support.
          const probe=await request('/api/download-tickets',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ids:[]})});
          if(probe.status===400&&probe.data?.error==='Invalid IDs')next={backgroundDownloads:true,version:'รองรับคิว alpha.13'};
          else if(probe.status===404||probe.status===405)next={backgroundDownloads:false};
          else next={backgroundDownloads:null,error:probe.status===401?'กรุณาเข้าสู่ระบบใหม่':'ตรวจรูปแบบเซิร์ฟเวอร์ไม่ได้'};
        }else next={backgroundDownloads:null,error:res.status===401?'กรุณาเข้าสู่ระบบใหม่':'เซิร์ฟเวอร์ตอบกลับไม่สมบูรณ์'};
      }catch{next={backgroundDownloads:null,error:'การเชื่อมต่อขัดข้องหรือใช้เวลานานเกินไป'};}
      if(epoch===state.epoch&&state.signedIn){serverCapabilities=next;capabilityCheckedAt=performance.now();renderCompatibility();}
      return epoch===state.epoch?next:null;
    })();
    capabilityJob=task;try{return await task;}finally{if(capabilityJob===task)capabilityJob=null;}
  }
  async function canStartNativeDownload(){return !!window.VaultDownload&&prefs.nativeBackground&&(await checkCapabilities())?.backgroundDownloads===true;}
  function selectOptions(el,all,selected){
    el.replaceChildren();if(all)el.add(new Option('ไม่ระบุอัลบั้ม',''));
    for(const a of state.albums)el.add(new Option(a.name,a.id));
    if([...el.options].some(o=>o.value===selected))el.value=selected;
  }
  function drawAlbums(){
    const all={id:'',name:'สื่อทั้งหมด'},onDevice={id:localAlbum,name:'ไฟล์ในเครื่อง'};
    const albums=state.offlineOnly?[onDevice]:[all,...state.albums,onDevice];
    const buttons=albums.map(album=>{
      const button=document.createElement('button');
      button.type='button';
      button.dataset.album=album.id;
      button.title=album.name;
      button.setAttribute('aria-pressed',String(album.id===state.album));
      const icon=album.id===localAlbum?'i-device':album.id?'i-folder':'i-library';
      button.innerHTML='<svg aria-hidden="true"><use href="#'+icon+'"/></svg><span></span>';
      button.lastElementChild.textContent=album.name;
      return button;
    });
    $('albums').replaceChildren(...buttons);
    $('collectionTitle').textContent=localView()?onDevice.name:albums.find(a=>a.id===state.album)?.name||all.name;
    networkUI();
  }
  $('albums').onclick=event=>{
    const button=event.target.closest('button[data-album]');
    if(!button)return;
    if(state.album!==button.dataset.album){
      exitSelection();state.album=button.dataset.album;
      drawAlbums();
      void load(true);
    }
    if(wideRail.matches)$('albums').querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    else{
      $('albumPicker').open=false;
      $('albumPicker').querySelector('summary').focus({preventScroll:true});
    }
  };
  async function loadAlbums(){
    const epoch=state.epoch;let cursor=null,items=[];
    do{const data=await api('/api/albums'+(cursor?'?cursor='+encodeURIComponent(cursor):''));items.push(...(data.items||[]));cursor=data.cursor;}while(cursor);
    if(!state.signedIn||epoch!==state.epoch)return;
    state.albums=items.sort((a,b)=>a.name.localeCompare(b.name,'th'));if(state.album&&state.album!==localAlbum&&!items.some(a=>a.id===state.album))state.album='';drawAlbums();
  }
  const shown=()=>state.items;
  const cardDate=new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',year:'2-digit'});
  function mediaCard(item){
    const key=item.coverVersion||gallery.key(item),cached=covers.get(key);
    const id=esc(item.id),name=esc(item.name),isVideo=video(item);
    const src=cached?' src="'+esc(cached)+'"':'';
    const preview=isVideo
      ? '<span class="video-tile" data-video-cover="'+id+'" data-cover-key="'+esc(key)+'" data-mime="'+esc(item.mime)+'">'+(cached?'<img class="video-cover" alt=""'+src+'>':'')+'</span><span class="video-label"><svg aria-hidden="true"><use href="#i-play"/></svg>วิดีโอ</span>'
      : '<img loading="lazy" decoding="async" data-cloud-thumb="'+id+'" data-cover-key="'+esc(key)+'"'+src+' alt="">';
    const ready='<span class="offline-badge" data-offline-status data-ready="'+localIds.has(item.id)+'" role="img" aria-label="พร้อมออฟไลน์">✓</span>';
    const date=new Date(item.createdAt);
    const when=item.createdAt&&Number.isFinite(date.getTime())?' · '+cardDate.format(date):'';
    return '<button type="button" class="photo'+(isVideo?' video':'')+'" data-view="'+id+'" aria-label="'+(isVideo?'เล่น ':'เปิด ')+name+'" title="'+name+'">'+
      '<span class="photo-preview">'+preview+ready+'</span><span class="photo-caption"><span class="photo-name">'+name+
      '</span><span class="photo-meta">'+fmtBytes(item.sizeBytes)+when+'</span></span></button>';
  }
  let gridScope=null;
  const collectionScope=()=>JSON.stringify([state.album,localView()]);
  function draw(){
    const grid=$('grid'),scope=localView()?'local':'cloud',old=new Map([...grid.children].map(el=>[el.dataset.view,el]));
    let next=grid.firstElementChild;
    for(const item of shown()){
      const key=item.coverVersion||gallery.key(item);
      let card=old.get(item.id);
      // Preserve decoded media, in-flight requests, focus, and scroll whenever the
      // media identity and privacy scope are unchanged. Update metadata in place.
      if(card&&(card.dataset.mediaKey!==key||card.dataset.thumbScope!==scope)){
        if(next===card)next=card.nextElementSibling;
        card.remove();card=null;
      }
      if(!card){
        const template=document.createElement('template');template.innerHTML=mediaCard(item);
        card=template.content.firstElementChild;card.dataset.mediaKey=key;card.dataset.thumbScope=scope;
      }else{
        const name=item.name||'',date=new Date(item.createdAt);
        const meta=fmtBytes(item.sizeBytes)+(item.createdAt&&Number.isFinite(date.getTime())?' · '+cardDate.format(date):'');
        const n=card.querySelector('.photo-name'),m=card.querySelector('.photo-meta');
        if(n.textContent!==name)n.textContent=name;
        if(m.textContent!==meta)m.textContent=meta;
        card.title=name;card.setAttribute('aria-label',(video(item)?'เล่น ':'เปิด ')+name);
        card.querySelector('[data-offline-status]').dataset.ready=String(localIds.has(item.id));
      }
      old.delete(item.id);
      if(card!==next)grid.insertBefore(card,next);
      next=card.nextElementSibling;
    }
    for(const card of old.values())card.remove();
    gridScope=collectionScope();refreshSelection();
    const filtered=Boolean(state.query.trim()||typeMode!=='all'||onlyReady);
    const empty=!state.loading&&!state.items.length&&$('status').classList.contains('hidden');
    hidden('empty',!empty);
    if(empty){
      $('emptyTitle').textContent=filtered?'ไม่พบไฟล์ที่ตรงกัน':localView()?'ยังไม่มีไฟล์ในเครื่อง':state.album?'อัลบั้มนี้ยังว่างอยู่':'คลังนี้ยังว่างอยู่';
      $('emptyText').textContent=filtered?'ลองเปลี่ยนคำค้นหาหรือล้างตัวกรอง':localView()?'เลือกโหลดออฟไลน์จากหน้าคลังเมื่อเชื่อมต่ออินเทอร์เน็ต':state.album?'เพิ่มไฟล์จากคลัง หรืออัปโหลดไฟล์เข้าอัลบั้มนี้':'อัปโหลดภาพหรือวิดีโอแรกของคุณ';
      hidden('emptyUpload',filtered||localView()||!navigator.onLine);
      hidden('clearFilters',!filtered);
    }
    mountCloudThumbs();mountVideoCovers();offlineSummary();
    hidden('more',!state.cursor);$('more').disabled=state.loading;
  }
  async function photoCover(id,key){
    const cached=covers.get(key);if(cached)return cached;if(thumbJobs.has(key))return thumbJobs.get(key);
    const epoch=state.epoch,controller=new AbortController();thumbAbort.add(controller);
    const job=(async()=>{
      let url='',bitmap;
      try{
        const item=state.items.find(x=>x.id===id)||catalog?.map.get(id);
        const valid=()=>epoch===state.epoch&&state.signedIn&&!controller.signal.aborted;
        // Check the private manual cover before an older generated disk thumbnail.
        if(!localView()&&navigator.onLine){
          try{
            const response=await fetch(imgURL(id)+'/cover',{cache:'no-store',credentials:'same-origin',signal:controller.signal});
            if(response.ok){
              const custom=await response.blob();
              if(custom.type==='image/webp'&&custom.size<=256*1024){
                const data=await coverDataURL(custom);
                if(!valid())throw Error('Locked');
                const newer=covers.get(key);if(newer)return newer;
                covers.put(key,data);rememberCover(item,key,data);return data;
              }
            }
          }catch{}
        }
        if(!valid())throw Error('Locked');
        const disk=await savedCover(id,key);if(!valid())throw Error('Locked');
        const newer=covers.get(key);if(newer)return newer;
        if(disk){covers.put(key,disk);return disk;}let blob;if(localIds.has(id))blob=await local.blob(id,item.mime);else{if(localView())throw Error('ไม่มีภาพปกในเครื่อง');const response=await fetch(imgURL(id)+'/file',{cache:'no-store',credentials:'same-origin',signal:controller.signal});if(!response.ok)throw Error('โหลดภาพไม่สำเร็จ');blob=await response.blob();}if(epoch!==state.epoch||!state.signedIn)throw Error('Locked');
        if(typeof createImageBitmap==='function')try{bitmap=await createImageBitmap(blob);}catch{}
        if(!bitmap){url=URL.createObjectURL(blob);bitmap=new Image();bitmap.src=url;await bitmap.decode();}
        const width=bitmap.width,height=bitmap.height,scale=Math.min(1,384/Math.max(width,height));
        const c=document.createElement('canvas');c.width=Math.max(1,Math.round(width*scale));c.height=Math.max(1,Math.round(height*scale));
        c.getContext('2d').drawImage(bitmap,0,0,c.width,c.height);
        const data=c.toDataURL('image/webp',0.78);
        if(epoch!==state.epoch||!state.signedIn)throw Error('Locked');
        const newerCover=covers.get(key);if(newerCover)return newerCover;
        covers.put(key,data);rememberCover(item,key,data);return data;
      }finally{if(url)URL.revokeObjectURL(url);bitmap?.close?.();thumbAbort.delete(controller);}
    })();
    thumbJobs.set(key,job);try{return await job;}finally{if(thumbJobs.get(key)===job)thumbJobs.delete(key);}
  }
  let cloudQueue=[],cloudActive=0;
  const pendingPhotos=new WeakSet(),pendingVideos=new WeakSet();
  function pumpPhotos(){
    while(!previewsPaused()&&cloudActive<photoConcurrency()&&cloudQueue.length){
      const img=cloudQueue.shift();
      if(!img.isConnected||!state.signedIn||img.hasAttribute('src')){pendingPhotos.delete(img);continue;}
      cloudActive++;const epoch=state.epoch;
      photoCover(img.dataset.cloudThumb,img.dataset.coverKey).then(data=>{if(epoch===state.epoch&&img.isConnected&&state.signedIn)img.src=data;}).catch(()=>{if(epoch===state.epoch&&img.isConnected&&state.signedIn&&!localView())img.src=imgURL(img.dataset.cloudThumb)+'/file';}).finally(()=>{pendingPhotos.delete(img);cloudActive--;pumpPhotos();});
    }
  }
  function mountCloudThumbs(){
    cloudObserver?.disconnect();
    const pending=[...$('grid').querySelectorAll('[data-cloud-thumb]')].filter(el=>!el.hasAttribute('src')&&!pendingPhotos.has(el));
    const enqueue=el=>{if(!el.isConnected||el.hasAttribute('src')||pendingPhotos.has(el))return;pendingPhotos.add(el);cloudQueue.push(el);};
    if(!('IntersectionObserver' in window)){pending.forEach(enqueue);pumpPhotos();return;}
    cloudObserver=new IntersectionObserver(entries=>{for(const entry of entries){if(entry.isIntersecting){cloudObserver.unobserve(entry.target);enqueue(entry.target);}}pumpPhotos();},{rootMargin:'120px'});
    for(const el of pending)cloudObserver.observe(el);
  }
  // Decode only visible cards, one at a time; no persistent private poster cache.
  function mountVideoCovers(){
    videoObserver?.disconnect();
    const enqueue=el=>{if(!el.isConnected||el.querySelector('.video-cover')||pendingVideos.has(el))return;pendingVideos.add(el);previewQueue.push(el);};
    const tiles=[...$('grid').querySelectorAll('[data-video-cover]')].filter(el=>!el.querySelector('.video-cover')&&!pendingVideos.has(el));
    if(!('IntersectionObserver' in window)){tiles.forEach(enqueue);void pumpCovers();return;}
    videoObserver=new IntersectionObserver(entries=>{for(const e of entries){if(e.isIntersecting){videoObserver.unobserve(e.target);enqueue(e.target);}}void pumpCovers();},{rootMargin:'80px'});
    tiles.forEach(el=>videoObserver.observe(el));
  }
  async function pumpCovers(){
    if(previewBusy||previewsPaused())return;previewBusy=true;
    try{while(previewQueue.length&&!previewsPaused()){
      const el=previewQueue.shift(),epoch=previewEpoch,session=state.epoch;
      const valid=()=>epoch===previewEpoch&&session===state.epoch&&state.signedIn&&!previewsPaused()&&el.isConnected&&!el.querySelector('.video-cover');
      try{
      if(!valid())continue;
      let cached=covers.get(el.dataset.coverKey);
      if(!cached&&!localView()&&navigator.onLine){
        try{
          const response=await fetch(imgURL(el.dataset.videoCover)+'/cover',{cache:'no-store',credentials:'same-origin'});
          if(response.ok){
            const blob=await response.blob();
            if(blob.type==='image/webp'&&blob.size<=256*1024){
              cached=await new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>resolve(null);reader.readAsDataURL(blob);});
              if(cached&&valid()){covers.put(el.dataset.coverKey,cached);rememberCover(state.items.find(x=>x.id===el.dataset.videoCover),el.dataset.coverKey,cached);}
            }
          }
        }catch{}
      }
      if(!cached)cached=await savedCover(el.dataset.videoCover,el.dataset.coverKey);
      if(!valid())continue;
      if(cached){covers.put(el.dataset.coverKey,cached);const img=new Image();img.className='video-cover';img.alt='';img.src=cached;el.prepend(img);continue;}
      let blobURL='',v,timer;
      try{
        let url=imgURL(el.dataset.videoCover)+'/file';
        if(localIds.has(el.dataset.videoCover)){const b=await local.blob(el.dataset.videoCover,el.dataset.mime);if(!valid())continue;url=blobURL=URL.createObjectURL(b);}else if(localView())continue;
        if(!valid())continue;
        v=document.createElement('video');v.muted=true;v.playsInline=true;v.preload='auto';
        await new Promise(resolve=>{
          let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(timer);resolve();};previewStop=finish;timer=setTimeout(finish,8000);
          v.onerror=finish;v.onloadeddata=()=>{if(v.currentTime===0&&Number.isFinite(v.duration)&&v.duration>0.3){try{v.currentTime=Math.min(1,v.duration/3);}catch{finish();}}else finish();};v.onseeked=finish;v.src=url;
        });
        if(!valid()||v.readyState<2||!v.videoWidth)continue;
        const c=document.createElement('canvas'),scale=Math.min(1,320/Math.max(v.videoWidth,v.videoHeight));c.width=Math.max(1,Math.round(v.videoWidth*scale));c.height=Math.max(1,Math.round(v.videoHeight*scale));c.getContext('2d').drawImage(v,0,0,c.width,c.height);c.className='video-cover';c.setAttribute('aria-hidden','true');if(session===state.epoch){const data=c.toDataURL('image/webp',0.78);covers.put(el.dataset.coverKey,data);rememberCover(state.items.find(x=>x.id===el.dataset.videoCover),el.dataset.coverKey,data);}el.prepend(c);
      }catch{}finally{clearTimeout(timer);previewStop=null;if(v){v.onloadeddata=null;v.onseeked=null;v.onerror=null;v.removeAttribute('src');v.load();}if(blobURL)URL.revokeObjectURL(blobURL);}
      }finally{pendingVideos.delete(el);}
    }}finally{previewBusy=false;}
  }
  async function load(reset=false){
    if(!state.signedIn||(state.loading&&!reset))return;
    if(!reset){visibleCount+=60;renderCollection();return;}
    const gen=++state.generation,album=state.album,sameScope=gridScope===collectionScope();if(!sameScope)visibleCount=60;state.loading=true;
    if(localView()){collection=offlineCollection();state.loading=false;message('status');renderCollection();return;}
    if(catalog&&(!album||memberCache.has(album))){updateCollection(catalog,album,memberCache.get(album));state.loading=false;message('status');renderCollection();void reconcileAndAuto();return;}
    if(!sameScope){collection=[];renderCollection();}message('status','กำลังโหลดรายการไฟล์…');
    try{
      const [cat,ids]=await Promise.all([ensureCatalog(),album?ensureMembers(album):Promise.resolve(null)]);
      if(gen!==state.generation)return;
      updateCollection(cat,album,ids);message('status');
    }catch(e){if(gen===state.generation)message('status',e.message);}
    finally{if(gen===state.generation){state.loading=false;renderCollection();void reconcileAndAuto();}}
  }
  async function enter(offline=false){state.signedIn=true;state.offlineOnly=offline;state.onlineSession=!offline;if(offline)state.album=localAlbum;hidden('loginView',true);hidden('appView',false);renderCompatibility();if(!offline)void checkCapabilities(true);try{await readLocal();if(window.VaultDownload&&local.ready())await syncNativePolicy().catch(()=>{});else if(!offline)void syncNativePolicy().catch(()=>{});if(!offline)await loadAlbums();else drawAlbums();await load(true);if(!offline)await loadStorage();if(window.VaultDownload&&local.ready())void nativePump();if(!offline)void announceDraft();}catch(e){if(state.signedIn)message('status',e.message);}}
  $('loginForm').onsubmit=async e=>{
    e.preventDefault();$('loginButton').disabled=true;message('loginError');const password=$('password').value,g=state.epoch;
    try{
      let response;
      if(navigator.onLine)try{response=await fetch('/api/login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({password})});}catch(e){if(!(e instanceof TypeError))throw e;}
      if(g!==state.epoch)return;
      if(response){const data=await response.json().catch(()=>({}));if(!response.ok)throw Error(data.error||'เข้าสู่ระบบไม่สำเร็จ');try{await local.unlock(password,true);}catch(e){$('offlineLoginNote').textContent=e.message;}if(g!==state.epoch)return;if(standalone()&&document.hidden){local.lock();return;}await enter(false);if(!local.ready())toast('ออนไลน์ได้ แต่คลังออฟไลน์ยังล็อกอยู่');}
      else{await local.unlock(password,false);if(g!==state.epoch)return;if(standalone()&&document.hidden){local.lock();return;}await enter(true);}
    }catch(e){if(g===state.epoch)message('loginError',e.message);}
    finally{$('password').value='';$('loginButton').disabled=false;}
  };
  function lockApp(){if(!state.signedIn&&!$('loginButton').disabled)return;const online=!state.offlineOnly&&navigator.onLine;resetSession();if(online)fetch('/api/logout',{method:'POST',credentials:'same-origin',keepalive:true,cache:'no-store'}).catch(()=>{});}
  $('logout').onclick=lockApp;$('reconnect').onclick=lockApp;
  $('refresh').onclick=async()=>{closeMenus();try{if(localView()){await readLocal();await load(true);}else{invalidateGallery();await loadAlbums();await load(true);await loadStorage();}}catch(e){if(state.signedIn)toast(e.message);}};
  $('clearLocal').onclick=()=>action({title:'ล้างคลังออฟไลน์ในเครื่อง?',text:'ลบสำเนาในอุปกรณ์นี้เท่านั้น ไม่ลบไฟล์บนคลาวด์',button:'ล้างข้อมูล',danger:true,run:async()=>{if(window.VaultDownload)await downloadNativeCall({op:'clear'});await local.clear();$('offlineLoginNote').textContent='ล้างแล้ว กรุณาเข้าสู่ระบบออนไลน์อีกครั้ง';}});
  $('more').onclick=()=>load();$('search').oninput=()=>{state.query=$('search').value;visibleCount=60;renderCollection();};
  const sortLabels={newest:'ใหม่สุด',oldest:'เก่าสุด','name-asc':'ชื่อ ↑','name-desc':'ชื่อ ↓','size-desc':'ใหญ่สุด','size-asc':'เล็กสุด',type:'ประเภท',archived:'อัปล่าสุด'};
  function applySort(value){sortMode=value;$('gallerySort').value=value;$('sortShort').textContent=sortLabels[value]||sortLabels.newest;visibleCount=60;renderCollection();}
  function applyType(value){typeMode=value;$('galleryType').value=value;for(const b of document.querySelectorAll('[data-gallery-type]'))b.setAttribute('aria-pressed',String(b.dataset.galleryType===value));visibleCount=60;renderCollection();}
  $('clearFilters').onclick=()=>{
    state.query='';$('search').value='';
    onlyReady=false;$('onlyReady').checked=false;
    applyType('all');
    document.querySelector('[data-gallery-type="all"]').focus({preventScroll:true});
  };
  for(const b of document.querySelectorAll('[data-gallery-type]'))b.onclick=()=>applyType(b.dataset.galleryType);
  $('gallerySort').onchange=()=>applySort($('gallerySort').value);$('galleryType').onchange=()=>applyType($('galleryType').value);$('onlyReady').onchange=()=>{onlyReady=$('onlyReady').checked;visibleCount=60;renderCollection();};$('openSort').onclick=()=>{const root=$('sortOptions');root.replaceChildren();for(const option of $('gallerySort').options){const b=document.createElement('button');b.type='button';b.textContent=option.textContent;b.setAttribute('aria-pressed',String(option.value===sortMode));b.onclick=()=>{applySort(option.value);closeDialog('sortDialog');};root.append(b);}openDialog('sortDialog');};
  function action({title,text='',name,button='บันทึก',danger=false,run,max=80,label='ชื่ออัลบั้ม'}){
    $('actionInput').maxLength=max;$('actionLabel').textContent=label;
    state.action=run;$('actionTitle').textContent=title;$('actionText').textContent=text;hidden('actionText',!text);hidden('actionField',name===undefined);$('actionInput').required=name!==undefined;$('actionInput').value=name??'';$('actionSubmit').textContent=button;$('actionSubmit').classList.toggle('danger',danger);message('actionError');openDialog('actionDialog');if(name!==undefined)$('actionInput').focus();
  }
  $('actionForm').onsubmit=async e=>{
    e.preventDefault();if(!state.action||$('actionDialog').dataset.busy==='1')return;
    const run=state.action,epoch=state.epoch;lockDialog('actionDialog',true);$('actionSubmit').disabled=true;message('actionError');
    try{await run($('actionInput').value.trim());if(epoch===state.epoch)closeDialog('actionDialog');}catch(e){if(epoch===state.epoch)message('actionError',e.message);}finally{lockDialog('actionDialog',false);$('actionSubmit').disabled=false;}
  };
  function createAlbum(){action({title:'สร้างอัลบั้ม',text:'ตั้งชื่อเพื่อจัดภาพเป็นหมวดหมู่',name:'',button:'สร้าง',run:async name=>{if(!name)throw Error('กรุณาตั้งชื่ออัลบั้ม');const a=await api('/api/albums',{method:'POST',body:JSON.stringify({name})});state.album=a.id;await loadAlbums();await load(true);toast('สร้างอัลบั้มแล้ว');}});}
  $('newAlbum').onclick=createAlbum;$('quickAlbum').onclick=createAlbum;
  $('renameAlbum').onclick=()=>{const a=state.albums.find(x=>x.id===state.album);if(!a)return;action({title:'เปลี่ยนชื่ออัลบั้ม',name:a.name,run:async name=>{if(!name)throw Error('กรุณาตั้งชื่ออัลบั้ม');await api(albumURL(a.id),{method:'PATCH',body:JSON.stringify({name})});await loadAlbums();toast('เปลี่ยนชื่อแล้ว');}});};
  $('deleteAlbum').onclick=()=>{const id=state.album;if(!id)return;action({title:'ลบอัลบั้มนี้?',text:'ภาพต้นฉบับยังอยู่ในภาพทั้งหมด การลบจะนำออกเฉพาะอัลบั้ม',button:'ลบอัลบั้ม',danger:true,run:async()=>{await api(albumURL(id),{method:'DELETE'});state.album='';await loadAlbums();await load(true);toast('ลบอัลบั้มแล้ว');}});};
  function resetUploadLive(){hidden('uploadLive',true);$('uploadProgress').value=0;$('uploadPercent').textContent='0%';$('uploadCurrent').textContent='';$('uploadMetrics').textContent='';$('uploadFilePercent').textContent='';$('uploadPhase').textContent='';}
  function setFiles(files){
    state.files=[...files];const count=state.files.length;
    $('fileSummary').textContent=count?count+' ไฟล์ · '+fmtBytes(state.files.reduce((n,f)=>n+f.size,0)):'ยังไม่ได้เลือกไฟล์';
    $('fileSummary').title=count?state.files.map(f=>f.name).join('\n'):'';
    $('uploadButton').disabled=!count||state.uploading;$('backgroundUpload').disabled=!count||state.uploading||!window.VaultUpload;
  }
  let draftTail=Promise.resolve();
  function draftRequest(op,extra={}){
    if(!window.VaultDraft)return Promise.resolve(null);
    const epoch=state.epoch;
    const task=draftTail.then(()=>state.signedIn&&epoch===state.epoch?nativeRequest(window.VaultDraft,{op,...extra},5000):null);
    draftTail=task.catch(()=>{});return task;
  }
  async function announceDraft(){
    const epoch=state.epoch;try{const d=await draftRequest('status');if(epoch===state.epoch&&state.signedIn&&d?.count&&!d.busy)toast('พบรายการอัปโหลด '+d.count+' ไฟล์ · เปิดอัปโหลดเพื่อกู้คืน');}catch{}
  }
  window.vaultRestoreUploadAlbum=album=>{
    if(!state.signedIn||!$('uploadPanel').open)return;
    const el=$('uploadAlbum');
    if([...el.options].some(o=>o.value===album)){el.value=album;syncChoice(el);}
    else{el.value='';syncChoice(el);toast('ไม่พบอัลบั้มเดิม · กรุณาเลือกอัลบั้มปลายทาง');}
  };
  async function refreshDraft(applyAlbum=false){
    const epoch=state.epoch,initial=$('uploadAlbum').value;
    try{
      const d=await draftRequest('status');
      if(epoch!==state.epoch||!state.signedIn||!$('uploadPanel').open)return;
      hidden('uploadRecovery',!d?.count);if(!d?.count)return;
      $('uploadRecoveryText').textContent=d.busy?'กำลังอัปโหลดชุดเดิม · รอคิวเสร็จ':d.active&&state.files.length?'บันทึกรายการไว้แล้ว '+d.count+' ไฟล์':'พบรายการ '+d.count+' ไฟล์ · แตะเลือกไฟล์ แล้วกดกู้คืน';
      $('discardDraft').disabled=!!d.busy||state.uploading;
      if(applyAlbum&&!d.busy&&!state.files.length&&$('uploadAlbum').value===initial)window.vaultRestoreUploadAlbum(d.album||'');
    }catch(e){if(epoch===state.epoch&&$('uploadPanel').open){hidden('uploadRecovery',false);$('uploadRecoveryText').textContent='ตรวจรายการกู้คืนไม่สำเร็จ · '+e.message;$('discardDraft').disabled=true;}}
  }
  $('discardDraft').onclick=async()=>{
    if(state.uploading||!window.VaultDraft)return;
    if(!await askConfirm('ล้างรายการที่บันทึกไว้? ไม่ลบไฟล์ต้นฉบับหรือไฟล์บนคลาวด์','ล้างรายการ',true))return;
    try{await draftRequest('discard');$('files').value='';setFiles([]);await refreshDraft();}catch(e){message('uploadStatus',e.message);}
  };
  $('uploadAlbum').addEventListener('change',()=>{if(state.files.length)void draftRequest('album',{album:$('uploadAlbum').value}).catch(e=>message('uploadStatus',e.message));});
  function openUpload(){if(state.offlineOnly||!navigator.onLine)return;if(!state.uploading){$('files').value='';setFiles([]);selectOptions($('uploadAlbum'),true,state.album);resetUploadLive();message('uploadStatus');$('uploadHelp').open=false;hidden('uploadRecovery',true);}openDialog('uploadPanel');previewStop?.();void refreshDraft(true);}
  $('uploadPanel').addEventListener('close',()=>{if(state.signedIn&&!document.hidden){mountVideoCovers();void pumpCovers();pumpPhotos();}});
  $('toggleUpload').onclick=openUpload;$('emptyUpload').onclick=openUpload;$('files').onchange=()=>{resetUploadLive();message('uploadStatus');setFiles($('files').files);void refreshDraft();};
  function paintUpload({file,index,count,confirmed,loaded=0,total,speed=0,phase='กำลังอัปโหลด',complete=false}){
    const bytes=Math.min(total,confirmed+Math.max(0,loaded)),pct=complete?100:Math.min(99,Math.floor(total?bytes*100/total:0));
    $('uploadProgress').max=100;$('uploadProgress').value=pct;$('uploadPercent').textContent=pct+'%';
    $('uploadCurrent').textContent=file?.name||'';$('uploadFilePercent').textContent=file?Math.min(100,Math.floor(Math.max(0,loaded)*100/Math.max(1,file.size)))+'%':'';
    $('uploadMetrics').textContent=fmtBytes(bytes)+' / '+fmtBytes(total)+(speed>0?' · '+fmtBytes(speed)+'/s':'');
    $('uploadPhase').textContent=phase+' · '+Math.min(index,count)+' / '+count+' ไฟล์';hidden('uploadLive',false);
  }
  // Browser upload events report transmitted bytes; final completion requires a server acknowledgement.
  const activeUploadRequests=new Set();
  window.addEventListener('vault-locked',()=>{for(const xhr of activeUploadRequests)xhr.abort();activeUploadRequests.clear();resetUploadLive();});
  function uploadBody(path,body,headers,epoch,onProgress,{ticket=false}={}){
    return new Promise((resolve,reject)=>{
      if(epoch!==state.epoch||!state.signedIn||state.offlineOnly){reject(Error('แอปถูกล็อกแล้ว'));return;}
      const xhr=new XMLHttpRequest();let last=performance.now(),lastBytes=0,speed=0;
      const cleanup=()=>activeUploadRequests.delete(xhr);
      xhr.open('POST',path,true);xhr.setRequestHeader('cache-control','no-store');
      for(const [key,value] of Object.entries(headers))xhr.setRequestHeader(key,value);
      const report=(loaded,phase)=>{
        if(epoch!==state.epoch||!state.signedIn)return;
        const now=performance.now(),elapsed=now-last;
        if(elapsed>=200){const sample=Math.max(0,loaded-lastBytes)*1000/elapsed;speed=speed?speed*.65+sample*.35:sample;last=now;lastBytes=loaded;}
        onProgress(Math.min(body.size,loaded),phase==='กำลังบันทึก'?0:speed,phase);
      };
      xhr.upload.onprogress=e=>report(e.loaded,'กำลังอัปโหลด');xhr.upload.onload=()=>report(body.size,'กำลังบันทึก');
      xhr.onload=()=>{
        cleanup();if(epoch!==state.epoch){reject(Error('เซสชันเปลี่ยนแล้ว'));return;}
        let result;try{result=JSON.parse(xhr.responseText);}catch{result={};}
        if(xhr.status===401&&!ticket){resetSession();reject(Error(result.error||'กรุณาเข้าสู่ระบบ'));return;}
        if(xhr.status<200||xhr.status>=300){const e=Error(result.error||'HTTP '+xhr.status);e.status=xhr.status;reject(e);return;}
        if(!ticket)applyGalleryMutation(path,'POST',result);resolve(result);
      };
      xhr.onerror=()=>{cleanup();reject(Error('การเชื่อมต่อขัดข้อง'));};
      xhr.onabort=()=>{cleanup();reject(Error('หยุดอัปโหลดแล้ว'));};
      activeUploadRequests.add(xhr);try{xhr.send(body);}catch(e){cleanup();reject(e);}
    });
  }
  function nativeRequest(channel,data,timeout=15000){return new Promise((resolve,reject)=>{if(!channel){reject(Error('แอปรุ่นนี้ไม่รองรับคำสั่ง'));return;}let timer;const done=()=>{clearTimeout(timer);channel.onmessage=null;};timer=setTimeout(()=>{done();reject(Error('ระบบ Android ไม่ตอบสนอง กรุณาลองใหม่'));},timeout);channel.onmessage=e=>{done();try{const r=JSON.parse(e.data);r.ok?resolve(r):reject(Error(r.error||'ดำเนินการไม่สำเร็จ'));}catch(err){reject(err);}};try{channel.postMessage(JSON.stringify(data));}catch(e){done();reject(e);}});}
  hidden('backgroundUpload',!window.VaultUpload);hidden('backgroundHint',!window.VaultUpload);hidden('uploadQueue',!window.VaultUpload);hidden('uploadQueueMenu',!window.VaultUpload);
  let queuePending=0,queueTail=Promise.resolve(),queueTimer=null;
  function refreshQueue(command={queueOp:'status'}){
    if(!$('uploadQueueDialog').open||(command.queueOp==='status'&&queuePending))return Promise.resolve();
    const epoch=state.epoch;queuePending++;
    const task=queueTail.then(async()=>{
    if(epoch!==state.epoch||!$('uploadQueueDialog').open)return;
    try{
      const result=await nativeRequest(window.VaultUpload,command,5000);
      if(epoch!==state.epoch||!$('uploadQueueDialog').open)return;
      if(!Array.isArray(result.jobs))throw Error('กรุณาอัปเดต Android เป็น alpha.15 เพื่อใช้คิวในแอป');
      message('queueError');
      const finished=result.jobs.filter(j=>j.status==='บันทึกแล้ว'||String(j.status).startsWith('ข้าม')).length;
      const speed=result.jobs.reduce((n,j)=>n+Math.max(0,Number(j.speed)||0),0);
      $('queueNetwork').textContent=(result.wifi?'Wi-Fi':'เน็ตมือถือ')+(speed?' · '+speed+' KB/s':'')+' · เสร็จ '+finished+'/'+result.jobs.length+' ไฟล์';
      const rows=$('queueRows'),old=new Map([...rows.querySelectorAll('.queue-card')].map(row=>[row.dataset.key,row]));
      rows.querySelector('.queue-empty')?.remove();let cursor=rows.firstElementChild;
      if(!result.jobs.length){rows.replaceChildren();const p=document.createElement('p');p.className='muted queue-empty';p.textContent='ไม่มีงานอัปโหลด';rows.append(p);}
      for(const job of result.jobs){
        let row=old.get(job.key);old.delete(job.key);
        if(!row){
          row=document.createElement('article');row.className='queue-card';row.dataset.key=job.key;
          const title=document.createElement('strong');title.className='queue-name';
          const status=document.createElement('div');status.className='queue-status';
          const stateText=document.createElement('span');stateText.className='muted queue-state';
          const percent=document.createElement('strong');percent.className='queue-percent';status.append(stateText,percent);
          const progress=document.createElement('progress');progress.max=100;progress.setAttribute('aria-label','ความคืบหน้าอัปโหลด');
          const actions=document.createElement('div');actions.className='queue-actions';
          const pause=document.createElement('button');pause.type='button';pause.dataset.queueAction='pause';pause.onclick=()=>refreshQueue({queueOp:row._job.paused?'resume':'pause',key:row.dataset.key});
          const remove=document.createElement('button');remove.type='button';remove.className='danger';remove.textContent='ลบจากคิว';remove.onclick=async()=>{if(await askConfirm('ยกเลิกอัปโหลดไฟล์นี้เท่านั้น?','ยกเลิกไฟล์',true)&&epoch===state.epoch)await refreshQueue({queueOp:'remove',key:row.dataset.key});};
          actions.append(pause,remove);row.append(title,status,progress,actions);
        }
        row._job=job;const pct=Math.max(0,Math.min(100,Number(job.percent)||0));
        row.querySelector('.queue-name').textContent=job.name;row.querySelector('.queue-state').textContent=job.status+(job.speed?' · '+job.speed+' KB/s':'');
        row.querySelector('.queue-percent').textContent=pct+'%';row.querySelector('progress').value=pct;
        row.querySelector('.queue-actions').classList.toggle('hidden',!job.editable);
        row.querySelector('[data-queue-action="pause"]').textContent=job.paused?'ทำต่อ':'พัก';
        if(row!==cursor)rows.insertBefore(row,cursor);cursor=row.nextElementSibling;
      }
      for(const row of old.values())row.remove();
    }catch(e){if(epoch===state.epoch&&$('uploadQueueDialog').open)message('queueError',e.message);}
    });
    queueTail=task.catch(()=>{});return task.finally(()=>queuePending--);
  }
  function showQueue(){if(state.uploading){toast('กำลังเตรียมไฟล์');return;}openDialog('uploadQueueDialog');$('queueRows').replaceChildren();message('queueError');void refreshQueue();clearInterval(queueTimer);queueTimer=setInterval(()=>refreshQueue(),1000);}
  $('uploadQueue').onclick=showQueue;$('uploadQueueMenu').onclick=showQueue;$('queueRefresh').onclick=()=>refreshQueue();
  $('uploadQueueDialog').addEventListener('close',()=>{clearInterval(queueTimer);$('queueRows').replaceChildren();$('queueNetwork').textContent='';message('queueError');});
  // Restore an encrypted offline copy only after every byte matches the
  // existing cloud object. Name/size alone are not proof; use bounded SHA-256
  // ranges so even old multipart media can be adopted without a full download.
  const OFFLINE_PROOF_CHUNK=8*1024*1024;
  async function reuseDuplicate(file,id,mime,epoch){
    if(!prefs.keepUpload||!local.ready())return false;
    if(typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id))throw Error('ไม่ได้รับ ID ของไฟล์เดิม');
    if(!Number.isSafeInteger(file.size)||file.size<1)throw Error('ขนาดไฟล์ไม่ถูกต้อง');
    let item,revision;
    const active=()=>{if(epoch!==state.epoch||!state.signedIn||!local.ready())throw Error('แอปถูกล็อก');};
    for(let offset=0;offset<file.size;offset+=OFFLINE_PROOF_CHUNK){
      active();
      const length=Math.min(OFFLINE_PROOF_CHUNK,file.size-offset);
      message('uploadStatus','ตรวจสอบไฟล์เดิม '+file.name+' · '+Math.floor(offset*100/file.size)+'%');
      const query=new URLSearchParams({offset:String(offset),size:String(file.size),mime,...(revision?{revision}:{})});
      const proof=await api('/api/images/'+id+'/offline-proof?'+query);
      active();
      if(proof.item?.id!==id||proof.item.sizeBytes!==file.size||proof.item.mime!==mime||proof.offset!==offset||proof.length!==length||typeof proof.revision!=='string'||!proof.revision||(revision&&proof.revision!==revision)||!/^[a-f0-9]{64}$/.test(proof.sha256||''))throw Error('ข้อมูลยืนยันไฟล์เดิมไม่สมบูรณ์');
      const digest=await crypto.subtle.digest('SHA-256',await file.slice(offset,offset+length).arrayBuffer());
      active();
      const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      if(hash!==proof.sha256)throw Error('ชื่อซ้ำ แต่เนื้อหาไม่ตรงกับไฟล์บนคลาวด์');
      item=proof.item;revision=proof.revision;
    }
    active();
    await local.save({...item,pendingUpload:false},file,(n,total)=>message('uploadStatus','เก็บสำเนาออฟไลน์ '+file.name+' · '+Math.round(n*100/total)+'%'));
    active();
    return true;
  }
  $('backgroundUpload').onclick=async()=>{
    if(!window.VaultUpload||state.uploading||!state.files.length)return;
    const epoch=state.epoch;let autoQueue=false;state.uploading=true;lockDialog('uploadPanel',true);resetUploadLive();$('uploadHelp').open=false;for(const id of ['backgroundUpload','uploadButton','files','uploadAlbum','cancelUpload','uploadQueue'])$(id).disabled=true;message('uploadStatus','กำลังเตรียมคิวอัปโหลด…');
    try{
      const selected=[...state.files],files=[];
      for(const file of selected){try{files.push(await inspectUpload(file));}catch(e){throw Error(file.name+': '+e.message);}}
      const net=await syncNativePolicy();if(epoch!==state.epoch)throw Error('แอปถูกล็อก');
      const uploadCap=net.wifi?prefs.wifiUp:prefs.mobileUp;if(uploadCap>0&&!net.limiter)throw Error('แอปรุ่นนี้ยังจำกัดอัปโหลดไม่ได้ · อัปเดต APK หรือเลือกเต็มความเร็ว');
      if(uploadCap>0&&files.reduce((n,f)=>n+f.size,0)/uploadCap/1000>19800&&!await askConfirm('ที่ความเร็ว '+uploadCap+' KB/s งานอาจเกินเวลาพื้นหลัง 6 ชั่วโมง ต้องเพิ่มความเร็วระหว่างทำงานหรือใช้ Wi-Fi ต้องการเริ่มหรือไม่?'))throw Error('ยังไม่ได้ส่งเข้าคิว');
      if(epoch!==state.epoch||!state.signedIn)throw Error('แอปถูกล็อก');
      if(modernAndroid()&&!expandedAndroid()&&files.some(f=>f.size>ALPHA7_NATIVE_MAX))throw Error('อัปเดตแอป Android เป็น alpha.8 ขึ้นไปสำหรับไฟล์ขนาดนี้ หรือใช้การอัปโหลดหน้าเว็บ');
      const data=await api('/api/upload-tickets',{method:'POST',body:JSON.stringify({album:$('uploadAlbum').value,files,protocol:modernAndroid()?2:1,reuseOffline:true})});
      if(epoch!==state.epoch)return;
      if(!Array.isArray(data.tickets)||data.tickets.length!==files.length)throw Error('จำนวนคิวไม่ตรงกับไฟล์ที่เลือก');
      // On an older Worker, allow ordinary new-file uploads, but do not create
      // a provisional offline ID for a known duplicate or risk uploading it.
      if(data.reuseOffline!==true){
        for(const f of files){
          const check=await api('/api/upload-check?'+new URLSearchParams({name:f.name,mime:f.mime}));
          if(check.duplicate)throw Error('เซิร์ฟเวอร์ยังไม่รองรับนำไฟล์ซ้ำกลับมาออฟไลน์ · กรุณาอัปเดตเซิร์ฟเวอร์หรือใช้การอัปโหลดปกติ');
        }
      }
      let kept=0,restored=0,skipped=0,missed=0;const warnings=[];
      for(const [i,t] of data.tickets.entries()){
        if(epoch!==state.epoch)throw Error('แอปถูกล็อก');
        if(t.skipExistingId){
          skipped++;
          try{if(await reuseDuplicate(selected[i],t.skipExistingId,files[i].mime,epoch))restored++;}
          catch(e){warnings.push(files[i].name+': '+e.message);}
          continue;
        }
        if(prefs.keepUpload&&local.ready()){
          try{if(!t.id)throw Error('เซิร์ฟเวอร์ยังไม่รองรับ');await local.save({id:t.id,name:t.name||files[i].name,mime:t.mime,sizeBytes:t.size,createdAt:t.createdAt||Date.now(),pendingUpload:true},selected[i],(n,total)=>message('uploadStatus','เก็บสำเนา '+(i+1)+'/'+files.length+' · '+Math.round(n*100/total)+'%'));kept++;}
          catch(e){missed++;warnings.push(files[i].name+': '+e.message);}
        }
      }
      if(epoch!==state.epoch)throw Error('แอปถูกล็อก');
      await readLocal();updateBadges();
      if(restored){invalidateGallery();await load(true);}
      if(epoch!==state.epoch)throw Error('แอปถูกล็อก');
      if(skipped<files.length){
        message('uploadStatus','ส่งงานไปยัง Android…');
        // Keep the full ticket array in the original picker order. Signed skip
        // tickets are no-op jobs; the existing native bridge needs no APK change.
        await nativeRequest(window.VaultUpload,{tickets:data.tickets.map((t,i)=>({...t,name:files[i].name}))});netCache=null;autoQueue=true;
      }
      if(epoch===state.epoch){
        if(skipped===files.length)await draftRequest('complete').catch(e=>toast(e.message));
        $('files').value='';setFiles([]);void refreshDraft();
        const summary='ส่งเข้าคิว '+(files.length-skipped)+' · ข้ามไฟล์ซ้ำ '+skipped+' · กู้คืนออฟไลน์ '+restored+' · เก็บสำเนารออัปโหลด '+kept+(missed?' · เก็บไม่สำเร็จ '+missed:'');
        if(warnings.length)message('uploadStatus',summary+'\n'+warnings.join('\n')+'\nกรุณาเก็บต้นฉบับไว้');
        else{closeDialog('uploadPanel');toast(summary+(kept?' · อย่าลบต้นฉบับจนกว่าคิวสำเร็จ':''));}
      }
    }catch(e){if(epoch===state.epoch)message('uploadStatus',e.message);}
    finally{state.uploading=false;lockDialog('uploadPanel',false);for(const id of ['files','uploadAlbum','cancelUpload','uploadQueue'])$(id).disabled=false;$('backgroundUpload').disabled=!state.files.length||!window.VaultUpload;$('uploadButton').disabled=!state.files.length;if(autoQueue&&epoch===state.epoch&&state.signedIn)showQueue();}
  };
  $('cancelUpload').onclick=()=>{if(!state.uploading)closeDialog('uploadPanel');};
  const drop=$('dropzone');
  drop.ondragover=e=>{e.preventDefault();if(!state.uploading)drop.classList.add('drag');};
  drop.ondragleave=()=>drop.classList.remove('drag');
  drop.ondrop=e=>{e.preventDefault();drop.classList.remove('drag');if(!state.uploading){resetUploadLive();message('uploadStatus');setFiles(e.dataTransfer.files);void draftRequest('detach').catch(()=>{});$('backgroundUpload').disabled=true;}};
  async function uploadLargeWeb(file,mime,album,epoch,name=file.name,onProgress=()=>{}){
    const {tickets:[{ticket,chunkSize}]}=await api('/api/upload-tickets',{method:'POST',body:JSON.stringify({protocol:2,album,files:[{name,mime,size:file.size}]})});
    if(chunkSize!==16*1024*1024)throw Error('เซิร์ฟเวอร์ยังไม่รองรับอัปโหลดขนาดใหญ่');
    const call=async(action,index,body)=>{
      if(action!=='cancel'&&(state.epoch!==epoch||!state.signedIn))throw Error('แอปถูกล็อกแล้ว');
      const path='/api/background-upload-chunks?action='+action+(index===undefined?'':'&index='+index),headers={'x-vault-upload-ticket':ticket,'content-type':'application/octet-stream'};
      // Same-origin upload chunk routes authorize by signed ticket, not by cookie.
      if(action==='part')return uploadBody(path,body,headers,epoch,(n,speed,phase)=>onProgress(index*chunkSize+n,speed,phase==='กำลังบันทึก'?'กำลังยืนยันส่วนไฟล์':phase),{ticket:true});
      const response=await fetch(path,{method:'POST',cache:'no-store',credentials:'omit',headers});
      const result=await response.json();if(!response.ok){const e=Error(result.error||'HTTP '+response.status);e.status=response.status;throw e;}return result;
    };
    try{
      let status=await call('status'),count=Math.ceil(file.size/chunkSize),next=status.next;if(status.duplicate||status.completed)return status;
      while(next<count){
        if(state.epoch!==epoch||!state.signedIn)throw Error('แอปถูกล็อกแล้ว');
        onProgress(Math.min(file.size,next*chunkSize),0,'กำลังอัปโหลด');
        try{const result=await call('part',next,file.slice(next*chunkSize,Math.min(file.size,(next+1)*chunkSize)));if(result.duplicate)return result;if(result.next!==next+1)throw Error('เซิร์ฟเวอร์ยืนยันไม่ตรงกัน');next=result.next;}
        catch(e){if(e.status&&e.status!==408&&e.status!==429&&e.status!==409&&e.status<500||e.status===507)throw e;
          onProgress(Math.min(file.size,next*chunkSize),0,'กำลังเชื่อมต่อใหม่');
          await new Promise(resolve=>setTimeout(resolve,3000));status=await call('status');if(status.duplicate||status.completed)return status;next=status.next;}
      }
      onProgress(file.size,0,'กำลังบันทึก');return await call('finish');
    }catch(e){try{await call('cancel');}catch{}throw e;}
  }
  $('uploadForm').onsubmit=async e=>{
    e.preventDefault();if(state.uploading||!state.files.length)return;
    const files=[...state.files],album=$('uploadAlbum').value,epoch=state.epoch;state.uploading=true;lockDialog('uploadPanel',true);
    for(const id of ['files','uploadAlbum','uploadButton','backgroundUpload','uploadQueue','cancelUpload','logout'])$(id).disabled=true;
    const total=files.reduce((n,file)=>n+file.size,0);let confirmed=0,ok=0,skipped=0,failed=[],retry=[],kept=0,restored=0,localWarnings=[];
    $('uploadHelp').open=false;message('uploadStatus');paintUpload({file:files[0],index:1,count:files.length,total,confirmed,phase:'กำลังเตรียมไฟล์'});
    const adopt=async(file,mime,result)=>{skipped++;try{if(await reuseDuplicate(file,result.id,mime,epoch)){kept++;restored++;}}catch(err){localWarnings.push(file.name+': '+err.message);}};
    try{
      for(const [i,file] of files.entries()){
        if(epoch!==state.epoch||!state.signedIn)break;
        const paint=(loaded=0,speed=0,phase='กำลังอัปโหลด')=>{if(epoch===state.epoch&&state.signedIn)paintUpload({file,index:i+1,count:files.length,total,confirmed,loaded,speed,phase});};
        message('uploadStatus');paint(0,0,'กำลังตรวจสอบไฟล์');
        try{
          const {mime,name}=await inspectUpload(file);
          if(epoch!==state.epoch||!state.signedIn)throw Error('แอปถูกล็อก');
          const check=await api('/api/upload-check?'+new URLSearchParams({name,mime}));
          if(check.duplicate){paint(file.size,0,'ตรวจสอบไฟล์ซ้ำ');await adopt(file,mime,check);confirmed+=file.size;continue;}
          const result=file.size>LEGACY_MAX?await uploadLargeWeb(file,mime,album,epoch,name,paint):await uploadBody('/api/images'+(album?'?album='+encodeURIComponent(album):''),file,{'content-type':mime,'x-image-name':encodeURIComponent(name)},epoch,paint);
          if(epoch!==state.epoch||!state.signedIn)break;
          paint(file.size,0,'กำลังบันทึก');
          if(result.duplicate)await adopt(file,mime,result);else{ok++;if(prefs.keepUpload&&local.ready()&&epoch===state.epoch){try{if(!result.id)throw Error('ไม่ได้รับ ID ไฟล์');await local.save({id:result.id,name:result.name||name,mime,sizeBytes:file.size,createdAt:result.createdAt||Date.now(),archivedAt:result.archivedAt||0},file,(n,total)=>message('uploadStatus','เก็บสำเนาจากเครื่อง '+file.name+' · '+Math.round(n*100/total)+'%'));kept++;}catch(err){localWarnings.push(file.name+': '+err.message);}}}if(result.warning)failed.push(file.name+': '+result.warning);
          confirmed+=file.size;
        }catch(e){failed.push(file.name+': '+e.message);retry.push(file);paint(0,0,'ไฟล์นี้ไม่สำเร็จ');}
      }
      if(epoch===state.epoch&&state.signedIn){if(!retry.length&&confirmed===total)await draftRequest('complete').catch(e=>toast(e.message));paintUpload({index:files.length,count:files.length,total,confirmed,complete:confirmed===total,phase:retry.length?'มีไฟล์ไม่สำเร็จ':failed.length?'บันทึกแล้ว · มีคำเตือน':'บันทึกแล้ว'});$('files').value='';setFiles(retry);void refreshDraft();message('uploadStatus','สำเร็จ '+ok+' · ซ้ำ '+skipped+(failed.length?'\n'+failed.join('\n'):''));
        if(ok||restored)invalidateGallery();await readLocal().catch(()=>{});await load(true);await loadStorage();const summary='อัปโหลดสำเร็จ '+ok+' · พร้อมออฟไลน์ '+kept+' · ข้ามไฟล์ซ้ำ '+skipped+' · กู้คืนออฟไลน์ '+restored;if(localWarnings.length){message('uploadStatus',summary+' · ไม่ได้เก็บสำเนา:\n'+localWarnings.join('\n')+'\nกรุณาเก็บต้นฉบับไว้'+(failed.length?'\n'+failed.join('\n'):''));}else if(!failed.length){closeDialog('uploadPanel');toast(summary);}}
    }finally{state.uploading=false;lockDialog('uploadPanel',false);for(const id of ['files','uploadAlbum','cancelUpload','uploadQueue','logout'])$(id).disabled=false;$('uploadButton').disabled=!state.files.length;$('backgroundUpload').disabled=!state.files.length||!window.VaultUpload;}
  };
  async function showImage(id){
    const items=shown(),i=items.findIndex(x=>x.id===id),x=items[i];if(!x)return;
    if(localView()&&!localIds.has(id)){toast('มีเฉพาะภาพปก · เชื่อมต่ออินเทอร์เน็ตเพื่อเปิดไฟล์เต็ม');return;}state.view=id;clearVideo();revokeView();$('viewerImage').removeAttribute('src');hidden('viewerImage',video(x));let url=imgURL(id)+'/file';if(localIds.has(id)){const g=state.epoch;try{const b=await local.blob(id,x.mime);if(g!==state.epoch||state.view!==id)return;url=URL.createObjectURL(b);state.viewURL=url;}catch(e){if(g===state.epoch)toast(e.message);return;}}if(video(x)){$('viewerVideo').src=url;hidden('viewerVideo',false);hidden('videoControls',false);updateVideoControls();revealVideoControls();}else{$('viewerImage').src=url;$('viewerImage').alt=x.name;}$('viewerName').textContent=x.name;$('viewerMeta').textContent=fmtBytes(x.sizeBytes)+' · '+fmtDate(x.createdAt);
    $('viewerDetails').textContent=[[x.provider,x.model].filter(Boolean).join(' · '),x.prompt].filter(Boolean).join('\n');
    $('viewerDownload').href=localIds.has(id)?url:imgURL(id)+'/file?download=1';$('viewerDownload').download=x.name;if(nativeAndroid()){$('viewerDownloadLabel').textContent='บันทึกลงเครื่อง';$('viewerDownload').title='บันทึกลงแกลเลอรีมือถือ (ไม่เข้ารหัส)';}$('viewerCover').textContent=video(x)?'ตั้งค่าปกคลิป':'ตั้งค่าปกภาพ';hidden('viewerCover',localView()||!navigator.onLine);hidden('viewerRename',localView()||!navigator.onLine);hidden('viewerAdd',localView()||!navigator.onLine);hidden('viewerDelete',localView()||!navigator.onLine);hidden('saveLocal',localView()||localIds.has(id)||!local.ready()||!navigator.onLine);$('saveLocalLabel').textContent=nativePending.has(id)?'ตรวจคิว / ทำต่อ':'โหลดออฟไลน์';$('saveLocal').disabled=manualBusy;hidden('removeLocal',!localIds.has(id));$('viewerMeta').textContent+=' · '+statusLabel(x);$('prevImage').disabled=i<=0;$('nextImage').disabled=i>=items.length-1;hidden('viewerRemove',!state.album||localView()||!navigator.onLine);openDialog('viewer');
  }
  let coverReturnTime=0,coverWasPlaying=false,coverSaving=false,coverMode='',coverSession=0,crop=null,coverAbort=null;
  const coverCanvas=$('coverPreview'),coverSeek=$('coverSeek'),cropZoom=$('cropZoom'),coverPointers=new Map();
  const coverDataURL=blob=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('อ่านภาพปกไม่สำเร็จ'));reader.readAsDataURL(blob);});
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  function cropLayout(zoom=crop.zoom){
    const w=coverCanvas.width,h=coverCanvas.height,scale=Math.max(w/crop.image.naturalWidth,h/crop.image.naturalHeight)*zoom;
    const iw=crop.image.naturalWidth*scale,ih=crop.image.naturalHeight*scale;
    const lx=Math.max(0,(iw-w)/2),ly=Math.max(0,(ih-h)/2);
    return {w,h,iw,ih,lx,ly,ox:crop.x*lx,oy:crop.y*ly};
  }
  function drawPhotoCover(){
    if(coverMode!=='photo'||!crop||!$('coverDialog').open)return;
    const {w,h,iw,ih,ox,oy}=cropLayout(),ctx=coverCanvas.getContext('2d');
    ctx.fillStyle='#111b26';ctx.fillRect(0,0,w,h);
    ctx.drawImage(crop.image,(w-iw)/2+ox,(h-ih)/2+oy,iw,ih);
    cropZoom.value=String(Math.round(crop.zoom*100));$('cropZoomValue').textContent=Math.max(1,Math.round(crop.zoom*100))+'%';
  }
  function changeCrop(zoom,ox,oy){
    if(!crop||coverSaving)return;
    crop.zoom=clamp(zoom,crop.min,4);
    const {lx,ly}=cropLayout();
    crop.x=lx?clamp(ox/lx,-1,1):0;crop.y=ly?clamp(oy/ly,-1,1):0;
    drawPhotoCover();
  }
  function zoomCrop(value,from,to=from){
    if(!crop||coverSaving)return;
    const old=cropLayout(),z=clamp(value,crop.min,4),factor=z/crop.zoom;
    changeCrop(z,(old.w/2+old.ox-from.x)*factor+to.x-old.w/2,(old.h/2+old.oy-from.y)*factor+to.y-old.h/2);
  }
  function cropCenter(){return {x:coverCanvas.width/2,y:coverCanvas.height/2};}
  function cropPoint(e){const r=coverCanvas.getBoundingClientRect();return {x:(e.clientX-r.left)*coverCanvas.width/r.width,y:(e.clientY-r.top)*coverCanvas.height/r.height};}
  const midpoint=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  coverCanvas.addEventListener('pointerdown',e=>{
    if(!crop||coverSaving||coverMode!=='photo'||coverPointers.size>=2)return;
    e.preventDefault();coverPointers.set(e.pointerId,cropPoint(e));coverCanvas.setPointerCapture(e.pointerId);
  });
  coverCanvas.addEventListener('pointermove',e=>{
    if(!crop||coverSaving||!coverPointers.has(e.pointerId))return;
    const prev=[...coverPointers.values()];coverPointers.set(e.pointerId,cropPoint(e));const next=[...coverPointers.values()];
    if(prev.length===2){const before=distance(...prev);if(before>1)zoomCrop(crop.zoom*distance(...next)/before,midpoint(...prev),midpoint(...next));}
    else{const {ox,oy}=cropLayout();changeCrop(crop.zoom,ox+next[0].x-prev[0].x,oy+next[0].y-prev[0].y);}
  });
  for(const name of ['pointerup','pointercancel','lostpointercapture'])coverCanvas.addEventListener(name,e=>coverPointers.delete(e.pointerId));
  coverCanvas.addEventListener('wheel',e=>{if(!crop||coverSaving||coverMode!=='photo')return;e.preventDefault();zoomCrop(crop.zoom*Math.exp(-e.deltaY*.002),cropPoint(e));},{passive:false});
  coverCanvas.addEventListener('keydown',e=>{
    if(!crop||coverSaving)return;
    const delta={ArrowLeft:[-15,0],ArrowRight:[15,0],ArrowUp:[0,-15],ArrowDown:[0,15]}[e.key];
    if(delta){e.preventDefault();const {ox,oy}=cropLayout();changeCrop(crop.zoom,ox+delta[0],oy+delta[1]);}
  });
  cropZoom.oninput=()=>zoomCrop(Number(cropZoom.value)/100,cropCenter());
  $('cropFit').onclick=()=>{if(crop)changeCrop(crop.min,0,0);};
  $('cropReset').onclick=()=>changeCrop(1,0,0);
  function drawCoverFrame(){
    const video=$('viewerVideo');
    if(coverMode!=='video'||coverSaving||!$('coverDialog').open||video.readyState<2||!video.videoWidth)return;
    const scale=Math.min(1,384/Math.max(video.videoWidth,video.videoHeight));
    coverCanvas.width=Math.max(1,Math.round(video.videoWidth*scale));
    coverCanvas.height=Math.max(1,Math.round(video.videoHeight*scale));
    coverCanvas.getContext('2d').drawImage(video,0,0,coverCanvas.width,coverCanvas.height);
    $('coverTime').textContent=formatTime(video.currentTime);
    $('coverSave').disabled=false;
  }
  $('viewerCover').onclick=async()=>{
    closeMenus();const id=state.view,item=state.items.find(x=>x.id===id);
    if(!item||coverSaving||localView()||!navigator.onLine)return;
    const session=++coverSession,epoch=state.epoch,dialog=$('coverDialog');
    coverMode=video(item)?'video':'photo';crop=null;coverPointers.clear();coverCanvas.width=0;coverCanvas.height=0;
    const photo=coverMode==='photo';
    dialog.classList.toggle('photo-crop',photo);
    $('coverTitle').textContent=photo?'จัดหน้าปกภาพ':'เลือกหน้าปกคลิป';
    $('coverHint').textContent=photo?'กรอบ 4:3 ตรงกับปกในคลัง · ลากเลื่อน ใช้สองนิ้วหรือแถบซูมเพื่อจัดภาพ':'เลื่อนเพื่อเลือกภาพจากคลิปนี้';
    hidden('coverScrub',photo);hidden('photoCropControls',!photo);coverCanvas.tabIndex=photo?0:-1;
    message('coverError');$('coverSave').disabled=true;
    if(!photo){
      const v=$('viewerVideo');coverReturnTime=v.currentTime||0;coverWasPlaying=!v.paused;v.pause();
      coverSeek.value=Number.isFinite(v.duration)&&v.duration>0?Math.round(v.currentTime/v.duration*1000):0;
      openDialog('coverDialog');drawCoverFrame();return;
    }
    coverCanvas.width=480;coverCanvas.height=360;
    coverCanvas.getContext('2d').fillStyle='#111b26';coverCanvas.getContext('2d').fillRect(0,0,480,360);
    cropZoom.disabled=true;$('cropFit').disabled=true;$('cropReset').disabled=true;
    openDialog('coverDialog');
    const active=()=>session===coverSession&&epoch===state.epoch&&state.view===id&&dialog.open;
    try{
      const image=$('viewerImage');if(!image.complete||!image.naturalWidth)await image.decode();
      if(!active())return;
      if(!image.naturalWidth||!image.naturalHeight)throw Error('โหลดภาพต้นฉบับไม่สำเร็จ');
      const min=Math.min(480/image.naturalWidth,360/image.naturalHeight)/Math.max(480/image.naturalWidth,360/image.naturalHeight);
      let prior=null;
      const controller=new AbortController();coverAbort=controller;
      const timer=setTimeout(()=>controller.abort(),4000);
      try{
        const response=await fetch(imgURL(id)+'/cover',{cache:'no-store',credentials:'same-origin',signal:controller.signal});
        if(response.ok){const raw=response.headers.get('x-cover-crop');if(raw)prior=JSON.parse(raw);}
        await response.body?.cancel();
      }catch{}finally{clearTimeout(timer);if(coverAbort===controller)coverAbort=null;}
      if(!active())return;
      crop={image,min,zoom:1,x:0,y:0};
      if(prior&&Number.isFinite(prior.zoom)&&Number.isFinite(prior.x)&&Number.isFinite(prior.y)){
        crop.zoom=clamp(prior.zoom,min,4);crop.x=clamp(prior.x,-1,1);crop.y=clamp(prior.y,-1,1);
      }
      cropZoom.min=String(Math.max(1,Math.floor(min*100)));
      cropZoom.disabled=false;$('cropFit').disabled=false;$('cropReset').disabled=false;
      drawPhotoCover();$('coverSave').disabled=false;
    }catch(e){if(active())message('coverError',e.message||'เปิดภาพสำหรับจัดปกไม่สำเร็จ');}
  };
  coverSeek.oninput=()=>{
    const video=$('viewerVideo');
    if(coverMode!=='video'||coverSaving||!Number.isFinite(video.duration)||video.duration<=0)return;
    $('coverSave').disabled=true;
    video.currentTime=Math.min(video.duration,Number(coverSeek.value)/1000*video.duration);
    $('coverTime').textContent=formatTime(video.currentTime);
  };
  $('viewerVideo').addEventListener('seeked',drawCoverFrame);
  $('viewerVideo').addEventListener('loadeddata',drawCoverFrame);
  $('coverDialog').addEventListener('close',()=>{
    const mode=coverMode;coverMode='';coverSession++;coverAbort?.abort();coverAbort=null;crop=null;coverPointers.clear();
    coverCanvas.width=0;coverCanvas.height=0;coverSeek.disabled=false;lockDialog('coverDialog',false);
    if(mode==='video'&&$('viewer').open){
      const video=$('viewerVideo');
      if(Number.isFinite(coverReturnTime))video.currentTime=coverReturnTime;
      if(coverWasPlaying)video.play().catch(()=>{});
    }
  });
  $('coverSave').onclick=async()=>{
    if(coverSaving||!state.view||!coverCanvas.width||$('coverSave').disabled)return;
    const id=state.view,item=state.items.find(x=>x.id===id),epoch=state.epoch,session=coverSession,photo=coverMode==='photo';
    if(!item||(photo?!crop:!video(item)))return;
    const cropHeader=photo?JSON.stringify({zoom:crop.zoom,x:crop.x,y:crop.y}):'';
    coverSaving=true;lockDialog('coverDialog',true);$('coverSave').disabled=true;coverSeek.disabled=true;cropZoom.disabled=true;$('cropFit').disabled=true;$('cropReset').disabled=true;message('coverError');
    const active=()=>epoch===state.epoch&&state.view===id&&session===coverSession&&$('coverDialog').open;
    try{
      let blob;
      for(const quality of [.8,.6,.4]){
        if(!active())return;
        blob=await new Promise(resolve=>coverCanvas.toBlob(resolve,'image/webp',quality));
        if(blob&&blob.size<=256*1024)break;
      }
      if(!blob||blob.type!=='image/webp'||blob.size>256*1024)throw Error('ภาพปกใหญ่เกินไป ลองจัดภาพใหม่');
      const data=await coverDataURL(blob);
      if(!active())return;
      await api(imgURL(id)+'/cover',{method:'PUT',headers:{'content-type':'image/webp',...(photo?{'x-cover-crop':cropHeader}:{})},body:blob});
      if(!active())return;
      const key=item.coverVersion||gallery.key(item);covers.put(key,data);rememberCover(item,key,data);
      const card=$('grid').querySelector('[data-view="'+id+'"]');
      if(photo){const image=card?.querySelector('[data-cloud-thumb]');if(image)image.src=data;}
      else{const tile=card?.querySelector('.video-tile');if(tile){const image=new Image();image.className='video-cover';image.alt='';image.src=data;tile.replaceChildren(image);}}
      closeDialog('coverDialog');
      toast(photo?'บันทึกหน้าปกภาพแล้ว':'บันทึกหน้าปกคลิปแล้ว');
    }catch(error){if(active())message('coverError',error.message);}
    finally{coverSaving=false;if(active()){lockDialog('coverDialog',false);$('coverSave').disabled=false;coverSeek.disabled=false;cropZoom.disabled=!photo;$('cropFit').disabled=!photo;$('cropReset').disabled=!photo;}}
  };
  // One MediaStore transaction per original file. The single viewer and the
  // bulk dialog share this bounded streaming path and never use Downloads.
  async function exportGalleryFile(item,progress=()=>{}){
    if(!nativeAndroid()||!window.VaultGallery)throw Error('บันทึกเข้าแกลเลอรีต้องใช้แอป Android 10 ขึ้นไปที่รองรับ');
    const epoch=state.epoch,id=crypto.randomUUID(),channel=window.VaultGallery;
    if(!state.signedIn)throw Error('แอปถูกล็อกแล้ว');
    let started=false, pending=null;
    channel.onmessage=e=>{if(!pending)return;const p=pending;pending=null;clearTimeout(p.timer);try{const v=JSON.parse(e.data);if(v.ok)p.resolve();else p.reject(Error(v.error||'บันทึกไม่สำเร็จ'));}catch(err){p.reject(err);}};
    function send(type,extra={}){
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending=null;reject(Error('ระบบบันทึกไม่ตอบสนอง'));},20000);
        pending={resolve,reject,timer};
        try{channel.postMessage(JSON.stringify({type,id,...extra}));}catch(e){clearTimeout(timer);pending=null;reject(e);}
      });
    }
    try{
      const size=Number(item.sizeBytes),offline=localIds.has(item.id);
      if(localView()&&!offline)throw Error('มีเฉพาะภาพปก · ต้องเชื่อมต่อเพื่อโหลดต้นฉบับ');
      if(!Number.isSafeInteger(size)||size<12)throw Error('ขนาดไฟล์ไม่รองรับ');
      if(!expandedAndroid()&&size>(modernAndroid()?ALPHA7_NATIVE_MAX:LEGACY_MAX))throw Error('อัปเดตแอป Android เพื่อบันทึกไฟล์ขนาดนี้');
      const blob=offline?await local.blob(item.id,item.mime):null;
      if(epoch!==state.epoch||!state.signedIn)throw Error('แอปถูกล็อกแล้ว');
      started=true;await send('start',{name:item.name,mime:item.mime,size});
      const blockSize=8*1024*1024;
      for(let offset=0;offset<size;offset+=blockSize){
        if(epoch!==state.epoch||!state.signedIn)throw Error('แอปถูกล็อกแล้ว');
        const end=Math.min(size,offset+blockSize);
        let block;
        if(blob)block=new Uint8Array(await blob.slice(offset,end).arrayBuffer());
        else{
          const response=await fetch(imgURL(item.id)+'/file?download=1',{credentials:'same-origin',cache:'no-store',headers:{range:'bytes='+offset+'-'+(end-1)}});
          if(response.status!==206||response.headers.get('content-range')!=='bytes '+offset+'-'+(end-1)+'/'+size)throw Error('ดาวน์โหลดช่วงไฟล์ไม่สำเร็จ');
          block=new Uint8Array(await response.arrayBuffer());
        }
        if(block.length!==end-offset)throw Error('ข้อมูลดาวน์โหลดไม่ครบ');
        for(let i=0;i<block.length;i+=128*1024){
          if(epoch!==state.epoch||!state.signedIn)throw Error('แอปถูกล็อกแล้ว');
          const bytes=block.subarray(i,i+128*1024);
          let binary='';for(let k=0;k<bytes.length;k+=8192)binary+=String.fromCharCode(...bytes.subarray(k,k+8192));
          await send('chunk',{data:btoa(binary)});
        }
        progress(end/size);
      }
      if(epoch!==state.epoch||!state.signedIn)throw Error('แอปถูกล็อกแล้ว');
      await send('finish');started=false;
    }catch(e){if(started)try{await send('cancel');}catch{}throw e;}
    finally{channel.onmessage=null;}
  }
  async function exportToGallery(event){
    if(!nativeAndroid())return;
    event.preventDefault();
    if(savingGallery||bulkBusy||!state.signedIn||!state.view)return;
    const item=state.items.find(x=>x.id===state.view);if(!item)return;
    const epoch=state.epoch,button=$('viewerDownload');
    savingGallery=true;button.setAttribute('aria-disabled','true');
    try{
      await exportGalleryFile(item,fraction=>{if(epoch===state.epoch&&state.view===item.id)$('viewerMeta').textContent='บันทึกลงเครื่อง '+Math.round(fraction*100)+'%';});
      if(epoch===state.epoch){if(state.view===item.id)$('viewerMeta').textContent='บันทึกลงแกลเลอรีแล้ว · Image Vault';toast('บันทึกลงแกลเลอรีแล้ว');}
    }catch(e){if(epoch===state.epoch){if(state.view===item.id)$('viewerMeta').textContent=e.message;toast(e.message);}}
    finally{savingGallery=false;button.removeAttribute('aria-disabled');refreshSelection();}
  }
  $('viewerDownload').addEventListener('click',exportToGallery);
  function step(n){const items=shown(),i=items.findIndex(x=>x.id===state.view);if(items[i+n])showImage(items[i+n].id);}
  // Selection is scoped to the current album and visible filter. Reuse the
  // existing card DOM rather than rebuilding thumbnails when toggling it.
  function cancelHold(){if(hold){clearTimeout(hold.timer);hold=null;}}
  function exitSelection(){cancelHold();suppressClick=null;selectionMode=false;selectionScope=null;selectedMedia.clear();refreshSelection();}
  function enterSelection(id){
    if(!state.signedIn||state.loading||bulkBusy||!state.items.length)return;
    selectionMode=true;selectionScope=collectionScope();
    if(id&&state.items.some(x=>x.id===id))selectedMedia.add(id);
    refreshSelection();
  }
  function refreshSelection(){
    const grid=$('grid'),active=selectionMode&&selectionScope===collectionScope()&&state.signedIn;
    if(!active){selectionMode=false;selectionScope=null;selectedMedia.clear();}
    if(active&&!bulkBusy&&!state.loading){
      const visible=new Set(state.items.map(x=>x.id));
      for(const id of selectedMedia)if(!visible.has(id))selectedMedia.delete(id);
    }
    grid.classList.toggle('selection-mode',active);
    grid.closest('.collection').classList.toggle('selection-active',active);
    for(const card of grid.querySelectorAll('[data-view]')){
      if(active)card.setAttribute('aria-pressed',String(selectedMedia.has(card.dataset.view)));
      else card.removeAttribute('aria-pressed');
    }
    $('selectMode').setAttribute('aria-pressed',String(active));$('selectMode').disabled=bulkBusy||state.loading||!state.items.length;
    hidden('selectionBar',!active);
    $('selectedCount').textContent='เลือก '+selectedMedia.size.toLocaleString('th-TH')+' ไฟล์';
    const all=state.items.length>0&&state.items.every(x=>selectedMedia.has(x.id));
    $('selectVisible').textContent=all?'ยกเลิกที่แสดง':'เลือกที่แสดง';
    $('selectVisible').disabled=bulkBusy||state.loading||!state.items.length;
    $('exitSelection').disabled=bulkBusy;
    const online=!localView()&&navigator.onLine,otherAlbums=state.albums.some(a=>a.id!==state.album);
    const blocked=!selectedMedia.size||bulkBusy||state.loading;
    $('bulkDelete').disabled=blocked||(!online&&!localView())||(localView()&&![...selectedMedia].some(id=>localIds.has(id)));
    $('bulkMove').disabled=blocked||!online||!state.album||!otherAlbums;
    $('bulkCopy').disabled=blocked||!online||!otherAlbums;
    $('bulkSave').disabled=blocked||savingGallery;
  }
  function toggleSelected(id){
    if(!selectionMode||bulkBusy||state.loading||!state.items.some(x=>x.id===id))return;
    if(selectedMedia.has(id))selectedMedia.delete(id);else selectedMedia.add(id);
    refreshSelection();
  }
  $('selectMode').onclick=()=>selectionMode?exitSelection():enterSelection();
  $('exitSelection').onclick=exitSelection;
  $('selectVisible').onclick=()=>{
    if(!selectionMode||bulkBusy||state.loading)return;
    const all=state.items.every(x=>selectedMedia.has(x.id));
    for(const x of state.items)if(all)selectedMedia.delete(x.id);else selectedMedia.add(x.id);
    refreshSelection();
  };
  const selectionGrid=$('grid');
  selectionGrid.addEventListener('pointerdown',e=>{
    cancelHold();suppressClick=null;
    const card=e.target.closest('[data-view]');
    if(!card||!e.isPrimary||e.button!==0||selectionMode||bulkBusy||state.loading)return;
    const id=card.dataset.view,pointer=e.pointerId,scope=collectionScope();
    hold={pointer,x:e.clientX,y:e.clientY,timer:setTimeout(()=>{
      hold=null;
      if(!card.isConnected||scope!==collectionScope()||!state.signedIn)return;
      enterSelection(id);
      if(selectionMode)suppressClick=id;
    },500)};
  });
  selectionGrid.addEventListener('pointermove',e=>{
    if(hold&&hold.pointer===e.pointerId&&Math.hypot(e.clientX-hold.x,e.clientY-hold.y)>12)cancelHold();
  });
  for(const event of ['pointerup','pointercancel','lostpointercapture'])document.addEventListener(event,e=>{if(hold&&hold.pointer===e.pointerId)cancelHold();},true);
  document.addEventListener('scroll',cancelHold,true);
  selectionGrid.addEventListener('contextmenu',e=>{if(e.target.closest('[data-view]'))e.preventDefault();});
  selectionGrid.addEventListener('dragstart',e=>{if(e.target.closest('[data-view]'))e.preventDefault();});
  selectionGrid.onclick=e=>{
    const card=e.target.closest('[data-view]');if(!card||bulkBusy)return;
    const id=card.dataset.view;
    if(suppressClick===id&&e.detail!==0){suppressClick=null;e.preventDefault();return;}
    if(selectionMode)toggleSelected(id);else showImage(id);
  };
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&selectionMode&&!bulkBusy&&!document.querySelector('dialog[open]')){exitSelection();e.preventDefault();}});
  const bulkLabels={delete:'ลบไฟล์ที่เลือก',move:'ย้ายไปอัลบั้ม',copy:'คัดลอกไปอัลบั้ม',save:'บันทึกเข้าแกลเลอรี'};
  function openBulk(kind){
    if(bulkBusy||!selectionMode||!selectedMedia.size||state.loading)return;
    bulkAction=kind;bulkScope=collectionScope();bulkStopRequested=false;
    const localOnly=localView(),album=state.album,destination=kind==='move'||kind==='copy';
    $('bulkTitle').textContent=bulkLabels[kind];
    $('bulkDescription').textContent=kind==='save'?'บันทึกไฟล์ต้นฉบับลงแกลเลอรีหลักของ Android โดยไม่เข้ารหัส · เปิดแอปไว้จนเสร็จ':kind==='move'?'เพิ่มไฟล์เข้าอัลบั้มปลายทางก่อน แล้วนำออกจากอัลบั้มนี้':kind==='copy'?'เพิ่มไฟล์เดิมเข้าอีกอัลบั้ม ไม่ทำสำเนาไฟล์และไม่กินพื้นที่สื่อเพิ่ม':localOnly?'ลบเฉพาะสำเนาออฟไลน์ในเครื่อง รวมถึงไฟล์ที่ยังไม่ได้ยืนยันการอัปโหลด (ถ้ามี) · ไม่ลบคลาวด์':album?'เลือกว่าจะนำออกจากอัลบั้มนี้ หรือจะลบต้นฉบับถาวร':'ลบต้นฉบับจากคลาวด์และทุกอัลบั้มอย่างถาวร · สำเนาออฟไลน์ในเครื่องไม่ถูกลบ';
    $('bulkCount').textContent='จำนวน '+selectedMedia.size.toLocaleString('th-TH')+' ไฟล์';
    hidden('bulkDestination',!destination);hidden('bulkDeleteOptions',kind!=='delete'||localOnly||!album);
    $('bulkRemoveOnly').checked=true;
    const options=$('bulkAlbum');options.replaceChildren();
    if(destination){
      options.add(new Option('เลือกอัลบั้มปลายทาง',''));
      for(const a of state.albums)if(a.id!==album)options.add(new Option(a.name,a.id));
      options.value='';syncChoice(options);
    }
    hidden('bulkProgress',true);$('bulkProgress').value=0;message('bulkStatus');message('bulkError');
    $('bulkStart').textContent=kind==='delete'?'ยืนยันการลบ':bulkLabels[kind];$('bulkStart').classList.toggle('danger',kind==='delete');
    hidden('bulkStart',false);hidden('bulkStop',true);$('bulkClose').textContent='ยกเลิก';
    $('bulkStart').disabled=kind==='save'&&(!nativeAndroid()||!window.VaultGallery||savingGallery)||destination&&options.options.length<=1;
    if(kind==='save'&&(!nativeAndroid()||!window.VaultGallery))message('bulkError','ต้องใช้แอป Android ที่รองรับการบันทึกเข้าแกลเลอรี ไม่ใช่เว็บเบราว์เซอร์');
    if(destination&&options.options.length<=1)message('bulkError','กรุณาสร้างอัลบั้มปลายทางก่อน');
    openDialog('bulkDialog');
  }
  for(const [id,kind] of [['bulkDelete','delete'],['bulkMove','move'],['bulkCopy','copy'],['bulkSave','save']])$(id).onclick=()=>openBulk(kind);
  $('bulkStop').onclick=()=>{bulkStopRequested=true;$('bulkStop').disabled=true;message('bulkStatus','จะหยุดหลังทำไฟล์ปัจจุบันเสร็จ');};
  $('bulkStart').onclick=async()=>{
    if(bulkBusy||!state.signedIn||!selectionMode||bulkScope!==collectionScope()||state.loading)return;
    const kind=bulkAction,source=state.album,scope=collectionScope(),epoch=state.epoch,localOnly=localView();
    const items=state.items.filter(x=>selectedMedia.has(x.id)),target=$('bulkAlbum').value;
    const permanent=kind==='delete'&&!localOnly&&(!source||$('bulkPermanent').checked);
    if(!items.length)return;
    if((kind==='move'||kind==='copy')&&(!target||target===source||!state.albums.some(a=>a.id===target))){message('bulkError','กรุณาเลือกอัลบั้มปลายทาง');return;}
    if(kind!=='save'&&!localOnly&&!navigator.onLine){message('bulkError','ต้องเชื่อมต่ออินเทอร์เน็ต');return;}
    if(kind==='save'&&(savingGallery||!nativeAndroid()||!window.VaultGallery)){message('bulkError','ระบบบันทึกแกลเลอรียังไม่พร้อม');return;}
    if(kind==='move'&&(localOnly||!source)||kind==='copy'&&localOnly)return;
    if(permanent&&!await askConfirm('ลบต้นฉบับ '+items.length+' ไฟล์จากคลาวด์และทุกอัลบั้มถาวร? ไม่สามารถกู้คืนด้วยแอปนี้ได้','ลบถาวร',true))return;
    if(epoch!==state.epoch||scope!==collectionScope()||bulkBusy||!$('bulkDialog').open)return;
    bulkBusy=true;bulkStopRequested=false;if(kind==='save')savingGallery=true;
    lockDialog('bulkDialog',true);$('bulkClose').disabled=true;$('bulkStart').disabled=true;
    $('bulkAlbum').disabled=true;$('bulkRemoveOnly').disabled=true;$('bulkPermanent').disabled=true;syncChoice($('bulkAlbum'));
    $('bulkStop').disabled=false;hidden('bulkStop',false);hidden('bulkProgress',false);
    const meter=$('bulkProgress');meter.max=items.length;meter.value=0;message('bulkError');
    const errors=[];let success=0,processed=0;
    const active=()=>epoch===state.epoch&&state.signedIn&&scope===collectionScope();
    try{
      for(const item of items){
        if(bulkStopRequested||!active())break;
        message('bulkStatus',(processed+1)+' / '+items.length+' · '+item.name);
        try{
          if(kind==='save'){
            await exportGalleryFile(item,fraction=>{if(active())meter.value=processed+fraction;});
          }else if(kind==='delete'){
            if(localOnly){if(!localIds.has(item.id))throw Error('ไม่มีสำเนาไฟล์เต็มในเครื่อง');await local.remove(item.id);localIds.delete(item.id);}
            else if(permanent){await api(imgURL(item.id),{method:'DELETE'});if(active())covers.delete(item.coverVersion||gallery.key(item));}
            else await api(albumURL(source)+'/images/'+encodeURIComponent(item.id),{method:'DELETE'});
          }else{
            await api(albumURL(target)+'/images/'+encodeURIComponent(item.id),{method:'PUT'});
            // A failed source removal leaves a safe copy at the destination.
            if(kind==='move'){if(!active())break;await api(albumURL(source)+'/images/'+encodeURIComponent(item.id),{method:'DELETE'});}
          }
          if(!active())break;
          success++;selectedMedia.delete(item.id);
        }catch(e){if(!active())break;errors.push(item.name+' · '+e.message);}
        processed++;if(active())meter.value=processed;
      }
      if(active()){
        if(kind==='delete'&&localOnly)await readLocal().catch(e=>errors.push(e.message));
        if(kind!=='save'){await load(true);if(permanent)await loadStorage().catch(e=>errors.push(e.message));}
        if(active()){
          message('bulkStatus','สำเร็จ '+success+' / '+items.length+' ไฟล์'+(errors.length?' · มีข้อผิดพลาด '+errors.length+' รายการ':'')+(processed<items.length?' · หยุดแล้ว '+(items.length-processed)+' ไฟล์ยังไม่ได้ทำ':''));
          if(errors.length)message('bulkError',errors.slice(0,8).join('\n')+(errors.length>8?'\n…อีก '+(errors.length-8)+' รายการ':''));
          if(!selectedMedia.size)exitSelection();
        }
      }
    }catch(e){if(active())message('bulkError',e.message);}
    finally{
      bulkBusy=false;if(kind==='save')savingGallery=false;
      lockDialog('bulkDialog',false);$('bulkClose').disabled=false;
      $('bulkAlbum').disabled=false;$('bulkRemoveOnly').disabled=false;$('bulkPermanent').disabled=false;syncChoice($('bulkAlbum'));
      hidden('bulkStop',true);hidden('bulkStart',true);$('bulkClose').textContent='ปิด';
      refreshSelection();
    }
  };
  $('prevImage').onclick=()=>step(-1);$('nextImage').onclick=()=>step(1);$('closeViewer').onclick=()=>closeDialog('viewer');
  let videoHideTimer,mediaFull=false,fullscreenRequested=false,seekDragging=false;
  const media=$('viewerVideo'),stage=$('videoStage');
  function formatTime(n){n=Math.max(0,Math.floor(Number.isFinite(n)?n:0));return (n>=3600?Math.floor(n/3600)+':':'')+String(Math.floor(n/60)%60).padStart(n>=3600?2:1,'0')+':'+String(n%60).padStart(2,'0');}
  function updateVideoControls(){
    const playing=!media.paused&&!media.ended,known=Number.isFinite(media.duration)&&media.duration>0;
    $('videoPlay').textContent=playing?'Ⅱ':'▶';$('videoPlay').setAttribute('aria-label',playing?'พัก':'เล่น');
    $('videoMute').textContent=media.muted?'ปิดเสียง':'เสียง';$('videoMute').setAttribute('aria-label',media.muted?'เปิดเสียง':'ปิดเสียง');
    $('videoSeek').disabled=!known;if(!seekDragging)$('videoSeek').value=known?Math.round(media.currentTime/media.duration*1000):0;
    $('videoTime').textContent=formatTime(media.currentTime)+' / '+formatTime(media.duration);
  }
  function revealVideoControls(){stage.classList.remove('controls-hidden');clearTimeout(videoHideTimer);if(mediaFull&&!media.paused&&!media.ended&&!stage.querySelector(':focus-visible'))videoHideTimer=setTimeout(()=>{if(mediaFull&&!media.paused&&!stage.querySelector(':focus-visible'))stage.classList.add('controls-hidden');},2800);}
  function applyMediaFullscreen(active){mediaFull=active;$('viewer').classList.toggle('media-fullscreen',active);$('videoFullscreen').setAttribute('aria-pressed',String(active));$('videoFullscreen').setAttribute('aria-label',active?'ออกจากเต็มจอ':'เต็มจอ');$('videoFullscreenText').textContent=active?'ย่อ':'เต็มจอ';revealVideoControls();}
  function exitMediaFullscreen(){const active=mediaFull||document.fullscreenElement===stage;fullscreenRequested=false;applyMediaFullscreen(false);if(document.fullscreenElement===stage)document.exitFullscreen?.().catch(()=>{});return active;}
  window.vaultExitMediaFullscreen=exitMediaFullscreen;
  $('videoFullscreen').onclick=()=>{
    if(mediaFull){exitMediaFullscreen();return;}
    applyMediaFullscreen(true);
    if(stage.requestFullscreen){fullscreenRequested=true;try{Promise.resolve(stage.requestFullscreen()).catch(()=>{fullscreenRequested=false;});}catch{fullscreenRequested=false;}}
    $('videoFullscreen').blur();
  };
  document.addEventListener('fullscreenchange',()=>{if(document.fullscreenElement===stage){if(!mediaFull){document.exitFullscreen?.().catch(()=>{});return;}fullscreenRequested=true;}else if(fullscreenRequested){fullscreenRequested=false;applyMediaFullscreen(false);}});
  $('videoPlay').onclick=()=>{if(media.paused||media.ended)media.play().catch(()=>message('videoError','ไม่สามารถเล่นวิดีโอนี้ได้'));else media.pause();$('videoPlay').blur();revealVideoControls();};
  $('videoMute').onclick=()=>{media.muted=!media.muted;$('videoMute').blur();revealVideoControls();};
  $('videoSeek').addEventListener('pointerdown',()=>{seekDragging=true;revealVideoControls();});
  $('videoSeek').addEventListener('input',()=>{if(Number.isFinite(media.duration)&&media.duration>0)media.currentTime=Number($('videoSeek').value)/1000*media.duration;});
  for(const event of ['change','pointercancel','blur'])$('videoSeek').addEventListener(event,()=>{seekDragging=false;updateVideoControls();revealVideoControls();});
  for(const event of ['loadedmetadata','timeupdate','durationchange','volumechange','play','pause','ended'])media.addEventListener(event,()=>{updateVideoControls();if(['play','pause','ended'].includes(event))revealVideoControls();});
  media.addEventListener('error',()=>{if(!media.classList.contains('hidden')&&media.getAttribute('src'))message('videoError','เล่นไฟล์นี้ไม่ได้ · ตรวจสอบรูปแบบไฟล์หรือการเชื่อมต่อ');});
  media.addEventListener('click',()=>{if(mediaFull&&!media.paused&&!stage.classList.contains('controls-hidden')){clearTimeout(videoHideTimer);stage.classList.add('controls-hidden');}else revealVideoControls();});
  stage.addEventListener('mousemove',e=>{if(e.movementX||e.movementY)revealVideoControls();});
  stage.addEventListener('focusin',revealVideoControls);
  $('viewer').addEventListener('cancel',e=>{if(mediaFull){e.preventDefault();exitMediaFullscreen();}});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&mediaFull){e.preventDefault();exitMediaFullscreen();}},true);
  $('viewer').addEventListener('close',()=>{$('viewerImage').removeAttribute('src');clearVideo();revokeView();state.view='';closeMenus();});
  document.addEventListener('keydown',e=>{if(!$('viewer').open||$('actionDialog').open||$('albumDialog').open||$('coverDialog').open)return;if(mediaFull||e.target===$('viewerVideo')||e.target.closest?.('.video-controls'))return;if(e.key==='ArrowLeft'){e.preventDefault();step(-1);}if(e.key==='ArrowRight'){e.preventDefault();step(1);}});
  $('viewerAdd').onclick=()=>{if(!state.view)return;state.member=state.view;if(!state.albums.length){action({title:'สร้างอัลบั้มก่อน',text:'ตั้งชื่ออัลบั้มใหม่เพื่อจัดเก็บภาพนี้',name:'',button:'สร้างและเพิ่ม',run:async name=>{if(!name)throw Error('กรุณาตั้งชื่ออัลบั้ม');const id=state.member,a=await api('/api/albums',{method:'POST',body:JSON.stringify({name})});await api(albumURL(a.id)+'/images/'+encodeURIComponent(id),{method:'PUT'});await loadAlbums();await load(true);closeDialog('viewer');toast('สร้างอัลบั้มและเพิ่มภาพแล้ว');}});return;}
    selectOptions($('memberAlbum'),false,state.album);message('memberError');openDialog('albumDialog');};
  $('memberCancel').onclick=()=>{if($('albumDialog').dataset.busy!=='1')closeDialog('albumDialog');};
  $('memberForm').onsubmit=async e=>{e.preventDefault();const album=$('memberAlbum').value,id=state.member;if(!album||!id||$('albumDialog').dataset.busy==='1')return;lockDialog('albumDialog',true);$('memberSave').disabled=true;try{await api(albumURL(album)+'/images/'+encodeURIComponent(id),{method:'PUT'});closeDialog('albumDialog');closeDialog('viewer');await load(true);toast('เพิ่มภาพเข้าอัลบั้มแล้ว');}catch(e){if(state.signedIn)message('memberError',e.message);}finally{lockDialog('albumDialog',false);$('memberSave').disabled=false;}};
  function removeImage(permanent){const id=state.view,album=state.album;if(!id||(!permanent&&!album))return;action({title:permanent?'ลบภาพถาวร?':'นำภาพออกจากอัลบั้ม?',text:permanent?'ภาพต้นฉบับจะถูกลบจากคลัง ไม่สามารถกู้คืนด้วยเว็บนี้ได้':'ภาพต้นฉบับจะยังอยู่ในภาพทั้งหมด',button:permanent?'ลบถาวร':'นำออก',danger:permanent,run:async()=>{await api(permanent?imgURL(id):albumURL(album)+'/images/'+encodeURIComponent(id),{method:'DELETE'});if(permanent){const x=state.items.find(v=>v.id===id);if(x)covers.delete(gallery.key(x));}closeDialog('viewer');await load(true);await loadStorage();toast(permanent?'ลบภาพแล้ว':'นำภาพออกจากอัลบั้มแล้ว');}});}
  $('viewerRename').onclick=()=>{const x=state.items.find(i=>i.id===state.view);if(!x||localView())return;action({title:'เปลี่ยนชื่อไฟล์',name:x.name,max:180,label:'ชื่อไฟล์ใหม่',text:'นามสกุลไฟล์จะถูกเก็บให้ตรงกับชนิดไฟล์เดิม',run:async name=>{const updated=await api(imgURL(x.id),{method:'PATCH',body:JSON.stringify({name})});Object.assign(x,updated);await load(true);$('viewerName').textContent=x.name;$('viewerDownload').download=x.name;toast('เปลี่ยนชื่อไฟล์แล้ว');}});};
  $('viewerRemove').onclick=()=>removeImage(false);$('viewerDelete').onclick=()=>removeImage(true);
  async function saveCopies(items){
    if(!local.ready()||state.offlineOnly||!navigator.onLine)throw Error('เชื่อมต่ออินเทอร์เน็ตและปลดล็อกคลังในเครื่องก่อน');
    if(state.syncing)throw Error('กำลังดาวน์โหลดในหน้าแอป · ดูความคืบหน้าด้านบน');
    const g=state.epoch;
    await readLocal();nativeActive(g);
    const unique=[...new Map(items.map(x=>[x.id,x])).values()],ready=unique.filter(x=>localIds.has(x.id)).length,unsupported=unique.filter(x=>!localIds.has(x.id)&&!eligibleOffline(x)).length,pending=unique.filter(x=>!localIds.has(x.id)&&eligibleOffline(x));
    if(!pending.length)return ready+' ไฟล์พร้อมออฟไลน์แล้ว'+(unsupported?' · ข้อมูลขนาดไฟล์ไม่ถูกต้อง '+unsupported+' ไฟล์':'');
    if(window.VaultDownload&&prefs.nativeBackground&&pending.some(nativeEligible)&&await canStartNativeDownload()){
      const r=await nativePump(pending.filter(nativeEligible),true);nativeActive(g);
      const parts=[];
      if(r.added)parts.push(r.added+' ไฟล์'+(r.deferred?' รอคิวถัดไป · เปิดคลังเพื่อเริ่มเมื่อคิวปัจจุบันเสร็จ':' ส่งเข้า Android แล้ว'));
      if(r.retried)parts.push('เริ่มงานเดิม '+r.retried+' ไฟล์');
      if(r.already)parts.push(r.already+' ไฟล์อยู่ในคิวแล้ว');
      if(r.space)parts.push('พื้นที่ไม่พอ '+r.space+' ไฟล์ · ตรวจพื้นที่ว่างของเครื่อง');
      const foregroundOnly=pending.filter(x=>!nativeEligible(x)).length;if(foregroundOnly)parts.push(foregroundOnly+' ไฟล์ใหญ่ · อัปเดต APK หรือเลือกโหลดขณะเปิดคลัง');
      if(r.limit)parts.push('คิวเต็ม '+r.limit+' ไฟล์ · โหลดเพิ่มเมื่อมีช่องว่าง');
      if(r.unavailable)parts.push('เซิร์ฟเวอร์ไม่ส่งสิทธิ์ '+r.unavailable+' ไฟล์');
      if(r.paused)parts.push('คิวถูกพัก · กดทำต่อ');
      if(r.running&&!r.added&&!r.retried&&!r.already&&!r.ready)parts.push('Android ยังปิดคิวก่อนหน้าไม่เสร็จ · ลองใหม่');
      if(unsupported)parts.push('ข้อมูลขนาดไฟล์ไม่ถูกต้อง '+unsupported+' ไฟล์');
      if(r.ready||ready)parts.push((r.ready+ready)+' ไฟล์พร้อมออฟไลน์แล้ว');
      return parts.join(' · ')||'ยังเริ่มดาวน์โหลดไม่ได้ · ตรวจสอบการเชื่อมต่อแล้วลองใหม่';
    }
    if(window.VaultDownload){while(nativeTask){await nativeTask.catch(()=>{});nativeActive(g);}const jobs=await local.nativeJobs();nativeActive(g);if(jobs.length||nativeQueueRunning)throw Error('มีส่วนดาวน์โหลด Android อยู่ · เปิดดาวน์โหลดเบื้องหลังเพื่อทำต่อ หรือล้างเฉพาะส่วนที่ค้างในตั้งค่า');}
    state.syncing=true;const ctrl=new AbortController();autoController=ctrl;let n=0,space=0;
    hidden('nativeDownloadPause',false);$('nativeDownloadPause').textContent='พัก';
    try{
      if(navigator.storage?.persist)try{await navigator.storage.persist();}catch{}
      for(const item of pending){
        nativeActive(g);if(ctrl.signal.aborted)break;
        const usage=await local.usage(),saved=await local.partialInfo(item.id);
        if(item.sizeBytes-(saved?.offset||0)+Math.ceil(item.sizeBytes/local.PART)*28+2048>availableOffline(usage)){space++;continue;}
        autoNotice='กำลังเก็บ '+item.name;offlineSummary();
        await downloadOffline(item,ctrl,g,false,(done,total,kbps)=>{if(g===state.epoch){autoNotice='ดาวน์โหลด '+Math.round(done*100/total)+'% · '+kbps.toFixed(1)+' KB/s';offlineSummary();}});n++;
        await readLocal();if(onlyReady)renderCollection();else updateBadges();
      }
      return 'เก็บออฟไลน์แล้ว '+n+' ไฟล์'+(space?' · พื้นที่ไม่พอ '+space+' ไฟล์':'')+(unsupported?' · ข้อมูลขนาดไฟล์ไม่ถูกต้อง '+unsupported+' ไฟล์':'');
    }catch(err){if(ctrl.signal.aborted&&g===state.epoch)return 'พักดาวน์โหลด · เก็บแล้ว '+n+' ไฟล์ · เริ่มต่อได้จากส่วนที่บันทึก';throw err;}
    finally{if(autoController===ctrl)autoController=null;if(g===state.epoch){state.syncing=false;autoNotice='';await readLocal().catch(()=>{});updateBadges();}}
  }
  async function startManualCopies(getItems){
    if(manualBusy)return;
    const epoch=state.epoch;manualBusy=true;closeMenus();closeDialog('viewer');message('offlineManualStatus','กำลังตรวจสอบไฟล์และคิว…');offlineSummary();
    try{const items=await getItems();nativeActive(epoch);const result=await saveCopies(items);if(epoch===state.epoch)message('offlineManualStatus',result);}
    catch(err){if(epoch===state.epoch)message('offlineManualStatus',err.name==='QuotaExceededError'?'พื้นที่จัดเก็บของเครื่องไม่พอ · ส่วนที่บันทึกแล้วจะยังอยู่':err.message);}
    finally{manualBusy=false;if(epoch===state.epoch)offlineSummary();}
  }
  $('pauseOfflineAction').onclick=()=>autoController?.abort();
  $('saveLocal').onclick=()=>{const x=state.items.find(i=>i.id===state.view);if(x)void startManualCopies(async()=>[x]);};
  $('syncLocal').onclick=()=>void startManualCopies(async()=>[...(await ensureCatalog()).map.values()]);
  $('removeLocal').onclick=()=>{const id=state.view;action({title:'ลบสำเนาในเครื่อง?',text:localIds.get(id)?.pendingUpload?'ยังไม่ยืนยันว่ามีไฟล์บนคลาวด์ หากลบสำเนานี้อาจไม่มีไฟล์ให้กู้คืน':'ไฟล์บนคลาวด์จะยังคงอยู่',button:'ลบสำเนา',danger:true,run:async()=>{await local.remove(id);await readLocal();closeDialog('viewer');await load(true);toast('ลบสำเนาแล้ว');}});};

  let networkJob=null,networkTail=Promise.resolve(),netCache=null,netAt=0;
  function networkCall(data){const job=networkTail.then(()=>nativeRequest(window.VaultNetwork,data,3000));networkTail=job.catch(()=>{});return job;}
  async function networkInfo(force=false){
    if(window.VaultNetwork){
      if(!force&&netCache&&performance.now()-netAt<1500)return netCache;
      if(!networkJob)networkJob=networkCall({status:true}).then(x=>{netCache=x;netAt=performance.now();return x;}).catch(()=>({wifi:false,limiter:false,uploading:false})).finally(()=>networkJob=null);
      return networkJob;
    }
    return {wifi:navigator.connection?.type==='wifi',limiter:false,uploading:false};
  }
  async function wifiKnown(){return (await networkInfo()).wifi===true;}
  async function syncNativePolicy(){if(!window.VaultNetwork)return networkInfo();const net=await networkCall({rates:{mobileUp:prefs.mobileUp,wifiUp:prefs.wifiUp,mobileDown:prefs.mobileDown,wifiDown:prefs.wifiDown,wifiOnly:prefs.network==='wifi',background:prefs.nativeBackground,auto:prefs.auto,parallel:prefs.parallel}});netCache=net;netAt=performance.now();return net;}
  async function policyAllows(){const net=await networkInfo();return navigator.onLine&&(prefs.background||!document.hidden)&&(prefs.network==='all'||net.wifi===true)&&(prefs.parallel||!net.uploading);}
  async function downloadOffline(item,ctrl,epoch,automatic,progress){
    const guard=async()=>{if(ctrl.signal.aborted||epoch!==state.epoch||!state.signedIn||!local.ready()||!navigator.onLine)return false;if(automatic)return prefs.auto&&!state.uploading&&await policyAllows();const net=await networkInfo();return prefs.parallel||!net.uploading;};
    const rate=async()=>((await networkInfo()).wifi?prefs.wifiDown:prefs.mobileDown);
    return transfer.download({item,part:local.PART,checkpoint:local.partialInfo,append:local.appendPartial,finish:local.finishPartial,discard:local.discardPartial,rate,guard,signal:ctrl.signal,progress,load:(start,end,signal)=>fetch(imgURL(item.id)+'/file',{cache:'no-store',credentials:'same-origin',signal,headers:{range:'bytes='+start+'-'+end}})});
  }

  // The service gets scoped tickets and random per-file keys, not the vault
  // password or cookie. Only encrypted pieces survive leaving the WebView.
  function downloadNativeCall(data){const task=nativeTail.then(()=>nativeRequest(window.VaultDownload,data,20000));nativeTail=task.catch(()=>{});return task;}
  const nativeSpec=j=>({jobId:j.jobId,start:j.start,total:j.item.sizeBytes});
  async function nativeStatus(jobs){return downloadNativeCall({op:'status',jobs:jobs.map(nativeSpec)});}
  function nativeActive(epoch){if(epoch!==state.epoch||!state.signedIn||!local.ready())throw Error('แอปถูกล็อก');}
  function showNativeStatus(jobs,status){
    nativeQueueRunning=status.running;nativePaused=status.paused;nativePending=new Map();
    let done=0,total=0,ready=0,active=null;
    for(const job of jobs){const row=status.jobs.find(r=>r.jobId===job.jobId);if(!row)continue;nativePending.set(job.item.id,row);done+=row.offset||0;total+=job.item.sizeBytes;if(row.offset===job.item.sizeBytes)ready++;if(row.active&&!active)active=row;}
    if(jobs.length)autoNotice=(nativePaused?'พักคิว':active?.state||(!status.running?'รอทำต่อ':'คิว Android'))+' · '+fmtBytes(done)+' / '+fmtBytes(total)+(active?.speed?' · '+active.speed+' KB/s':'')+(ready?' · รอนำเข้า '+ready+' ไฟล์':'');
    else if(!status.running)autoNotice='';
    $('nativeDownloadStatus').textContent=jobs.length?autoNotice:'ไม่มีคิวดาวน์โหลด Android';updateBadges();
  }
  async function importNativeJobs(jobs,status,epoch){
    let changed=false;
    for(const job of jobs){
      nativeActive(epoch);const row=status.jobs.find(r=>r.jobId===job.jobId);
      if(localIds.has(job.item.id)){if(!row?.active){await downloadNativeCall({op:'delete',jobId:job.jobId});await local.deleteNativeJob(job.item.id);changed=true;}continue;}
      if(!row||row.offset!==job.item.sizeBytes)continue;
      autoNotice='นำไฟล์เข้าคลังออฟไลน์ · '+job.item.name;offlineSummary();
      let saved=await local.partialInfo(job.item.id);
      if(saved&&saved.etag!==job.etag){await local.discardPartial(job.item.id);saved=null;}
      // A previous web checkpoint can be reused when it is the same object.
      if((saved?.offset||0)<job.start){await downloadNativeCall({op:'delete',jobId:job.jobId});await local.deleteNativeJob(job.item.id);changed=true;continue;}
      for(let offset=saved?.offset||0;offset<job.item.sizeBytes;){
        nativeActive(epoch);const r=await downloadNativeCall({op:'read',...nativeSpec(job),offset});nativeActive(epoch);
        const next=await local.importNativePiece(job,offset,r.data);offset=next.offset;
        if(offset===job.item.sizeBytes||offset%(4*1024*1024)===0){autoNotice='นำเข้าคลัง '+Math.floor(offset*100/job.item.sizeBytes)+'%';offlineSummary();}
      }
      const info=await local.finishPartial(job.item);nativeActive(epoch);localIds.set(info.id,info);state.localItems=[...localIds.values()];
      await downloadNativeCall({op:'delete',jobId:job.jobId});await local.deleteNativeJob(job.item.id);changed=true;
    }
    if(changed){await readLocal();nativeActive(epoch);if(localView()){collection=offlineCollection();renderCollection();}else if(onlyReady)renderCollection();else updateBadges();}
    return changed;
  }
  async function nativeTickets(ids,epoch){
    const tickets=[];for(let i=0;i<ids.length;i+=10){nativeActive(epoch);const result=await api('/api/download-tickets',{method:'POST',body:JSON.stringify({ids:ids.slice(i,i+10)})});tickets.push(...result.tickets);}return tickets;
  }
  async function queueNativeJobs(jobs,items,manual,epoch,status){
    const existing=new Map(jobs.map(j=>[j.item.id,j])),candidates=new Map(),usage=await local.usage(),requested=new Set((items||[]).map(x=>x.id));
    const result={added:0,retried:0,already:0,space:0,limit:0,unavailable:0,ready:(items||[]).filter(x=>localIds.has(x.id)).length,deferred:!!status.running,running:!!status.running,paused:!!status.paused};
    let free=availableOffline(usage),newCount=0,batchBytes=0;
    for(const job of jobs){
      nativeActive(epoch);
      if(localIds.has(job.item.id))continue;
      const saved=await local.partialInfo(job.item.id);
      free-=Math.max(0,job.item.sizeBytes-(saved?.offset||0))+Math.ceil(job.item.sizeBytes/local.PART)*28+2048;
      batchBytes+=Math.max(0,job.item.sizeBytes-job.start);
      if(status.running){
        if(requested.has(job.item.id)){result.already++;if(manual&&!job.manual)await local.saveNativeJob({...job,manual:true});}
      }else if(job.manual||prefs.auto||manual&&requested.has(job.item.id))candidates.set(job.item.id,job.item);
    }
    for(const item of items||[]){
      nativeActive(epoch);
      if(localIds.has(item.id)||existing.has(item.id)||candidates.has(item.id)||!nativeEligible(item))continue;
      if(existing.size+newCount>=100){result.limit++;continue;}
      const saved=await local.partialInfo(item.id),cost=Math.max(0,item.sizeBytes-(saved?.offset||0))+Math.ceil(item.sizeBytes/local.PART)*28+2048;
      if(cost>free){result.space++;continue;}
      const bytes=Math.max(0,item.sizeBytes-(saved?.offset||0));if(legacyNative&&batchBytes+bytes>10_000_000_000){result.limit++;continue;}
      batchBytes+=bytes;free-=cost;newCount++;candidates.set(item.id,item);
    }
    if(!candidates.size)return result;
    autoNotice='กำลังเตรียมคิว Android · '+candidates.size+' ไฟล์';offlineSummary();
    const tickets=await nativeTickets([...candidates.keys()],epoch),payload=[];
    for(const ticket of tickets){
      nativeActive(epoch);const item=candidates.get(ticket.id);if(!item||ticket.size!==item.sizeBytes)continue;
      let job=existing.get(item.id);
      if(job&&job.etag!==ticket.etag){await downloadNativeCall({op:'delete',jobId:job.jobId});await local.deleteNativeJob(item.id);job=null;}
      let saved=await local.partialInfo(item.id);
      if(saved&&(saved.etag!==ticket.etag||saved.total!==item.sizeBytes)){await local.discardPartial(item.id);saved=null;}
      if(job&&(saved?.offset||0)<job.start){await downloadNativeCall({op:'delete',jobId:job.jobId});await local.deleteNativeJob(item.id);job=null;}
      const isManual=manual&&requested.has(item.id);
      if(!job){job={item,jobId:crypto.randomUUID(),start:saved?.offset||0,etag:ticket.etag,secret:btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),manual:isManual};await local.saveNativeJob(job);}
      else if(isManual&&!job.manual){job={...job,manual:true};await local.saveNativeJob(job);}
      payload.push({...nativeSpec(job),id:item.id,etag:job.etag,secret:job.secret,manual:job.manual,ticket:ticket.ticket});
      if(existing.has(item.id))result.retried++;else result.added++;
    }
    result.unavailable=candidates.size-payload.length;
    if(!payload.length)return result;
    // Existing APKs accept a single batch. Persist new requests with their
    // encrypted metadata and start them when the active batch has ended.
    if(status.running){autoNotice='เพิ่มงานรอคิวถัดไป '+result.added+' ไฟล์';offlineSummary();return result;}
    nativeActive(epoch);await syncNativePolicy();nativeActive(epoch);await downloadNativeCall({op:'start',jobs:payload});nativeQueueRunning=true;nativePaused=false;result.paused=false;
    autoNotice='ส่งคิว Android '+payload.length+' ไฟล์ · ออกจากแอปได้';offlineSummary();return result;
  }
  async function nativePump(items=null,manual=false){
    if(!window.VaultDownload||!state.signedIn||!local.ready()||state.syncing){if(manual)throw Error('คลังยังไม่พร้อมหรือกำลังดาวน์โหลดในหน้าแอป');return;}
    const epoch=state.epoch;
    while(nativeTask){if(!manual)return;await nativeTask.catch(()=>{});nativeActive(epoch);}
    nativeActive(epoch);
    const task=(async()=>{
      try{
        let jobs=await local.nativeJobs();nativeActive(epoch);let status=await nativeStatus(jobs);nativeActive(epoch);
        showNativeStatus(jobs,status);
        if(await importNativeJobs(jobs,status,epoch)){jobs=await local.nativeJobs();status=await nativeStatus(jobs);nativeActive(epoch);showNativeStatus(jobs,status);}
        if(status.running&&!manual)return;
        if(state.offlineOnly||!navigator.onLine||!prefs.nativeBackground||!manual&&status.paused){if(manual)throw Error('ตรวจสอบเครือข่ายและการตั้งค่าดาวน์โหลดเบื้องหลัง');return;}
        if(!await canStartNativeDownload()){if(manual)throw Error('เซิร์ฟเวอร์ยังไม่พร้อมสำหรับดาวน์โหลดเบื้องหลัง');return;}
        nativeActive(epoch);
        const candidates=manual?items:prefs.auto&&catalog?[...catalog.map.values()]:[];
        if(!manual&&!prefs.auto&&!jobs.some(j=>j.manual))return;
        const result=await queueNativeJobs(jobs,candidates,manual,epoch,status);
        if(result.added||result.retried){jobs=await local.nativeJobs();nativeActive(epoch);status=await nativeStatus(jobs);nativeActive(epoch);showNativeStatus(jobs,status);}
        return result;
      }catch(err){if(epoch===state.epoch&&state.signedIn){autoNotice='คิว Android · '+err.message;offlineSummary();}if(manual)throw err;}
    })();
    nativeTask=task;try{return await task;}finally{if(nativeTask===task)nativeTask=null;}
  }
  $('nativeDownloadPause').onclick=async()=>{if(state.syncing){autoController?.abort();return;}try{await downloadNativeCall({op:'pause',paused:!nativePaused});nativePaused=!nativePaused;offlineSummary();if(!nativePaused)void nativePump();}catch(e){toast(e.message);}};
  setInterval(()=>{if(window.VaultDownload&&state.signedIn&&local.ready()&&!state.syncing&&!state.uploading)void nativePump();},5000);

  async function reconcileAndAuto(){if(!state.signedIn||!catalog||!local.ready()||state.offlineOnly)return;const e=state.epoch;try{let changed=false;for(const item of state.localItems){const remote=catalog.map.get(item.id);if(item.pendingUpload&&remote&&remote.sizeBytes===item.sizeBytes&&remote.mime===item.mime){await local.confirm(remote);changed=true;}}if(changed&&e===state.epoch){await readLocal();updateBadges();}}catch{}if(e===state.epoch)void autoDownload();}
  async function autoDownload(){if(window.VaultDownload&&prefs.nativeBackground&&await canStartNativeDownload()){if(!state.syncing&&!state.uploading)void nativePump();return;}if(window.VaultDownload&&(nativePending.size||nativeTask))return;if(autoBusy||state.syncing||state.uploading||!state.signedIn||state.offlineOnly||!local.ready()||!prefs.auto||!catalog||!navigator.onLine)return;autoBusy=true;const e=state.epoch;let monitor,ownsSync=false;
    try{if(!await policyAllows()){autoNotice=(await networkInfo()).uploading&&!prefs.parallel?'พักระหว่างอัปโหลด':prefs.network==='wifi'?'รอ Wi-Fi ที่ตรวจสอบได้':'พักตามเครือข่ายหรือสถานะแอป';return;}if(state.syncing||e!==state.epoch||state.uploading||!prefs.auto)return;state.syncing=true;ownsSync=true;autoNotice='กำลังเก็บไฟล์';offlineSummary();
      for(const item of catalog.map.values()){if(e!==state.epoch||!prefs.auto||state.uploading||!await policyAllows())break;if(localIds.has(item.id)||!eligibleOffline(item))continue;const u=await local.usage(),pending=await local.partialInfo(item.id);if(item.sizeBytes-(pending?.offset||0)>availableOffline(u)){autoNotice='พื้นที่เต็ม';break;}
        autoController=new AbortController();const ctrl=autoController;monitor=setInterval(()=>{void policyAllows().then(ok=>{if(!ok||!prefs.auto||e!==state.epoch)ctrl.abort();});},2500);
        try{const info=await downloadOffline(item,ctrl,e,true,(n,total,kbps)=>{if(e===state.epoch){autoNotice='บันทึก '+Math.round(n*100/total)+'% · '+kbps.toFixed(1)+' KB/s';offlineSummary();}});if(e!==state.epoch)break;localIds.set(item.id,info);state.localItems=[...localIds.values()];if(onlyReady&&!localView())renderCollection();else updateBadges();}catch(err){if(e===state.epoch)autoNotice=ctrl.signal.aborted||err.name==='AbortError'?'พัก · บันทึกส่วนที่โหลดแล้ว':'พัก: '+err.message;break;}finally{clearInterval(monitor);autoController=null;}
      }
      if(autoNotice==='กำลังเก็บไฟล์'||autoNotice.startsWith('บันทึก '))autoNotice='ตรวจสอบไฟล์แล้ว';
    }catch(err){if(e===state.epoch)autoNotice='พัก: '+err.message;}finally{clearInterval(monitor);autoBusy=false;if(e===state.epoch){if(ownsSync)state.syncing=false;offlineSummary();if(localView()){collection=offlineCollection();renderCollection();}}}
  }
  navigator.connection?.addEventListener?.('change',()=>{netCache=null;if(prefs.network==='wifi'&&autoBusy)autoController?.abort();void autoDownload();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&!prefs.background)autoController?.abort();else if(!document.hidden)void autoDownload();});
  setInterval(()=>void reconcileAndAuto(),60000);
  async function settingsMeter(){if(!local.ready())return;const q=await local.usage();$('localUsage').textContent=fmtBytes(q.bytes+q.partialBytes);$('localFree').textContent=Number.isFinite(q.availableBytes)?'พื้นที่ที่ระบบอนุญาตให้ใช้เพิ่ม (ประมาณ) '+fmtBytes(q.availableBytes):'ใช้พื้นที่ตามที่ระบบอนุญาต';$('coverUsage').textContent='ภาพปก '+fmtBytes(q.coverBytes);$('partialUsage').textContent='ส่วนดาวน์โหลดที่ยังไม่เสร็จ '+fmtBytes(q.partialBytes);$('clearPartials').disabled=(!q.partialBytes&&!nativePending.size)||state.syncing||!!nativeTask;let persisted=false;try{persisted=await navigator.storage?.persisted?.();}catch{}$('persistStatus').textContent=persisted?'ได้รับสิทธิ์เก็บข้อมูลถาวรแล้ว':'ยังไม่รับประกันว่าจะเก็บข้อมูลได้เมื่อพื้นที่เครื่องเหลือน้อย';const net=await networkInfo(true);$('networkStatus').textContent=net.wifi?'ตรวจพบ Wi-Fi':'ยังยืนยัน Wi-Fi ไม่ได้ · โหมดเฉพาะ Wi-Fi จะไม่ดาวน์โหลดอัตโนมัติ';const down=net.wifi?prefs.wifiDown:prefs.mobileDown,up=net.wifi?prefs.wifiUp:prefs.mobileUp;$('rateStatus').textContent=(net.wifi?'Wi-Fi':'เน็ตมือถือ / ไม่ทราบเครือข่าย')+' · ลง '+(down?down+' KB/s':'ไม่จำกัด')+' · ขึ้น '+(up?up+' KB/s':'ไม่จำกัด')+(net.limiter?' · รองรับ Android':' · จำกัดดาวน์โหลดเท่านั้นในแอปรุ่นนี้');}
  const rateKeys=['mobileDown','mobileUp','wifiDown','wifiUp'];
  function reflectPreset(profile){const select=$(profile+'Preset'),value=$(profile+'Down').value+','+$(profile+'Up').value;select.value=[...select.options].some(x=>x.value===value)?value:'custom';syncChoice(select);}
  for(const profile of ['mobile','wifi']){for(const suffix of ['Down','Up'])$(profile+suffix).oninput=()=>reflectPreset(profile);$(profile+'Preset').onchange=()=>{const choice=$(profile+'Preset').value;if(choice==='custom')return;const [down,up]=choice.split(',');$(profile+'Down').value=down;$(profile+'Up').value=up;};}
  function readRates(){const rates={};for(const k of rateKeys){const raw=$(k).value.trim(),n=Number(raw);if(!raw||!Number.isInteger(n)||n<0||n>100000)throw Error('กำหนดความเร็ว 0 ถึง 100000 KB/s เป็นจำนวนเต็ม');rates[k]=n;}return rates;}
  async function openOfflineSettings(){
    const dialog=$('offlineSettingsDialog'),epoch=state.epoch,loadId=++settingsLoadId;
    const controls=[...dialog.querySelectorAll('input,select,button:not([data-close])')];
    controls.forEach(el=>el.disabled=true);dialog.setAttribute('aria-busy','true');
    message('offlineSettingsStatus','กำลังโหลดการตั้งค่า…');openDialog('offlineSettingsDialog');renderCompatibility();
    if(!state.offlineOnly)void checkCapabilities(true);
    try{
      if(!local.ready())throw Error('คลังออฟไลน์ยังล็อกอยู่ กรุณาเข้าสู่ระบบด้วยรหัสผ่านเดิมเพื่อแก้การตั้งค่า');
      const loaded=await local.settings();
      if(epoch!==state.epoch||loadId!==settingsLoadId)return;
      prefs=loaded;
      for(const [id,k] of [['prefCover','cover'],['prefAuto','auto'],['prefBackground',window.VaultDownload?'nativeBackground':'background'],['prefKeepUpload','keepUpload'],['prefParallel','parallel']])$(id).checked=prefs[k];
      for(const k of rateKeys)$(k).value=String(prefs[k]);reflectPreset('mobile');reflectPreset('wifi');
      for(const n of document.querySelectorAll('[name=offlineNetwork]'))n.checked=n.value===prefs.network;
      controls.forEach(el=>el.disabled=false);message('offlineSettingsStatus');renderCompatibility();
      $('nativeDownloadStatus').textContent=window.VaultDownload?(nativePending.size?autoNotice:'ไม่มีคิวดาวน์โหลด Android'): 'รุ่นนี้ดาวน์โหลดได้ขณะเปิดคลังไว้';
      await settingsMeter();
    }catch(err){if(epoch===state.epoch&&loadId===settingsLoadId){message('offlineSettingsStatus','โหลดการตั้งค่าไม่ครบ: '+err.message);}}
    finally{if(loadId===settingsLoadId)dialog.removeAttribute('aria-busy');}
  }
  $('offlineSettings').onclick=openOfflineSettings;$('serverUpdateDetails').onclick=openOfflineSettings;
  $('saveOfflineSettings').onclick=async()=>{
    const b=$('saveOfflineSettings'),epoch=state.epoch;
    if(b.disabled)return;
    b.disabled=true;lockDialog('offlineSettingsDialog',true);
    try{
      prefs=await local.setSettings({cover:$('prefCover').checked,auto:$('prefAuto').checked,background:!window.VaultDownload&&$('prefBackground').checked,nativeBackground:window.VaultDownload?$('prefBackground').checked:prefs.nativeBackground,keepUpload:$('prefKeepUpload').checked,network:document.querySelector('[name=offlineNetwork]:checked')?.value,parallel:$('prefParallel').checked,...readRates()});
      if(epoch!==state.epoch)return;
      if(autoBusy&&!prefs.auto)autoController?.abort();
      autoNotice='';offlineSummary();closeDialog('offlineSettingsDialog');toast('บันทึกการตั้งค่าแล้ว');
      // The local transaction has completed. Do not hold the settings dialog open
      // while the native bridge or earlier queued network queries are slow.
      void syncNativePolicy().then(()=>{if(epoch===state.epoch&&state.signedIn)void autoDownload();}).catch(()=>{if(epoch===state.epoch&&state.signedIn){toast('บันทึกในเว็บแล้ว · ยังส่งค่าไป Android ไม่สำเร็จ');void autoDownload();}});
    }catch(err){if(epoch===state.epoch)message('offlineSettingsStatus',err.message);}
    finally{lockDialog('offlineSettingsDialog',false);b.disabled=false;}
  };
  $('persistLocal').onclick=async()=>{try{const ok=await navigator.storage?.persist?.();await settingsMeter();message('offlineSettingsStatus',ok?'เปิดการเก็บข้อมูลถาวรแล้ว':'อุปกรณ์ไม่อนุญาตหรือยังไม่รองรับ');}catch(err){message('offlineSettingsStatus',err.message);}};
  $('showOfflineFiles').onclick=async()=>{closeDialog('offlineSettingsDialog');state.album=localAlbum;onlyReady=false;$('onlyReady').checked=false;await readLocal();drawAlbums();await load(true);};
  $('clearPartials').onclick=()=>{if(state.syncing){toast('พักดาวน์โหลดก่อนลบส่วนที่ยังไม่เสร็จ');return;}action({title:'ลบส่วนดาวน์โหลดที่ยังไม่เสร็จ?',text:'ไฟล์ที่พร้อมออฟไลน์และไฟล์บนคลาวด์จะไม่ถูกลบ หากเริ่มดาวน์โหลดอีกครั้งจะเริ่มจากต้นไฟล์',button:'ลบส่วนที่ค้าง',danger:true,run:async()=>{if(state.syncing||nativeTask)throw Error('กำลังดาวน์โหลด กรุณาพักก่อน');if(window.VaultDownload){await downloadNativeCall({op:'clear'});for(const job of await local.nativeJobs())await local.deleteNativeJob(job.item.id);nativePending.clear();nativeQueueRunning=false;nativePaused=false;}await local.clearPartials();autoNotice='';message('offlineManualStatus');offlineSummary();await settingsMeter();toast('ลบส่วนดาวน์โหลดที่ค้างแล้ว');}});};
  $('clearCovers').onclick=()=>action({title:'ลบภาพปกในเครื่อง?',text:'ลบเฉพาะภาพปกที่เข้ารหัส ไม่กระทบไฟล์เต็มหรือคลาวด์ หากยังเปิดเก็บภาพปก ระบบจะสร้างใหม่เมื่อเปิดดู',button:'ลบภาพปก',danger:true,run:async()=>{await local.clearCovers();covers.clear();revokeThumbs();cloudQueue=[];$('grid').replaceChildren();await readLocal();if(localView())collection=offlineCollection();renderCollection();await settingsMeter();toast('ลบภาพปกแล้ว');}});
  let currentProject='',projectBusy=false;
  const projectPath=id=>'/api/projects/'+encodeURIComponent(id);
  const projectNode=(tag,txt,cls)=>{const el=document.createElement(tag);if(txt!==undefined)el.textContent=txt;if(cls)el.className=cls;return el;};
  function projectButton(txt,fn,cls){const b=projectNode('button',txt,cls);b.type='button';b.onclick=fn;return b;}
  function projectStatus(txt=''){message('projectStatus',txt);}
  function projectSetBusy(b){projectBusy=b;lockDialog('projectsDialog',b);for(const el of $('projectsDialog').querySelectorAll('button,input'))el.disabled=b;}
  async function projectTask(fn){
    if(projectBusy||!state.signedIn||state.offlineOnly)return;
    const epoch=state.epoch;projectSetBusy(true);projectStatus();
    try{await fn();}catch(e){if(epoch===state.epoch)projectStatus(e.message);}
    finally{projectSetBusy(false);}
  }
  async function listProjects(){
    currentProject='';const data=await api('/api/projects');$('projectList').replaceChildren();hidden('projectDetail',true);hidden('projectCreate',false);hidden('projectList',false);
    for(const p of data.projects){
      const card=projectNode('article',undefined,'project-card');
      card.append(projectNode('strong',p.name),projectNode('p',p.count+' เวอร์ชัน · '+fmtBytes(p.totalBytes),'muted'));
      const actions=projectNode('div',undefined,'project-row');
      actions.append(projectButton('เปิดโปรเจกต์',()=>projectTask(()=>showProject(p.id))));
      if(p.latest)actions.append(projectDownload(p.id,p.latest,'โหลดล่าสุด'));
      card.append(actions);$('projectList').append(card);
    }
    if(!data.projects.length)$('projectList').append(projectNode('p','ยังไม่มีโปรเจกต์','muted'));
  }
  function projectDownload(id,v,label){
    const a=projectNode('a',label,'button primary');a.href=projectPath(id)+'/files/'+encodeURIComponent(v.id);a.download=v.name;return a;
  }
  async function showProject(id){
    const p=await api(projectPath(id));currentProject=id;
    hidden('projectCreate',true);hidden('projectList',true);hidden('projectDetail',false);
    $('projectDetailName').textContent=p.name;$('projectUsage').textContent=fmtBytes(p.totalBytes)+' / 100 MB · '+p.versions.length+' เวอร์ชัน'+(p.totalBytes>p.limitBytes?' · เก็บเฉพาะไฟล์ล่าสุดที่เกิน 100 MB':'');
    $('projectUsageBar').value=Math.min(p.totalBytes,p.limitBytes);
    $('projectVersions').replaceChildren();
    for(const v of p.versions){
      const card=projectNode('article',undefined,'project-card');
      const latest=v.id===p.latestId;
      card.append(projectNode('strong',(latest?'ล่าสุด · ':'')+v.name),projectNode('p',fmtBytes(v.sizeBytes)+' · '+new Date(v.createdAt).toLocaleString('th-TH'),'muted'));
      const actions=projectNode('div',undefined,'project-row');
      actions.append(projectDownload(id,v,latest?'โหลดล่าสุด':'ดาวน์โหลด'),projectButton('ลบไฟล์',async()=>{const epoch=state.epoch;if(await askConfirm('ลบไฟล์ '+v.name+' ถาวร?','ลบไฟล์',true)&&epoch===state.epoch&&state.signedIn)projectTask(async()=>{await api(projectPath(id)+'/files/'+encodeURIComponent(v.id),{method:'DELETE'});await showProject(id);await loadStorage();projectStatus('ลบไฟล์แล้ว');});},'danger'));
      card.append(actions);$('projectVersions').append(card);
    }
    if(!p.versions.length)$('projectVersions').append(projectNode('p','ยังไม่มีไฟล์ในโปรเจกต์','muted'));
    $('projectPassword').value='';
  }
  $('openProjects').onclick=()=>{if(state.offlineOnly||!navigator.onLine){toast('คลังโปรเจกต์ต้องเชื่อมต่ออินเทอร์เน็ต');return;}openDialog('projectsDialog');projectTask(listProjects);};
  $('projectBack').onclick=()=>projectTask(listProjects);
  $('projectCreate').onsubmit=e=>{e.preventDefault();projectTask(async()=>{
    const p=await api('/api/projects',{method:'POST',body:JSON.stringify({name:$('projectName').value})});$('projectName').value='';await showProject(p.id);
  });};
  $('projectDelete').onsubmit=async e=>{e.preventDefault();const epoch=state.epoch,idBefore=currentProject;if(projectBusy||!currentProject||!await askConfirm('ลบโปรเจกต์และไฟล์ทุกเวอร์ชันถาวร?','ลบโปรเจกต์',true)||epoch!==state.epoch||currentProject!==idBefore||projectBusy)return;
    const id=currentProject,password=$('projectPassword').value;$('projectPassword').value='';
    projectTask(async()=>{await api(projectPath(id),{method:'DELETE',body:JSON.stringify({password})});await listProjects();await loadStorage();projectStatus('ลบโปรเจกต์แล้ว');});
  };
  $('projectUpload').onsubmit=e=>{e.preventDefault();const file=$('projectFile').files[0],id=currentProject;if(!file||!id)return;
    projectTask(async()=>{
      const epoch=state.epoch,progress=$('projectProgress');let path='';
      hidden('projectProgress',false);progress.max=file.size;progress.value=0;
      try{
        const init=await api(projectPath(id)+'/uploads',{method:'POST',body:JSON.stringify({name:file.name,size:file.size})});
        path=projectPath(id)+'/uploads/'+init.expiry+'/'+init.uploadId;
        const call=(action,index,body)=>api(path+'?action='+action+(index===undefined?'':'&index='+index),{method:'POST',...(body?{body,headers:{'content-type':'application/octet-stream'}}:{})});
        const count=Math.ceil(file.size/init.chunkSize);
        for(let i=0;i<count;i++){
          if(epoch!==state.epoch)throw Error('แอปถูกล็อก');
          const end=Math.min(file.size,(i+1)*init.chunkSize);
          projectStatus('กำลังอัปโหลด '+file.name+' · '+Math.round(i*100/count)+'%');
          const result=await call('part',i,file.slice(i*init.chunkSize,end));if(result.next!==i+1)throw Error('ยืนยันส่วนไฟล์ไม่สำเร็จ');progress.value=end;
        }
        const done=await call('finish');if(!done.completed)throw Error('บันทึกไฟล์ไม่สำเร็จ');
        path='';$('projectFile').value='';await showProject(id);await loadStorage();projectStatus('บันทึกเวอร์ชันล่าสุดแล้ว · ลบไฟล์เก่า '+done.removed+' ไฟล์');
      }catch(e){if(path&&epoch===state.epoch&&state.signedIn)try{await api(path+'?action=cancel',{method:'POST'});}catch{}throw e;}
      finally{hidden('projectProgress',true);}
    });
  };
  $('projectFile').addEventListener('click',()=>{pickerUntil=Date.now()+120000;});
  for(const type of ['change','cancel'])$('projectFile').addEventListener(type,()=>{pickerUntil=Date.now()+1500;});
  window.addEventListener('vault-locked',()=>{currentProject='';$('projectList').replaceChildren();$('projectVersions').replaceChildren();$('projectDetailName').textContent='';$('projectUsage').textContent='';$('projectName').value='';$('projectPassword').value='';$('projectFile').value='';projectStatus();hidden('projectDetail',true);});

  window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installEvent=e;hidden('installApp',false);});
  $('installApp').onclick=async()=>{closeMenus();if(!installEvent)return;await installEvent.prompt();installEvent=null;hidden('installApp',true);};
  window.addEventListener('appinstalled',()=>{installEvent=null;hidden('installApp',true);});
  // APK assets use a versioned same-origin namespace; an old web worker must
  // never replace their HTML/JS with its cached remote shell.
  if(!bundledShell&&'serviceWorker' in navigator){
    let hadController=!!navigator.serviceWorker.controller, reloadForUpdate=false;
    navigator.serviceWorker.addEventListener('controllerchange',()=>{
      if(hadController&&!state.signedIn&&!reloadForUpdate){reloadForUpdate=true;location.reload();}
      else if(hadController&&state.signedIn)toast('มีเว็บรุ่นใหม่ · เปิดแอปใหม่เพื่ออัปเดต');
      hadController=true;
    });
    navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).then(reg=>{
      const applyWhenLocked=()=>{if(!state.signedIn&&!$('loginButton').disabled&&reg.waiting)reg.waiting.postMessage({type:'VAULT_ACTIVATE'});};
      window.addEventListener('vault-locked',applyWhenLocked);applyWhenLocked();reg.addEventListener('updatefound',()=>{const worker=reg.installing;worker?.addEventListener('statechange',()=>{if(worker.state==='installed')applyWhenLocked();});});reg.update().catch(()=>{});
    }).catch(()=>{});
  }
  $('files').addEventListener('click',()=>{pickerUntil=Date.now()+120000;});
  for(const type of ['change','cancel'])$('files').addEventListener(type,()=>{pickerUntil=Date.now()+1500;});
  document.addEventListener('visibilitychange',()=>{
    // Native 1.0.3+ owns the picker grace and security lifecycle; avoid a second two-minute timer.
    if(nativeAndroid()&&nativeCode>=20)return;
    if(!standalone())return;
    if(document.hidden){hiddenAt=Date.now();if((state.signedIn||$('loginButton').disabled)&&Date.now()>pickerUntil)lockApp();}
    else if((state.signedIn||$('loginButton').disabled)&&hiddenAt&&Date.now()>pickerUntil)lockApp();
    if(!document.hidden)hiddenAt=0;
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)previewStop?.();else if(state.signedIn&&!previewsPaused()){mountVideoCovers();void pumpCovers();pumpPhotos();}});
  window.addEventListener('vault-native-lock',()=>{lockApp();});
  window.addEventListener('pagehide',()=>{if(state.signedIn)lockApp();});
  window.addEventListener('offline',async()=>{autoController?.abort();if(!state.signedIn)return;state.offlineOnly=true;state.album=localAlbum;document.querySelectorAll('dialog[open]').forEach(d=>d.close());await readLocal().catch(()=>{});drawAlbums();await load(true);});
  window.addEventListener('online',async()=>{if(!state.signedIn)return;if(state.offlineOnly&&state.onlineSession){const e=state.epoch;state.offlineOnly=false;try{invalidateGallery();await loadAlbums();if(e!==state.epoch)return;await ensureCatalog();await load(true);await loadStorage();void reconcileAndAuto();}catch(err){if(e===state.epoch&&state.signedIn){state.offlineOnly=true;drawAlbums();await load(true);toast('เชื่อมต่อคลาวด์ไม่ได้ · เข้าสู่ระบบใหม่');}}}else if(!state.offlineOnly){$('refresh').click();void autoDownload();}if(state.signedIn)networkUI();});
  let polling=false;
  setInterval(async()=>{
    if(polling||bulkBusy||!state.signedIn||state.offlineOnly||localView()||!navigator.onLine||document.hidden||state.loading||state.uploading||state.syncing||document.querySelector('dialog[open]'))return;
    const g=state.generation,e=state.epoch,rev=catalogRevision,album=state.album;polling=true;
    try{
      const data=await api('/api/images?limit=40');
      if(g!==state.generation||e!==state.epoch||rev!==catalogRevision||!state.signedIn)return;
      if(!catalog||catalog.first!==catalogFingerprint(data.items||[])){
        invalidateGallery();await load(true);return;
      }
      // A membership edit from another device may not change the all-files list.
      if(album){
        const old=memberCache.get(album);memberCache.delete(album);
        const fresh=await ensureMembers(album);
        if(g!==state.generation||e!==state.epoch||rev!==catalogRevision)return;
        if(!old||old.size!==fresh.size||[...fresh].some(id=>!old.has(id))){updateCollection(catalog,album,fresh);renderCollection();}
      }
    }catch{}finally{polling=false;}
  },60000);
  // Never restore the UI from a server cookie: every new launch asks for the password.
  if(!navigator.onLine)$('offlineLoginNote').textContent='ออฟไลน์ · ใช้รหัสเดิมเพื่อปลดล็อกไฟล์ในเครื่อง';

},{once:true});
