package com.tanawut.imagevault;

import android.content.Context;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** Same-origin APK assets; the rest of the trusted origin continues to use HTTPS. */
final class BundledWebShell {
    private final Context context;
    private final String origin;
    private final int version;
    private final Map<String,String> headers;
    final WebUiUpdate updates;
    final WebUiUpdate.Snapshot snapshot;
    BundledWebShell(Context context,String origin,int version){
        this.context=context.getApplicationContext();this.origin=origin;this.version=version;
        updates=new WebUiUpdate(this.context,origin,version);snapshot=updates.load();
        Map<String,String> h=new HashMap<>();
        h.put("Cache-Control","no-store");
        h.put("X-Content-Type-Options","nosniff");
        h.put("Referrer-Policy","no-referrer");
        h.put("X-Frame-Options","DENY");
        h.put("Cross-Origin-Resource-Policy","same-origin");
        h.put("Permissions-Policy","camera=(), microphone=(), geolocation=()");
        h.put("Content-Security-Policy","default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'");
        headers=Collections.unmodifiableMap(h);
    }
    String home(){return origin+WebShellPolicy.prefix(version)+"index.html";}
    WebResourceResponse intercept(WebResourceRequest request){
        String url=request.getUrl().toString();
        if(!OriginPolicy.allows(origin,url))return error(403,"Forbidden");
        if(!WebShellPolicy.isBundlePath(url))return null;
        String name=WebShellPolicy.assetName(origin,url,request.getMethod(),version);
        if(name==null)return error(404,"Not Found");
        try{
            InputStream data=snapshot==null?context.getAssets().open("vault-shell/"+name):new ByteArrayInputStream(snapshot.assets.get(name));
            return new WebResourceResponse(WebShellPolicy.mime(name),name.endsWith(".png")?null:"UTF-8",200,"OK",headers,data);
        }catch(IOException e){return error(500,"Missing APK Asset");}
    }
    private WebResourceResponse error(int status,String reason){
        return new WebResourceResponse("text/plain","UTF-8",status,reason,headers,new ByteArrayInputStream(new byte[0]));
    }
}
