package com.tanawut.imagevault;
public final class WebShellPolicyCheck {
    private static void expect(boolean b,String label){if(!b)throw new AssertionError(label);}
    public static void main(String[] args){
        String origin="https://vault.example.com",base=origin+WebShellPolicy.prefix(14);
        for(String name:new String[]{"index.html","app.js","gallery-cache.js","transfer.js","offline.js","style.css","manifest.webmanifest","icon-192.png","icon-512.png"})
            expect(name.equals(WebShellPolicy.assetName(origin,base+name,"GET",14)),"asset "+name);
        for(String path:new String[]{"/","/app.js","/api/session","/api/images/x/file","/api/download-tickets","/internal/v1/storage"}){
            expect(!WebShellPolicy.isBundlePath(origin+path),"network route "+path);
            expect(WebShellPolicy.assetName(origin,origin+path,"GET",14)==null,"not APK route "+path);
        }
        for(String path:new String[]{"../app.js","%2e%2e/app.js","%61pp.js","index.html?x=1","index.html#x","sw.js","../../private","/app.js","app.js/extra"})
            expect(WebShellPolicy.assetName(origin,base+path,"GET",14)==null,"reject "+path);
        expect(WebShellPolicy.assetName(origin,base+"app.js","POST",14)==null,"no write requests");
        expect(WebShellPolicy.assetName(origin,base+"app.js","GET",15)==null,"no old APK version");
        expect(WebShellPolicy.assetName(origin,base.replace("vault.example.com","evil.example.com")+"app.js","GET",14)==null,"no foreign origin");
        expect(WebShellPolicy.assetName(origin,base.replace("https:","http:")+"app.js","GET",14)==null,"no HTTP");
        expect("text/javascript".equals(WebShellPolicy.mime("app.js")),"JavaScript MIME");
        expect("image/png".equals(WebShellPolicy.mime("icon-192.png")),"image MIME");
        System.out.println("APK web shell policy checks passed");
    }
}
