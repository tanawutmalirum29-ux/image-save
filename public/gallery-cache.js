(() => {
  'use strict';
  const collator=new Intl.Collator('th',{numeric:true,sensitivity:'base'});
  const num=(x,k)=>Number(x[k])||0;
  const compare=(a,b,mode)=>{
    let c=0;
    switch(mode){
      case 'oldest':c=num(a,'createdAt')-num(b,'createdAt');break;
      case 'name-asc':c=collator.compare(a.name||'',b.name||'');break;
      case 'name-desc':c=collator.compare(b.name||'',a.name||'');break;
      case 'size-asc':c=num(a,'sizeBytes')-num(b,'sizeBytes');break;
      case 'size-desc':c=num(b,'sizeBytes')-num(a,'sizeBytes');break;
      case 'type':c=collator.compare(a.mime||'',b.mime||'')||collator.compare(a.name||'',b.name||'');break;
      case 'archived':c=num(b,'archivedAt')-num(a,'archivedAt');break;
      default:c=num(b,'createdAt')-num(a,'createdAt');
    }
    return c||String(a.id).localeCompare(String(b.id));
  };
  function select(items,{sort='newest',type='all',query=''}={}){
    const q=query.trim().toLowerCase();
    return items.filter(x=>(type==='all'||String(x.mime).startsWith(type+'/'))&&(!q||[x.name,x.prompt,x.model,x.provider].join(' ').toLowerCase().includes(q))).sort((a,b)=>compare(a,b,sort));
  }
  // Memory-only LRU: bound both entries and encoded size; never write private covers to disk.
  function createCache(maxEntries=400,maxChars=24*1024*1024){
    const map=new Map();let chars=0;
    function remove(k){const old=map.get(k);if(old!==undefined){chars-=old.length;map.delete(k);}}
    return {
      get(k){const v=map.get(k);if(v!==undefined){map.delete(k);map.set(k,v);}return v;},
      put(k,v){if(typeof v!=='string'||v.length>maxChars)return;remove(k);map.set(k,v);chars+=v.length;while(map.size>maxEntries||chars>maxChars)remove(map.keys().next().value);},
      delete(k){remove(k);},
      clear(){map.clear();chars=0;},
      get size(){return map.size;}
    };
  }
  const key=x=>[x.id,x.mime,x.sizeBytes,x.archivedAt||0].join(':');
  window.VaultGalleryCache={select,createCache,key};
})();
