(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const state={items:[],albums:[],album:'',cursor:null,query:'',generation:0,epoch:0,loading:false,uploading:false,signedIn:false,view:'',member:'',files:[],action:null,storage:null};
  const imgURL=id=>'/api/images/'+encodeURIComponent(id);
  const albumURL=id=>'/api/albums/'+encodeURIComponent(id);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmtBytes=n=>{let v=Number(n)||0,i=0,u=['B','KB','MB','GB','TB'];while(v>=1024&&i<u.length-1){v/=1024;i++;}return v.toFixed(i?1:0)+' '+u[i];};
  const video=x=>String(x?.mime||'').startsWith('video/');
  const fileType=f=>f.type||({mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'}[f.name.split('.').pop().toLowerCase()]||'');
  function clearVideo(){const v=$('viewerVideo');v.pause();v.removeAttribute('src');v.load();hidden('viewerVideo',true);}
  function fmtGB(n){return (n/1e9).toFixed(3)+' GB';}
  async function loadStorage(){
    if(!state.signedIn)return;
    try{const q=await api('/api/storage');state.storage=q;$('storageLabel').textContent=fmtGB(q.usedBytes)+' / 9.99 GB';$('storageProgress').value=q.usedBytes;$('storageBox').dataset.full=String(q.remainingBytes<=0);$('storageNote').textContent=q.remainingBytes>0?'เหลือ '+fmtGB(q.remainingBytes)+' · สำรอง 10 MB':'พื้นที่เต็ม · ลบไฟล์ก่อนอัปโหลด';}
    catch(e){if(state.signedIn){state.storage=null;$('storageLabel').textContent='ตรวจสอบไม่ได้';$('storageNote').textContent=e.message;}}
  }
  const fmtDate=n=>n?new Date(n).toLocaleString('th-TH'):'ไม่ทราบวันที่';
  const hidden=(id,value)=>$(id).classList.toggle('hidden',value);
  const message=(id,text='')=>{$(id).textContent=text;hidden(id,!text);};
  let toastTimer;
  function toast(text){clearTimeout(toastTimer);$('toastText').textContent=text;hidden('toast',false);toastTimer=setTimeout(()=>hidden('toast',true),5500);}
  $('toastClose').onclick=()=>hidden('toast',true);
  function closeMenus(){document.querySelectorAll('details.menu[open]').forEach(m=>m.open=false);}
  document.addEventListener('click',e=>{document.querySelectorAll('details.menu[open]').forEach(m=>{if(!m.contains(e.target))m.open=false;});});
  document.querySelectorAll('details.menu').forEach(m=>m.addEventListener('toggle',()=>{if(m.open)document.querySelectorAll('details.menu[open]').forEach(n=>{if(n!==m)n.open=false;});}));
  function openDialog(id){closeMenus();if(!$(id).open)$(id).showModal();}
  function closeDialog(id){if($(id).open)$(id).close();}
  function lockDialog(id,locked){$(id).dataset.busy=locked?'1':'';}
  for(const d of document.querySelectorAll('dialog')){
    d.addEventListener('cancel',e=>{if(d.dataset.busy==='1')e.preventDefault();});
  }
  document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{if($(b.dataset.close).dataset.busy!=='1')closeDialog(b.dataset.close);});
  function resetSession(){
    state.signedIn=false;state.epoch++;state.generation++;state.loading=false;state.items=[];state.albums=[];state.album='';state.cursor=null;state.view='';state.member='';state.query='';state.files=[];state.action=null;state.storage=null;clearVideo();
    document.querySelectorAll('dialog[open]').forEach(d=>d.close());closeMenus();$('viewerImage').removeAttribute('src');$('viewerDownload').removeAttribute('href');$('viewerName').textContent='';$('viewerMeta').textContent='';$('viewerDetails').textContent='';
    for(const id of ['grid','albums','uploadAlbum','memberAlbum'])$(id).replaceChildren();
    $('search').value='';$('files').value='';$('actionInput').value='';$('actionText').textContent='';$('actionTitle').textContent='';$('fileSummary').textContent='ยังไม่ได้เลือกไฟล์';message('uploadStatus');message('actionError');message('memberError');hidden('toast',true);hidden('appView',true);hidden('loginView',false);
  }
  async function api(path,options={}){
    const epoch=state.epoch;
    const response=await fetch(path,{credentials:'same-origin',...options,headers:{...(typeof options.body==='string'?{'content-type':'application/json'}:{}),...(options.headers||{})}});
    const data=await response.json().catch(()=>({}));
    if(epoch!==state.epoch)throw Error('เซสชันเปลี่ยนแล้ว');
    if(response.status===401){resetSession();throw Error(data.error||'กรุณาเข้าสู่ระบบ');}
    if(!response.ok)throw Error(data.error||'HTTP '+response.status);
    return data;
  }
  function selectOptions(el,all,selected){
    el.replaceChildren();if(all)el.add(new Option('ไม่ระบุอัลบั้ม',''));
    for(const a of state.albums)el.add(new Option(a.name,a.id));
    if([...el.options].some(o=>o.value===selected))el.value=selected;
  }
  function drawAlbums(){
    $('albums').replaceChildren();
    for(const a of [{id:'',name:'ภาพทั้งหมด'},...state.albums]){
      const b=document.createElement('button');b.type='button';b.textContent=a.name;b.setAttribute('aria-pressed',String(a.id===state.album));
      b.onclick=()=>{if(state.album===a.id)return;state.album=a.id;drawAlbums();load(true);};$('albums').append(b);
    }
    $('collectionTitle').textContent=state.albums.find(a=>a.id===state.album)?.name||'ภาพทั้งหมด';hidden('albumMenu',!state.album);
  }
  async function loadAlbums(){
    const epoch=state.epoch;let cursor=null,items=[];
    do{const data=await api('/api/albums'+(cursor?'?cursor='+encodeURIComponent(cursor):''));items.push(...(data.items||[]));cursor=data.cursor;}while(cursor);
    if(!state.signedIn||epoch!==state.epoch)return;
    state.albums=items.sort((a,b)=>a.name.localeCompare(b.name,'th'));if(state.album&&!items.some(a=>a.id===state.album))state.album='';drawAlbums();
  }
  const shown=()=>state.items.filter(x=>[x.name,x.prompt,x.model,x.provider].join(' ').toLowerCase().includes(state.query.toLowerCase()));
  function draw(){
    const items=shown();$('count').textContent=state.items.length.toLocaleString('th-TH');$('bytes').textContent=fmtBytes(state.items.reduce((n,x)=>n+(Number(x.sizeBytes)||0),0));
    $('grid').innerHTML=items.map(x=>video(x)?'<button type="button" class="photo video" data-view="'+esc(x.id)+'" aria-label="เล่น '+esc(x.name)+'"><span class="video-tile"><svg aria-hidden="true"><use href="#i-play"/></svg></span><span class="photo-name">'+esc(x.name)+'</span><span class="video-label">วิดีโอ</span></button>':'<button type="button" class="photo" data-view="'+esc(x.id)+'" aria-label="เปิด '+esc(x.name)+'"><img loading="lazy" decoding="async" src="'+imgURL(x.id)+'/file" alt="'+esc(x.name)+'"><span class="photo-name">'+esc(x.name)+'</span></button>').join('');
    hidden('empty',state.loading||items.length>0);$('emptyTitle').textContent=state.query?'ไม่พบภาพที่ค้นหา':'ยังไม่มีภาพ';$('emptyText').textContent=state.cursor?'ลองโหลดภาพเพิ่มเติม':state.query?'ลองเปลี่ยนคำค้นหา':'เพิ่มภาพเข้าในคลังของคุณ';hidden('emptyUpload',!!state.query||!!state.cursor);
    hidden('more',!state.cursor);$('more').disabled=state.loading;
  }
  async function load(reset=false){
    if(!state.signedIn||(state.loading&&!reset))return;
    if(reset){state.generation++;state.items=[];state.cursor=null;}
    const gen=state.generation,album=state.album;state.loading=true;draw();message('status','กำลังโหลดภาพ…');
    try{
      const q=new URLSearchParams({limit:'60',...(state.cursor?{cursor:state.cursor}:{})});
      const data=await api((album?albumURL(album)+'/images':'/api/images')+'?'+q);
      if(gen!==state.generation)return;
      const known=new Set(state.items.map(x=>x.id));state.items.push(...(data.items||[]).filter(x=>!known.has(x.id)));state.cursor=data.cursor||null;message('status');
    }catch(e){if(gen===state.generation)message('status',e.message);}
    finally{if(gen===state.generation){state.loading=false;draw();}}
  }
  async function enter(){state.signedIn=true;hidden('loginView',true);hidden('appView',false);try{await loadAlbums();await load(true);await loadStorage();}catch(e){if(state.signedIn)message('status',e.message);}}
  $('loginForm').onsubmit=async e=>{e.preventDefault();$('loginButton').disabled=true;message('loginError');try{await api('/api/login',{method:'POST',body:JSON.stringify({password:$('password').value})});$('password').value='';await enter();}catch(e){message('loginError',e.message);}finally{$('loginButton').disabled=false;}};
  $('logout').onclick=async()=>{closeMenus();if(state.uploading)return;try{await api('/api/logout',{method:'POST'});resetSession();}catch(e){if(state.signedIn)toast(e.message);}};
  $('refresh').onclick=async()=>{closeMenus();try{await loadAlbums();await load(true);await loadStorage();}catch(e){if(state.signedIn)toast(e.message);}};
  $('more').onclick=()=>load();$('search').oninput=()=>{state.query=$('search').value;draw();};
  function action({title,text='',name,button='บันทึก',danger=false,run}){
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
  function setFiles(files){state.files=[...files];$('fileSummary').textContent=state.files.length?state.files.length+' ไฟล์ · '+fmtBytes(state.files.reduce((n,f)=>n+f.size,0))+'\n'+state.files.slice(0,4).map(f=>f.name).join('\n')+(state.files.length>4?'\nและอีก '+(state.files.length-4)+' ไฟล์':''):'ยังไม่ได้เลือกไฟล์';$('uploadButton').disabled=!state.files.length||state.uploading;}
  function openUpload(){if(!state.uploading){$('files').value='';setFiles([]);selectOptions($('uploadAlbum'),true,state.album);hidden('uploadProgress',true);message('uploadStatus');}openDialog('uploadPanel');}
  $('toggleUpload').onclick=openUpload;$('emptyUpload').onclick=openUpload;$('files').onchange=()=>setFiles($('files').files);
  $('cancelUpload').onclick=()=>{if(!state.uploading)closeDialog('uploadPanel');};
  const drop=$('dropzone');
  drop.ondragover=e=>{e.preventDefault();if(!state.uploading)drop.classList.add('drag');};
  drop.ondragleave=()=>drop.classList.remove('drag');
  drop.ondrop=e=>{e.preventDefault();drop.classList.remove('drag');if(!state.uploading)setFiles(e.dataTransfer.files);};
  $('uploadForm').onsubmit=async e=>{
    e.preventDefault();if(state.uploading||!state.files.length)return;
    const files=[...state.files],album=$('uploadAlbum').value,epoch=state.epoch;state.uploading=true;lockDialog('uploadPanel',true);
    for(const id of ['files','uploadAlbum','uploadButton','cancelUpload','logout'])$(id).disabled=true;
    const progress=$('uploadProgress');progress.max=files.length;progress.value=0;hidden('uploadProgress',false);let ok=0,failed=[],retry=[];
    try{
      for(const [i,file] of files.entries()){
        if(epoch!==state.epoch||!state.signedIn)break;
        message('uploadStatus','กำลังอัปโหลด '+(i+1)+'/'+files.length+' · '+file.name);
        try{
          const mime=fileType(file);if(!['image/png','image/jpeg','image/webp','video/mp4','video/webm','video/quicktime'].includes(mime))throw Error('ไม่รองรับชนิดไฟล์');
          if(!file.size||file.size>50*1024*1024)throw Error('ขนาดไฟล์ไม่ถูกต้อง (สูงสุด 50 MB)');
          const result=await api('/api/images'+(album?'?album='+encodeURIComponent(album):''),{method:'POST',body:file,headers:{'content-type':mime,'x-image-name':encodeURIComponent(file.name)}});
          ok++;if(result.warning)failed.push(file.name+': '+result.warning);
        }catch(e){failed.push(file.name+': '+e.message);retry.push(file);}
        progress.value=i+1;
      }
      if(epoch===state.epoch&&state.signedIn){$('files').value='';setFiles(retry);message('uploadStatus','บันทึกสำเร็จ '+ok+'/'+files.length+(failed.length?'\n'+failed.join('\n'):''));
        await load(true);await loadStorage();if(!failed.length){closeDialog('uploadPanel');toast('อัปโหลดสำเร็จ '+ok+' ไฟล์');}}
    }finally{state.uploading=false;lockDialog('uploadPanel',false);for(const id of ['files','uploadAlbum','cancelUpload','logout'])$(id).disabled=false;$('uploadButton').disabled=!state.files.length;}
  };
  function showImage(id){
    const items=shown(),i=items.findIndex(x=>x.id===id),x=items[i];if(!x)return;
    state.view=id;clearVideo();hidden('viewerImage',video(x));if(video(x)){$('viewerImage').removeAttribute('src');$('viewerVideo').src=imgURL(id)+'/file';hidden('viewerVideo',false);}else{$('viewerImage').src=imgURL(id)+'/file';$('viewerImage').alt=x.name;}$('viewerName').textContent=x.name;$('viewerMeta').textContent=fmtBytes(x.sizeBytes)+' · '+fmtDate(x.createdAt);
    $('viewerDetails').textContent=[[x.provider,x.model].filter(Boolean).join(' · '),x.prompt].filter(Boolean).join('\n');
    $('viewerDownload').href=imgURL(id)+'/file?download=1';$('prevImage').disabled=i<=0;$('nextImage').disabled=i>=items.length-1;hidden('viewerRemove',!state.album);openDialog('viewer');
  }
  function step(n){const items=shown(),i=items.findIndex(x=>x.id===state.view);if(items[i+n])showImage(items[i+n].id);}
  $('grid').onclick=e=>{const b=e.target.closest('[data-view]');if(b)showImage(b.dataset.view);};
  $('prevImage').onclick=()=>step(-1);$('nextImage').onclick=()=>step(1);$('closeViewer').onclick=()=>closeDialog('viewer');
  $('viewer').addEventListener('close',()=>{$('viewerImage').removeAttribute('src');clearVideo();state.view='';closeMenus();});
  document.addEventListener('keydown',e=>{if(!$('viewer').open||$('actionDialog').open||$('albumDialog').open)return;if(e.target===$('viewerVideo'))return;if(e.key==='ArrowLeft'){e.preventDefault();step(-1);}if(e.key==='ArrowRight'){e.preventDefault();step(1);}});
  $('viewerAdd').onclick=()=>{if(!state.view)return;state.member=state.view;if(!state.albums.length){action({title:'สร้างอัลบั้มก่อน',text:'ตั้งชื่ออัลบั้มใหม่เพื่อจัดเก็บภาพนี้',name:'',button:'สร้างและเพิ่ม',run:async name=>{if(!name)throw Error('กรุณาตั้งชื่ออัลบั้ม');const id=state.member,a=await api('/api/albums',{method:'POST',body:JSON.stringify({name})});await api(albumURL(a.id)+'/images/'+encodeURIComponent(id),{method:'PUT'});await loadAlbums();closeDialog('viewer');toast('สร้างอัลบั้มและเพิ่มภาพแล้ว');}});return;}
    selectOptions($('memberAlbum'),false,state.album);message('memberError');openDialog('albumDialog');};
  $('memberCancel').onclick=()=>{if($('albumDialog').dataset.busy!=='1')closeDialog('albumDialog');};
  $('memberForm').onsubmit=async e=>{e.preventDefault();const album=$('memberAlbum').value,id=state.member;if(!album||!id||$('albumDialog').dataset.busy==='1')return;lockDialog('albumDialog',true);$('memberSave').disabled=true;try{await api(albumURL(album)+'/images/'+encodeURIComponent(id),{method:'PUT'});closeDialog('albumDialog');closeDialog('viewer');if(state.album===album)await load(true);toast('เพิ่มภาพเข้าอัลบั้มแล้ว');}catch(e){if(state.signedIn)message('memberError',e.message);}finally{lockDialog('albumDialog',false);$('memberSave').disabled=false;}};
  function removeImage(permanent){const id=state.view,album=state.album;if(!id||(!permanent&&!album))return;action({title:permanent?'ลบภาพถาวร?':'นำภาพออกจากอัลบั้ม?',text:permanent?'ภาพต้นฉบับจะถูกลบจากคลัง ไม่สามารถกู้คืนด้วยเว็บนี้ได้':'ภาพต้นฉบับจะยังอยู่ในภาพทั้งหมด',button:permanent?'ลบถาวร':'นำออก',danger:permanent,run:async()=>{await api(permanent?imgURL(id):albumURL(album)+'/images/'+encodeURIComponent(id),{method:'DELETE'});closeDialog('viewer');await load(true);await loadStorage();toast(permanent?'ลบภาพแล้ว':'นำภาพออกจากอัลบั้มแล้ว');}});}
  $('viewerRemove').onclick=()=>removeImage(false);$('viewerDelete').onclick=()=>removeImage(true);
  api('/api/session').then(enter).catch(()=>{if(state.signedIn)resetSession();});
})();