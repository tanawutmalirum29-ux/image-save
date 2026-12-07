package com.tanawut.imagevault;

import android.content.ClipData;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import androidx.core.content.FileProvider;
import java.io.*;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/** Prepare only user-selected content. Original bytes are never modified. */
final class VideoImport {
    interface Progress { void show(String value); }
    private static final int MAX_SAMPLE=64*1024*1024;
    private static final AtomicBoolean cleaned=new AtomicBoolean();
    private static String authority(Context c){return c.getPackageName()+".video-import";}
    private static File directory(Context c){return new File(c.getCacheDir(),"vault-video-imports");}
    static void cleanStaleOnce(Context c){
        if(!cleaned.compareAndSet(false,true)||BackgroundUpload.running)return;
        File[] files=directory(c).listFiles();if(files!=null)for(File f:files)if(f.isFile()&&f.getName().matches("[0-9a-f-]{36}\\.mp4"))f.delete();
    }
    private static boolean own(Context c,Uri uri){
        if(uri==null||!"content".equals(uri.getScheme())||!authority(c).equals(uri.getAuthority()))return false;
        java.util.List<String> p=uri.getPathSegments();
        return p.size()==2&&"video-imports".equals(p.get(0))&&p.get(1).matches("[0-9a-f-]{36}\\.mp4");
    }
    static void deletePrepared(Context c,Uri[] uris){
        if(uris!=null)for(Uri uri:uris)if(own(c,uri))try{c.getContentResolver().delete(uri,null,null);}catch(Exception ignored){}
    }
    static void deletePrepared(Context c,ClipData clip){
        if(clip!=null)for(int i=0;i<clip.getItemCount();i++)deletePrepared(c,new Uri[]{clip.getItemAt(i).getUri()});
    }
    private static void active()throws InterruptedIOException{if(Thread.currentThread().isInterrupted())throw new InterruptedIOException("ยกเลิกการเตรียมวิดีโอ");}
    static boolean transport(byte[] bytes,int n){
        for(int step:new int[]{188,192,204})for(int start:new int[]{0,4}){
            if(start+3*step>=n)continue;
            boolean match=true;for(int i=0;i<4;i++)if((bytes[start+i*step]&255)!=0x47){match=false;break;}
            if(match)return true;
        }
        return false;
    }
    private static boolean isTransport(Context c,Uri uri)throws IOException{
        byte[] bytes=new byte[2048];int n=0;
        try(InputStream in=c.getContentResolver().openInputStream(uri)){
            if(in==null)throw new IOException("เปิดไฟล์ที่เลือกไม่ได้");
            while(n<bytes.length){active();int got=in.read(bytes,n,bytes.length-n);if(got<0)break;if(got==0)break;n+=got;}
        }
        return transport(bytes,n);
    }
    private static String name(Context c,Uri uri){
        try(Cursor row=c.getContentResolver().query(uri,new String[]{OpenableColumns.DISPLAY_NAME},null,null,null)){
            if(row!=null&&row.moveToFirst()&&!row.isNull(0)){
                String value=row.getString(0).replace('/','_').replace('\\','_').replaceAll("\\p{Cntrl}","_");
                if(!value.isEmpty())return value;
            }
        }catch(Exception ignored){}
        return "video";
    }
    static Uri[] prepare(Context c,Uri[] sources,Progress progress)throws Exception{
        Uri[] out=sources.clone();java.util.ArrayList<Uri> created=new java.util.ArrayList<>();
        try{
            for(int i=0;i<sources.length;i++){
                active();Uri input=sources[i];
                if(!isTransport(c,input))continue;
                String original=name(c,input),base=original.replaceFirst("(?i)\\.(?:ts|mts|m2ts)$","").replaceFirst("(?i)\\.(?:mp4|mov|webm)$","");
                if(base.isEmpty())base="video";if(base.length()>160)base=base.substring(0,160);
                progress.show("กำลังแปลงเป็น MP4 โดยไม่ลดคุณภาพ "+(i+1)+"/"+sources.length+"\n"+original+"\nกรุณาเปิดแอปไว้ระหว่างเตรียมไฟล์");
                File dir=directory(c);if(!dir.isDirectory()&&!dir.mkdirs())throw new IOException("เปิดพื้นที่เตรียมวิดีโอไม่ได้");
                File file=new File(dir,UUID.randomUUID()+".mp4");
                try{
                    remux(c,input,file,progress,original);
                    active();
                    Uri uri=FileProvider.getUriForFile(c,authority(c),file,base+".mp4");
                    created.add(uri);out[i]=uri;
                }catch(Exception e){file.delete();throw new IOException(original+" · "+(e.getMessage()==null?"แปลงเป็น MP4 ไม่สำเร็จ":e.getMessage()),e);}
            }
            active();return out;
        }catch(Exception e){deletePrepared(c,created.toArray(new Uri[0]));throw e;}
    }
    private static void remux(Context c,Uri input,File output,Progress progress,String name)throws Exception{
        MediaExtractor extractor=new MediaExtractor();MediaMuxer muxer=null;boolean started=false,complete=false;
        try{
            extractor.setDataSource(c,input,null);active();
            int count=extractor.getTrackCount();int[] tracks=new int[count],samples=new int[count];Arrays.fill(tracks,-1);
            muxer=new MediaMuxer(output.getAbsolutePath(),MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            boolean video=false;int capacity=1024*1024;long duration=0;
            for(int i=0;i<count;i++){
                MediaFormat format=extractor.getTrackFormat(i);String mime=format.getString(MediaFormat.KEY_MIME);
                if(mime==null||!mime.startsWith("audio/")&&!mime.startsWith("video/"))continue;
                if(!"video/avc".equals(mime)&&!"video/hevc".equals(mime)&&!"audio/mp4a-latm".equals(mime))
                    throw new IOException("ตัวเข้ารหัส "+mime+" ไม่รองรับการแปลงโดยไม่เข้ารหัสใหม่");
                video|=mime.startsWith("video/");
                if(format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE))capacity=Math.max(capacity,format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE));
                if(format.containsKey(MediaFormat.KEY_DURATION))duration=Math.max(duration,format.getLong(MediaFormat.KEY_DURATION));
                tracks[i]=muxer.addTrack(format);extractor.selectTrack(i);
            }
            if(!video)throw new IOException("ไม่พบแทร็กวิดีโอ H.264/H.265 ในไฟล์");
            if(Build.VERSION.SDK_INT<28)capacity=Math.max(capacity,16*1024*1024);
            if(capacity>MAX_SAMPLE)throw new IOException("เฟรมวิดีโอใหญ่เกินหน่วยความจำสำหรับแปลง");
            ByteBuffer buffer=ByteBuffer.allocateDirect(capacity);
            MediaCodec.BufferInfo info=new MediaCodec.BufferInfo();muxer.start();started=true;
            long lastUpdate=0;
            while(true){
                active();int track=extractor.getSampleTrackIndex();if(track<0)break;
                if(track>=count||tracks[track]<0)throw new IOException("แทร็กวิดีโอไม่ถูกต้อง");
                int flags=extractor.getSampleFlags();
                if((flags&(MediaExtractor.SAMPLE_FLAG_ENCRYPTED|MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME))!=0)throw new IOException("ไฟล์เข้ารหัสหรือเฟรมไม่สมบูรณ์");
                if(Build.VERSION.SDK_INT>=28){
                    long needed=extractor.getSampleSize();if(needed>MAX_SAMPLE)throw new IOException("เฟรมวิดีโอใหญ่เกินหน่วยความจำสำหรับแปลง");
                    if(needed>buffer.capacity())buffer=ByteBuffer.allocateDirect((int)needed);
                }
                buffer.clear();int n=extractor.readSampleData(buffer,0);long time=extractor.getSampleTime();
                if(n<=0||n>buffer.capacity()||time<0)throw new IOException("ข้อมูลวิดีโอไม่สมบูรณ์");
                if(output.getParentFile().getUsableSpace()<n+65536L)throw new IOException("พื้นที่เครื่องไม่พอสำหรับ MP4 ชั่วคราว");
                buffer.position(0);buffer.limit(n);
                info.set(0,n,time,(flags&MediaExtractor.SAMPLE_FLAG_SYNC)!=0?MediaCodec.BUFFER_FLAG_KEY_FRAME:0);
                muxer.writeSampleData(tracks[track],buffer,info);samples[track]++;
                long now=android.os.SystemClock.elapsedRealtime();if(now-lastUpdate>=750){lastUpdate=now;progress.show("กำลังแปลงเป็น MP4\n"+name+"\n"+(duration>0?Math.min(99,time*100/duration)+"%":"กำลังคัดลอกแทร็กวิดีโอและเสียง"));}
                if(!extractor.advance())break;
            }
            active();for(int i=0;i<count;i++)if(tracks[i]>=0&&samples[i]==0)throw new IOException("แทร็กวิดีโอหรือเสียงไม่มีข้อมูล");
            muxer.stop();started=false;complete=true;
        }catch(InterruptedIOException e){throw e;}
        catch(IOException e){throw e;}
        catch(Exception e){throw new IOException("แปลง MPEG-TS ไม่สำเร็จ · รูปแบบแทร็กไม่รองรับหรือไฟล์เสีย",e);}
        finally{if(muxer!=null){if(started)try{muxer.stop();}catch(Exception ignored){}try{muxer.release();}catch(Exception ignored){}}extractor.release();if(!complete)output.delete();}
        try(RandomAccessFile check=new RandomAccessFile(output,"r")){if(check.length()<16)throw new IOException("MP4 ที่แปลงไม่สมบูรณ์");check.seek(4);if(check.readInt()!=0x66747970)throw new IOException("ไม่ได้ผลลัพธ์ MP4 ที่ถูกต้อง");}
    }
}
