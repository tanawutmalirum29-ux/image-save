package com.tanawut.imagevault;

import java.net.URI;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/** Exact paths for the public UI shipped in this APK. Never maps an API or private file. */
final class WebShellPolicy {
    static final String NAMESPACE="/__vault_app__/";
    private static final Set<String> FILES=Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "index.html","app.js","gallery-cache.js","transfer.js","offline.js","style.css",
        "manifest.webmanifest","icon-192.png","icon-512.png"
    )));
    private WebShellPolicy(){}
    static String prefix(int version){
        if(version<1)throw new IllegalArgumentException("Invalid APK version");
        return NAMESPACE+version+"/";
    }
    static boolean isBundlePath(String url){
        try{return new URI(url).getRawPath().startsWith(NAMESPACE);}catch(Exception e){return false;}
    }
    static String assetName(String origin,String url,String method,int version){
        if(!"GET".equals(method)||!OriginPolicy.allows(origin,url))return null;
        try{
            URI u=new URI(url);String path=u.getRawPath(),base=prefix(version);
            if(u.getRawQuery()!=null||u.getRawFragment()!=null||!path.startsWith(base))return null;
            String name=path.substring(base.length());
            return FILES.contains(name)?name:null;
        }catch(Exception e){return null;}
    }
    static String mime(String name){
        if(name.endsWith(".js"))return "text/javascript";
        if(name.endsWith(".css"))return "text/css";
        if(name.endsWith(".png"))return "image/png";
        if(name.equals("manifest.webmanifest"))return "application/manifest+json";
        return "text/html";
    }
}
