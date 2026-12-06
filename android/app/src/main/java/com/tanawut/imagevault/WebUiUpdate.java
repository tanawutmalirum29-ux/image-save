package com.tanawut.imagevault;

import android.content.Context;
import android.os.SystemClock;
import android.util.AtomicFile;
import org.json.JSONObject;
import java.io.*;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;

/** Verified public UI only, from the user-configured HTTPS vault. No cookies or native code. */
final class WebUiUpdate {
    static final String[] ASSETS={"index.html","app.js","gallery-cache.js","transfer.js","offline.js","style.css","manifest.webmanifest","icon-192.png","icon-512.png"};
    private static final int MAX_FILE=2*1024*1024, MAX_TOTAL=4*1024*1024, MAX_MANIFEST=32*1024;
    private static final ExecutorService EXECUTOR=Executors.newSingleThreadExecutor();
    private static final AtomicBoolean BUSY=new AtomicBoolean();
    private static final Object CACHE_LOCK=new Object();
    private static String lastKey="";
    private static long lastAttempt;
    private static boolean lastSucceeded;
    private final Context context;
    private final String origin, key, prefix;
    private final int nativeVersion;
    private final AtomicFile cache;
    interface Fetcher { byte[] fetch(String name,String hash,int size)throws Exception; }
    interface Result { void done(String status); }
    static final class Snapshot {
        final String id,uiVersion,uiRevision;final Map<String,byte[]> assets;
        Snapshot(String id,String uiVersion,String uiRevision,Map<String,byte[]> assets){this.id=id;this.uiVersion=uiVersion;this.uiRevision=uiRevision;this.assets=Collections.unmodifiableMap(assets);}
    }
    WebUiUpdate(Context c,String origin,int nativeVersion){
        this.context=c.getApplicationContext();this.origin=origin;this.nativeVersion=nativeVersion;
        key=hash(origin.getBytes(StandardCharsets.UTF_8))+"-"+nativeVersion;
        prefix="/__vault_update__/"+nativeVersion+"/";
        cache=new AtomicFile(new File(context.getCacheDir(),"vault-ui-"+key+".bin"));
    }
    static String hash(byte[] bytes){
        try{byte[] digest=MessageDigest.getInstance("SHA-256").digest(bytes);StringBuilder b=new StringBuilder(64);for(byte x:digest)b.append(String.format(Locale.ROOT,"%02x",x&255));return b.toString();}
        catch(Exception e){throw new IllegalStateException(e);}
    }
    private static byte[] exact(DataInputStream in,int size,int cap)throws IOException{
        if(size<1||size>cap)throw new IOException("Invalid asset length");
        byte[] b=new byte[size];in.readFully(b);return b;
    }
    private static byte[] bounded(InputStream in,int cap)throws IOException{
        ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] buffer=new byte[8192];int n;
        while((n=in.read(buffer))!=-1){if(n>cap-out.size())throw new IOException("UI asset too large");out.write(buffer,0,n);}
        return out.toByteArray();
    }
    private JSONObject manifest(byte[] data)throws Exception{
        if(data.length==0||data.length>MAX_MANIFEST)throw new IOException("Invalid manifest size");
        JSONObject m=new JSONObject(new String(data,StandardCharsets.UTF_8));
        if(m.getInt("format")!=1||m.getInt("versionCode")!=nativeVersion||!m.getString("prefix").equals(WebShellPolicy.prefix(nativeVersion)))throw new IOException("Incompatible UI");
        JSONObject assets=m.getJSONObject("assets");if(assets.length()!=ASSETS.length)throw new IOException("Unexpected assets");
        int total=0;
        for(String name:ASSETS){JSONObject a=assets.getJSONObject(name);int n=a.getInt("bytes");if(n<1||n>MAX_FILE||!a.getString("sha256").matches("[a-f0-9]{64}"))throw new IOException("Invalid asset");total+=n;}
        if(total>MAX_TOTAL)throw new IOException("Bundle too large");
        return m;
    }
    private static boolean matches(byte[] data,JSONObject item)throws Exception{
        return data!=null&&data.length==item.getInt("bytes")&&hash(data).equals(item.getString("sha256"));
    }
    Snapshot load(){ synchronized(CACHE_LOCK){
        try(DataInputStream in=new DataInputStream(new BufferedInputStream(cache.openRead()))){
            byte[] metadata=exact(in,in.readInt(),MAX_MANIFEST);
            JSONObject manifest=manifest(metadata),items=manifest.getJSONObject("assets");Map<String,byte[]> result=new HashMap<>();
            for(String name:ASSETS){JSONObject item=items.getJSONObject(name);byte[] bytes=exact(in,in.readInt(),MAX_FILE);if(!matches(bytes,item))throw new IOException("Corrupt cache");result.put(name,bytes);}
            if(in.read()!=-1)throw new IOException("Unexpected cache data");
            String version=manifest.optString("uiVersion",""),revision=manifest.optString("uiRevision","");
            return new Snapshot(hash(metadata),version.matches("[a-zA-Z0-9.-]{1,40}")?version:"",revision.matches("[a-f0-9]{12}")?revision:"",result);
        }catch(Exception e){return null;}
    }}
    private byte[] packaged(String name)throws IOException{
        try(InputStream in=context.getAssets().open("vault-shell/"+name)){return bounded(in,MAX_FILE);}
    }
    /** No partial version is published. Reuse identical bytes from cache or APK. */
    String stage(byte[] metadata,Fetcher fetcher)throws Exception{
        JSONObject items=manifest(metadata).getJSONObject("assets");Snapshot previous=load();String id=hash(metadata);
        if(previous!=null&&previous.id.equals(id))return "unchanged";
        Map<String,byte[]> result=new HashMap<>();boolean sameAsPackaged=previous==null;
        for(String name:ASSETS){
            JSONObject item=items.getJSONObject(name);byte[] data=previous==null?null:previous.assets.get(name);
            if(!matches(data,item))data=packaged(name);
            if(!matches(data,item)){sameAsPackaged=false;data=fetcher.fetch(name,item.getString("sha256"),item.getInt("bytes"));}
            if(!matches(data,item))throw new IOException("UI integrity check failed");
            result.put(name,data);
        }
        if(sameAsPackaged)return "unchanged";
        synchronized(CACHE_LOCK){
        FileOutputStream raw=null;
        try{
            raw=cache.startWrite();DataOutputStream out=new DataOutputStream(raw);
            out.writeInt(metadata.length);out.write(metadata);
            for(String name:ASSETS){byte[] bytes=result.get(name);out.writeInt(bytes.length);out.write(bytes);}
            out.flush();cache.finishWrite(raw);raw=null;
        }finally{if(raw!=null)cache.failWrite(raw);}
        }
        return "ready";
    }
    private byte[] request(String path,int cap,long deadline)throws Exception{
        if(!TransferPolicy.online(context))throw new IOException("Network unavailable");
        String url=origin+path;if(!OriginPolicy.allows(origin,url))throw new IOException("Invalid origin");
        HttpsURLConnection conn=(HttpsURLConnection)new URL(url).openConnection();
        conn.setInstanceFollowRedirects(false);conn.setConnectTimeout(5000);conn.setReadTimeout(8000);conn.setUseCaches(false);
        conn.setRequestProperty("Cache-Control","no-cache");conn.setRequestProperty("Accept-Encoding","identity");
        try{
            if(conn.getResponseCode()!=200)throw new IOException("Update unavailable");
            long length=conn.getContentLengthLong();if(length>cap)throw new IOException("Update too large");
            try(InputStream in=conn.getInputStream()){
                ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] buf=new byte[4096];int n;
                while((n=in.read(buf))!=-1){
                    if(n>cap-out.size()||SystemClock.elapsedRealtime()>deadline)throw new IOException("Update limit reached");
                    TransferPacer.await(n,()->TransferPolicy.downloadRate(context,TransferPolicy.wifi(context)),SystemClock::elapsedRealtime,SystemClock::sleep,()->SystemClock.elapsedRealtime()<deadline);
                    out.write(buf,0,n);
                }
                return out.toByteArray();
            }
        }finally{conn.disconnect();}
    }
    void check(boolean manual,Result callback){
        if(!TransferPolicy.online(context)){if(callback!=null)callback.done("offline");return;}
        synchronized(WebUiUpdate.class){
            long now=SystemClock.elapsedRealtime();
            if(!manual&&key.equals(lastKey)&&now-lastAttempt<(lastSucceeded?30*60*1000L:60*1000L)){if(callback!=null)callback.done("throttled");return;}
            if(!BUSY.compareAndSet(false,true)){if(callback!=null)callback.done("busy");return;}
            lastKey=key;lastAttempt=now;lastSucceeded=false;
        }
        EXECUTOR.execute(()->{
            String status;
            try{
                long deadline=SystemClock.elapsedRealtime()+5*60*1000L;
                byte[] metadata=request(prefix+"manifest.json",MAX_MANIFEST,deadline);
                status=stage(metadata,(name,digest,size)->request(prefix+digest+"/"+name,size,deadline));
                synchronized(WebUiUpdate.class){lastSucceeded=true;}
            }catch(Exception e){status="unavailable";}
            finally{BUSY.set(false);}
            if(callback!=null)callback.done(status);
        });
    }
    boolean reset(){synchronized(WebUiUpdate.class){if(BUSY.get())return false;synchronized(CACHE_LOCK){cache.delete();}return true;}}
}
