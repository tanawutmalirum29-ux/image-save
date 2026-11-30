package com.tanawut.imagevault;
import java.net.URI;
import java.util.Locale;
final class OriginPolicy {
    private OriginPolicy(){}
    private static String origin(URI u){
        if(!"https".equalsIgnoreCase(u.getScheme())||u.getHost()==null||u.getRawUserInfo()!=null||(u.getPort()!=-1&&u.getPort()!=443))return null;
        String host=u.getHost().toLowerCase(Locale.ROOT);
        if(!host.contains(".")||host.endsWith(".")||!host.matches("[a-z0-9.-]+"))return null;
        return "https://"+host;
    }
    static String normalize(String input){
        try{URI u=new URI(input.trim());if(u.getRawQuery()!=null||u.getRawFragment()!=null||(u.getRawPath()!=null&&!u.getRawPath().isEmpty()&&!"/".equals(u.getRawPath())))return null;return origin(u);}
        catch(Exception e){return null;}
    }
    static boolean allows(String trusted,String url){try{return trusted!=null&&trusted.equals(origin(new URI(url)));}catch(Exception e){return false;}}
}