package com.tanawut.imagevault;
public final class GalleryPolicyCheck{
    static void check(boolean ok,String label){if(!ok)throw new AssertionError(label);}
    public static void main(String[] args){
        check("photo.jpg".equals(GalleryPolicy.filename("photo.png","image/jpeg")),"force extension");
        check(!GalleryPolicy.filename("../../private.png","image/png").contains("/"),"sanitize path");
        check(GalleryPolicy.filename("ภาพ.jpeg","image/jpeg").equals("ภาพ.jpg"),"Thai name");
        check(GalleryPolicy.extension("text/html")==null,"unsupported MIME");
        check(GalleryPolicy.signature("image/png",new byte[]{(byte)137,80,78,71,13,10,26,10,0,0,0,0}),"png");
        check(!GalleryPolicy.signature("image/png",new byte[12]),"reject bad signature");
        check(GalleryPolicy.signature("video/mp4",new byte[]{0,0,0,16,102,116,121,112,0,0,0,0}),"mp4");
        check(GalleryPolicy.MAX==5L*1024*1024*1024*1024,"R2 object bound");
        check(GalleryPolicy.MAX>9_989_000_000L,"no old vault quota on gallery export");
        check(GalleryPolicy.MAX>Integer.MAX_VALUE,"large size requires long");
        System.out.println("Gallery policy checks passed");
    }
}