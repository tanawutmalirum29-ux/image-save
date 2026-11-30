(() => {
  const $ = id => document.getElementById(id);
  const state = {items:[],albums:[],album:'',cursor:null,query:'',generation:0,loading:false,uploading:false,member:'',signedIn:false};
  const fmtBytes = n => { let x=Number(n)||0,u=['B','KB','MB','GB','TB'],i=0;while(x>=1024&&i<u.length-1){x/=1024;i++;}return x.toFixed(i?1:0)+' '+u[i]; };
  const fmtDate = n => n ? new Date(n).toLocaleString('th-TH') : 'ไม่ทราบวันที่';
  const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const imageURL = id => '/api/images/'+encodeURIComponent(id);
  const albumURL = id => '/api/albums/'+encodeURIComponent(id);
  async function api(path,options={}) {
    const response=await fetch(path,{credentials:'same-origin',...options,headers:{...(typeof options.body==='string'?{'content-type':'application/json'}:{}),...(options.headers||{})}});
    const data=await response.json().catch(()=>({}));
    if(response.status===401){showLogin();throw Error(data.error||'กรุณาเข้าสู่ระบบ');}
    if(!response.ok)throw Error(data.error||'HTTP '+response.status);
    return data;
  }
  function closeViewer(){ $('viewer').classList.remove('on');$('viewerImage').removeAttribute('src'); }
  function showLogin(){
    state.signedIn=false;state.generation++;state.loading=false;state.items=[];state.albums=[];state.album='';state.cursor=null;state.member='';
    closeViewer();if($('albumDialog').open)$('albumDialog').close();
    $('grid').replaceChildren();$('albums').replaceChildren();$('uploadAlbum').replaceChildren();$('memberAlbum').replaceChildren();
    $('files').value='';$('uploadStatus').textContent='';$('uploadPanel').classList.add('hidden');$('toggleUpload').setAttribute('aria-expanded','false');
    $('loginView').classList.remove('hidden');$('appView').classList.add('hidden');
  }
  function showApp(){state.signedIn=true;$('loginView').classList.add('hidden');$('appView').classList.remove('hidden');}
  async function loadAlbums(){
    let cursor=null,items=[];
    do { const data=await api('/api/albums'+(cursor?'?cursor='+encodeURIComponent(cursor):''));items.push(...(data.items||[]));cursor=data.cursor; } while(cursor);
    if(!state.signedIn)return;
    state.albums=items.sort((a,b)=>a.name.localeCompare(b.name,'th'));
    if(state.album&&!items.some(x=>x.id===state.album))state.album='';
    drawAlbums();
  }
  function fillSelect(el,allowAll,selected){
    el.replaceChildren();
    if(allowAll)el.add(new Option('ไม่ระบุอัลบั้ม',''));
    for(const a of state.albums)el.add(new Option(a.name,a.id));
    if([...el.options].some(o=>o.value===selected))el.value=selected;
  }
  function drawAlbums(){
    $('albums').replaceChildren();
    for(const a of [{id:'',name:'ภาพทั้งหมด'},...state.albums]){
      const b=document.createElement('button');b.textContent=a.name;b.type='button';b.setAttribute('aria-pressed',String(a.id===state.album));
      b.onclick=()=>{state.album=a.id;drawAlbums();load(true);};$('albums').append(b);
    }
    $('renameAlbum').classList.toggle('hidden',!state.album);$('deleteAlbum').classList.toggle('hidden',!state.album);
    if(!state.uploading)fillSelect($('uploadAlbum'),true,state.album);
    fillSelect($('memberAlbum'),false,state.album);
  }
  async function load(reset=false){
    if(state.loading&&!reset)return;
    if(reset){state.generation++;state.items=[];state.cursor=null;draw();}
    const generation=state.generation,album=state.album;
    state.loading=true;$('status').classList.remove('hidden');$('status').textContent='กำลังโหลดภาพ…';$('more').disabled=true;
    try{
      const q=new URLSearchParams({limit:'60',...(state.cursor?{cursor:state.cursor}:{})});
      const data=await api((album?albumURL(album)+'/images':'/api/images')+'?'+q);
      if(generation!==state.generation)return;
      const known=new Set(state.items.map(x=>x.id));
      state.items.push(...(data.items||[]).filter(x=>!known.has(x.id)));state.cursor=data.cursor||null;draw();
      $('status').classList.add('hidden');$('more').classList.toggle('hidden',!state.cursor);
    }catch(e){if(generation===state.generation)$('status').textContent=e.message;}
    finally{if(generation===state.generation){state.loading=false;$('more').disabled=false;}}
  }
  function draw(){
    const q=state.query.toLowerCase(),shown=state.items.filter(x=>[x.name,x.prompt,x.model,x.provider].join(' ').toLowerCase().includes(q));
    $('count').textContent=state.items.length.toLocaleString('th-TH');$('bytes').textContent=fmtBytes(state.items.reduce((n,x)=>n+(Number(x.sizeBytes)||0),0));
    $('empty').textContent=state.cursor?'ไม่พบภาพในรายการที่โหลด ลองโหลดเพิ่มเติม':q?'ไม่พบภาพที่ค้นหา':'ยังไม่มีภาพในคลังหรืออัลบั้มนี้';
    $('empty').classList.toggle('hidden',shown.length>0);
    $('grid').innerHTML=shown.map(x=>{
      const id=esc(x.id),url=imageURL(x.id);
      return '<article class="card"><img class="thumb" loading="lazy" src="'+url+'/file" data-view="'+id+'" alt="'+esc(x.name)+'"><div class="info"><div class="name">'+esc(x.name)+'</div><div class="meta">'+fmtBytes(x.sizeBytes)+' · '+fmtDate(x.createdAt)+'</div><div class="meta">'+esc([x.provider,x.model].filter(Boolean).join(' · '))+'</div>'+(x.prompt?'<div class="prompt" title="'+esc(x.prompt)+'">'+esc(x.prompt)+'</div>':'')+'</div><div class="card-actions"><a href="'+url+'/file?download=1"><button type="button">ดาวน์โหลด</button></a><button type="button" data-add="'+id+'">＋ อัลบั้ม</button>'+(state.album?'<button type="button" data-remove="'+id+'">นำออก</button>':'')+'<button type="button" class="delete" data-delete="'+id+'">ลบถาวร</button></div></article>';
    }).join('');
  }
  async function enter(){showApp();try{await loadAlbums();await load(true);}catch(e){$('status').classList.remove('hidden');$('status').textContent=e.message;}}
  $('loginForm').onsubmit=async e=>{e.preventDefault();$('loginButton').disabled=true;$('loginError').textContent='';try{await api('/api/login',{method:'POST',body:JSON.stringify({password:$('password').value})});$('password').value='';await enter();}catch(e){$('loginError').textContent=e.message;}finally{$('loginButton').disabled=false;}};
  $('logout').onclick=async()=>{if(state.uploading)return;try{await api('/api/logout',{method:'POST'});showLogin();}catch(e){alert(e.message);}};
  $('refresh').onclick=async()=>{try{await loadAlbums();await load(true);}catch(e){alert(e.message);}};
  $('more').onclick=()=>load();
  $('search').oninput=()=>{state.query=$('search').value;draw();};
  $('newAlbum').onclick=async()=>{const name=prompt('ชื่ออัลบั้มใหม่');if(!name?.trim())return;try{const a=await api('/api/albums',{method:'POST',body:JSON.stringify({name})});state.album=a.id;await loadAlbums();await load(true);}catch(e){alert(e.message);}};
  $('renameAlbum').onclick=async()=>{const id=state.album,a=state.albums.find(x=>x.id===id);if(!a)return;const name=prompt('ชื่ออัลบั้ม',a.name);if(!name?.trim())return;try{await api(albumURL(id),{method:'PATCH',body:JSON.stringify({name})});await loadAlbums();}catch(e){alert(e.message);}};
  $('deleteAlbum').onclick=async()=>{const id=state.album;if(!id||!confirm('ลบอัลบั้มนี้? ภาพต้นฉบับจะยังอยู่ในภาพทั้งหมด'))return;try{await api(albumURL(id),{method:'DELETE'});state.album='';await loadAlbums();await load(true);}catch(e){alert(e.message);}};
  function toggleUpload(open){$('uploadPanel').classList.toggle('hidden',!open);$('toggleUpload').setAttribute('aria-expanded',String(open));}
  $('toggleUpload').onclick=()=>toggleUpload($('uploadPanel').classList.contains('hidden'));
  $('cancelUpload').onclick=()=>toggleUpload(false);
  $('uploadForm').onsubmit=async e=>{
    e.preventDefault();if(state.uploading)return;const files=[...$('files').files],album=$('uploadAlbum').value;if(!files.length)return;
    state.uploading=true;for(const id of ['files','uploadAlbum','uploadButton','logout'])$(id).disabled=true;
    const progress=$('uploadProgress'),status=$('uploadStatus');progress.max=files.length;progress.value=0;progress.classList.remove('hidden');
    let ok=0,failed=[];
    try{
      for(const [i,file] of files.entries()){
        if(!state.signedIn)break;
        status.textContent='กำลังอัปโหลด '+(i+1)+'/'+files.length+' · '+file.name;
        try{
          if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('รองรับ PNG, JPEG, WebP เท่านั้น');
          if(!file.size||file.size>50*1024*1024)throw Error('ขนาดไฟล์ไม่ถูกต้อง (สูงสุด 50 MB)');
          const result=await api('/api/images'+(album?'?album='+encodeURIComponent(album):''),{method:'POST',body:file,headers:{'content-type':file.type,'x-image-name':encodeURIComponent(file.name)}});
          ok++;if(result.warning)failed.push(file.name+': '+result.warning);
        }catch(e){failed.push(file.name+': '+e.message);}
        progress.value=i+1;
      }
      if(state.signedIn){status.textContent='บันทึกสำเร็จ '+ok+'/'+files.length+(failed.length?'\n'+failed.join('\n'):'');$('files').value='';await load(true);}
    }finally{state.uploading=false;for(const id of ['files','uploadAlbum','uploadButton','logout'])$(id).disabled=false;drawAlbums();}
  };
  $('grid').onclick=async e=>{
    const btn=e.target.closest('[data-view],[data-add],[data-remove],[data-delete]');if(!btn)return;
    if(btn.dataset.view){$('viewerImage').src=imageURL(btn.dataset.view)+'/file';$('viewer').classList.add('on');return;}
    if(btn.dataset.add){if(!state.albums.length){alert('กรุณาสร้างอัลบั้มก่อน');return;}state.member=btn.dataset.add;fillSelect($('memberAlbum'),false,state.album);$('albumDialog').showModal();return;}
    const album=state.album;
    if(btn.dataset.remove||btn.dataset.delete){
      const del=!!btn.dataset.delete,id=btn.dataset.delete||btn.dataset.remove;
      if(!confirm(del?'ลบภาพต้นฉบับถาวร? ไม่สามารถกู้คืนได้':'นำภาพออกจากอัลบั้มนี้? ภาพต้นฉบับจะยังอยู่'))return;
      btn.disabled=true;try{await api(del?imageURL(id):albumURL(album)+'/images/'+encodeURIComponent(id),{method:'DELETE'});state.items=state.items.filter(x=>x.id!==id);draw();}catch(e){alert(e.message);btn.disabled=false;}
    }
  };
  $('memberCancel').onclick=()=>$('albumDialog').close();
  $('memberForm').onsubmit=async e=>{e.preventDefault();const album=$('memberAlbum').value,id=state.member;if(!album||!id)return;$('memberSave').disabled=true;try{await api(albumURL(album)+'/images/'+encodeURIComponent(id),{method:'PUT'});$('albumDialog').close();if(state.album===album)await load(true);else alert('เพิ่มเข้าอัลบั้มแล้ว');}catch(e){alert(e.message);}finally{$('memberSave').disabled=false;}};
  $('closeViewer').onclick=closeViewer;$('viewer').onclick=e=>{if(e.target===$('viewer'))closeViewer();};
  document.addEventListener('keydown',e=>{if(e.key==='Escape')closeViewer();});
  api('/api/session').then(enter).catch(showLogin);
})();
