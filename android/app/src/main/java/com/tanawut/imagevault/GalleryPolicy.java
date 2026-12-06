package com.tanawut.imagevault;
import java.util.Locale;
final class GalleryPolicy {
    static final long MAX=5L*1024*1024*1024*1024; // R2 object bound, not the storage quota
    static final int CHUNK=128*1024;
    private GalleryPolicy(){}
    static String extension(String mime){
        if(mime==null)return null;
        switch(mime.toLowerCase(Locale.ROOT)){
            case "image/png":return ".png";
            case "image/jpeg":return ".jpg";
            case "image/webp":return ".webp";
            case "video/mp4":return ".mp4";
            case "video/webm":return ".webm";
            case "video/quicktime":return ".mov";
            default:return null;
        }
    }
    static String filename(String raw,String mime){
        String ext=extension(mime);
        if(ext==null)throw new IllegalArgumentException("Unsupported type");
        String name=raw==null?"":raw.replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]","_").trim();
        int dot=name.lastIndexOf('.');
        if(dot>0)name=name.substring(0,dot);
        name=name.replaceFirst("^\\.+","").trim();
        if(name.isEmpty())name="ImageVault_"+System.currentTimeMillis();
        if(name.length()>90)name=name.substring(0,90);
        return name+ext;
    }
    static boolean signature(String mime,byte[] b){
        if(b==null||b.length<12)return false;
        switch(mime){
            case "image/png":return (b[0]&255)==137&&b[1]==80&&b[2]==78&&b[3]==71&&b[4]==13&&b[5]==10&&b[6]==26&&b[7]==10;
            case "image/jpeg":return (b[0]&255)==255&&(b[1]&255)==216&&(b[2]&255)==255;
            case "image/webp":return ascii(b,0,"RIFF")&&ascii(b,8,"WEBP");
            case "video/mp4":case "video/quicktime":return ascii(b,4,"ftyp");
            case "video/webm":return (b[0]&255)==26&&(b[1]&255)==69&&(b[2]&255)==223&&(b[3]&255)==163;
            default:return false;
        }
    }
    private static boolean ascii(byte[] b,int offset,String s){for(int i=0;i<s.length();i++)if(b[offset+i]!=(byte)s.charAt(i))return false;return true;}
}