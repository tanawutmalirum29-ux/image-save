package com.tanawut.imagevault;
public final class OriginPolicyCheck {
    private static void expect(boolean b,String label){if(!b)throw new AssertionError(label);}
    public static void main(String[] args){
        String site="https://vault.example.com";
        expect(site.equals(OriginPolicy.normalize(" HTTPS://VAULT.EXAMPLE.COM:443/ ")),"normalize");
        for(String s:new String[]{"http://vault.example.com","https://vault.example.com.evil.test","https://vault.example.com@evil.test","https://vault.example.com:444","https://vault.example.com./","file:///tmp/private","javascript:alert(1)","https://evil.test/?vault.example.com","https://vault.example.com%2eevil.test"})expect(!OriginPolicy.allows(site,s),s);
        for(String s:new String[]{"https://vault.example.com/path","https://vault.example.com/?a=b","https://vault.example.com/#x","https://user@vault.example.com","https://vault.example.com//"})expect(OriginPolicy.normalize(s)==null,s);
        expect(OriginPolicy.allows(site,site+"/api/images/123/file?download=1"),"same origin media");
        expect(OriginPolicy.allows(site,site+"/sw.js"),"same origin shell");
        System.out.println("Origin policy checks passed");
    }
}