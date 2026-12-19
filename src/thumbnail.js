// Bound the decoded size before handing an untrusted image to the WASM decoder.
export function dimensions(mime, bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === 'image/png' && bytes.length >= 24) return [v.getUint32(16), v.getUint32(20)];
  if (mime === 'image/webp' && bytes.length >= 30) {
    const tag = String.fromCharCode(...bytes.subarray(12, 16));
    if (tag === 'VP8 ') return [v.getUint16(26,true)&16383, v.getUint16(28,true)&16383];
    if (tag === 'VP8L') return [(v.getUint32(21,true)&16383)+1, ((v.getUint32(21,true)>>>14)&16383)+1];
    if (tag === 'VP8X' && !(bytes[20]&2)) return [(v.getUint32(24,true)&0xffffff)+1, (v.getUint32(26,true)&0xffffff)+1];
  }
  if (mime === 'image/jpeg') {
    let i = 2;
    while (i+9 < bytes.length && bytes[i] === 255) {
      if (bytes[i+1] === 255) { i++; continue; }
      if ([192,193,194].includes(bytes[i+1])) return [v.getUint16(i+7),v.getUint16(i+5)];
      const length = v.getUint16(i+2);
      if (length < 2 || bytes[i+1] === 218) break;
      i += length+2;
    }
  }
  return [];
}

export async function thumbnail(env, owner, id, key, coverKey) {
  const bucket = env.IMAGE_BUCKET;
  const source = key && await bucket.head(key);
  const mime = source?.customMetadata?.mime || source?.httpMetadata?.contentType;
  const missing = () => new Response(null, {status:404,headers:{'cache-control':'no-store'}});
  if (!source || !/^(image\/(png|jpeg|webp)|video\/(mp4|webm|quicktime))$/.test(mime)) return missing();
  const headers = {
    'content-type':'image/webp', 'cache-control':'private, no-store',
    'cross-origin-resource-policy':'same-origin', 'x-content-type-options':'nosniff',
    'referrer-policy':'no-referrer'
  };
  const cover = await bucket.get(coverKey(owner,id));
  if (cover && cover.size <= 256*1024) return new Response(cover.body,{headers});
  // Videos without a saved cover are represented by a play icon. Never read their body here.
  if (!mime.startsWith('image/')) return missing();
  if (env.IMAGES) {
    const object = await bucket.get(key);
    if (!object) return missing();
    const transformed = await env.IMAGES.input(object.body).transform({width:320,height:320,fit:'scale-down'})
      .output({format:'image/webp',quality:80});
    return new Response(transformed.response().body, {headers});
  }
  if (source.size > 6*1024*1024) return missing();
  const object = await bucket.get(key);
  if (!object || object.size > 6*1024*1024) return missing();
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  const [w,h] = dimensions(mime,bytes);
  if (!w || !h || w*h > 4000000 || Math.max(w,h) > 10000) return missing();
  const {PhotonImage,resize,SamplingFilter} = await import('@cf-wasm/photon');
  let original, scaled;
  try {
    original = PhotonImage.new_from_byteslice(bytes);
    const ratio = Math.min(1, 288 / Math.max(w,h));
    scaled = resize(original, Math.max(1,Math.round(w*ratio)), Math.max(1,Math.round(h*ratio)), SamplingFilter.Nearest);
    const result = scaled.get_bytes_webp();
    return new Response(result,{headers:{...headers,'x-original-width':String(w),'x-original-height':String(h)}});
  } catch { return missing(); }
  finally { scaled?.free(); original?.free(); }
}
