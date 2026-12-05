(() => {
'use strict';
const maxRange=256*1024;
function rangeLength(remaining,rate){return Math.min(remaining,maxRange,rate>0?Math.max(1,Math.floor(rate*1000)):maxRange);}
function checkRange(response,start,end,total,etag){
  if(response.status!==206||response.headers.get('content-range')!== 'bytes '+start+'-'+end+'/'+total)throw Error('เซิร์ฟเวอร์ไม่รองรับการดาวน์โหลดต่อ');
  const tag=response.headers.get('etag');if(!tag||tag.length>256)throw Error('ตรวจสอบรุ่นของไฟล์ไม่ได้');
  if(etag&&etag!==tag){const e=Error('ไฟล์บนคลาวด์เปลี่ยนแล้ว');e.changed=true;throw e;}
  return tag;
}
const stopped=()=>Object.assign(Error('พักดาวน์โหลด'),{name:'AbortError'});
async function download({item,part,checkpoint,load,append,finish,discard,rate,guard,signal,progress=()=>{},now=()=>performance.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
  let saved=await checkpoint(item.id),offset=saved?.offset||0,etag=saved?.etag||'';
  const total=item.sizeBytes;if(!Number.isSafeInteger(total)||total<1)throw Error('ขนาดไฟล์ไม่ถูกต้อง');
  if(saved&&(saved.total!==total||offset>total||offset!==total&&offset%part!==0)){await discard(item.id);offset=0;etag='';}
  async function active(){if(signal?.aborted||!await guard())throw stopped();}
  try{
    while(offset<total){
      await active();const target=Math.min(part,total-offset),chunks=[];let received=0;
      while(received<target){
        await active();const cap=await rate(),n=rangeLength(target-received,cap),start=offset+received,end=start+n-1,t0=now();
        const response=await load(start,end,signal);
        try{etag=checkRange(response,start,end,total,etag);}catch(e){await response.body?.cancel().catch(()=>{});throw e;}
        const bytes=await response.arrayBuffer();if(bytes.byteLength!==n)throw Error('ข้อมูลดาวน์โหลดไม่ครบ');
        chunks.push(bytes);received+=n;
        let remaining=n,last=t0;
        for(;;){await active();const current=await rate(),time=now();if(!current)break;remaining-=(time-last)*current;last=time;if(remaining<=0)break;await sleep(Math.min(200,Math.max(1,remaining/current)));}
        progress(offset+received,total,cap?Math.min(cap,n/Math.max(1,now()-t0)):n/Math.max(1,now()-t0));
      }
      await active();saved=await append(item,offset,etag,new Blob(chunks));offset=saved.offset;
    }
    await active();return await finish(item);
  }catch(e){if(e.changed)await discard(item.id);throw e;}
}
window.VaultTransfer={rangeLength,checkRange,download};
})();
