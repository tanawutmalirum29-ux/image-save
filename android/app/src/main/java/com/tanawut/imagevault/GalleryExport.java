package com.tanawut.imagevault;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.annotation.RequiresApi;
import java.io.IOException;
import java.io.OutputStream;

@RequiresApi(29)
final class GalleryExport implements AutoCloseable {
    private final ContentResolver resolver;
    private final Uri uri;
    private final String mime;
    private final long expected;
    private OutputStream output;
    private long written;
    private boolean published;
    GalleryExport(ContentResolver r,String name,String mime,long expected)throws IOException{
        if(Build.VERSION.SDK_INT<29||GalleryPolicy.extension(mime)==null||expected<12||expected>GalleryPolicy.MAX)throw new IOException("ชนิดหรือขนาดไฟล์ไม่รองรับ");
        this.resolver=r;this.mime=mime;this.expected=expected;
        boolean video=mime.startsWith("video/");
        ContentValues v=new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME,GalleryPolicy.filename(name,mime));
        v.put(MediaStore.MediaColumns.MIME_TYPE,mime);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH,(video?Environment.DIRECTORY_MOVIES:Environment.DIRECTORY_PICTURES)+"/Image Vault");
        v.put(MediaStore.MediaColumns.IS_PENDING,1);
        uri=r.insert(video?MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY):MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),v);
        if(uri==null)throw new IOException("สร้างไฟล์ในแกลเลอรีไม่สำเร็จ");
        try{output=r.openOutputStream(uri,"w");if(output==null)throw new IOException("เปิดไฟล์ไม่ได้");}catch(Exception e){r.delete(uri,null,null);throw new IOException("เปิดไฟล์ไม่ได้",e);}
    }
    void append(byte[] bytes)throws IOException{
        if(output==null||bytes.length==0||bytes.length>GalleryPolicy.CHUNK||written+bytes.length>expected)throw new IOException("ขนาดข้อมูลไม่ถูกต้อง");
        if(written==0&&!GalleryPolicy.signature(mime,bytes))throw new IOException("ไฟล์ไม่ตรงกับชนิดสื่อ");
        output.write(bytes);written+=bytes.length;
    }
    void finish()throws IOException{
        if(written!=expected||output==null)throw new IOException("ข้อมูลไม่ครบ");
        output.close();output=null;
        ContentValues v=new ContentValues();v.put(MediaStore.MediaColumns.IS_PENDING,0);
        if(resolver.update(uri,v,null,null)!=1)throw new IOException("เผยแพร่ไฟล์ไม่สำเร็จ");
        published=true;
    }
    @Override public void close(){
        if(output!=null)try{output.close();}catch(IOException ignored){}
        output=null;
        if(!published)try{resolver.delete(uri,null,null);}catch(Exception ignored){}
    }
}