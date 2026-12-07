package com.tanawut.imagevault;

import android.content.Context;
import android.util.Base64;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Only authenticated ciphertext is persisted. Each 256 KiB record is a durable checkpoint. */
final class DownloadSpool {
    static final int PART=256*1024, OVERHEAD=28;
    // Limit only to values represented exactly by the JavaScript bridge.
    static final long MAX=9007199254740991L;
    static final Object LOCK=new Object();
    static String uuid(String id){if(id==null||!id.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"))throw new IllegalArgumentException("Invalid ID");return UUID.fromString(id).toString();}
    static void validate(long start,long total){if(total<1||total>MAX||start<0||start>total||(start!=total&&start%PART!=0))throw new IllegalArgumentException("Invalid size");}
    static File root(Context c,String origin)throws Exception{
        String name=Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(origin.getBytes(StandardCharsets.UTF_8)),Base64.URL_SAFE|Base64.NO_PADDING|Base64.NO_WRAP);
        File dir=new File(new File(c.getNoBackupFilesDir(),"vault-downloads"),name);if(!dir.exists()&&!dir.mkdirs()&&!dir.isDirectory())throw new IOException("Storage unavailable");return dir;
    }
    static File file(Context c,String origin,String job)throws Exception{return new File(root(c,origin),uuid(job)+".enc");}
    static long packedLength(long start,long total){long n=total-start;return n+((n+PART-1)/PART)*OVERHEAD;}
    static long checkpoint(long length,long start,long total){
        validate(start,total);if(length==packedLength(start,total))return total;
        if(length<0||length>packedLength(start,total))throw new IllegalArgumentException("Invalid checkpoint");
        return Math.min(total,start+(length/(PART+OVERHEAD))*PART);
    }
    static long position(long start,long offset){return ((offset-start)/PART)*(PART+OVERHEAD);}
    static long offset(File f,long start,long total){return checkpoint(f.length(),start,total);}
    static void append(File f,long start,long total,long offset,byte[] packed)throws Exception{
        synchronized(LOCK){
            long actual=offset(f,start,total);if(actual!=offset||offset>=total||packed.length!=Math.min(PART,total-offset)+OVERHEAD)throw new IOException("Checkpoint mismatch");
            try(RandomAccessFile out=new RandomAccessFile(f,"rw")){
                long pos=position(start,offset);out.setLength(pos);out.seek(pos);out.write(packed);out.getFD().sync();
            }
        }
    }
    static byte[] read(File f,long start,long total,long at)throws Exception{
        synchronized(LOCK){
            long done=offset(f,start,total);
            if(at<start||at>=total||(at-start)%PART!=0||at+Math.min(PART,total-at)>done)throw new IOException("Checkpoint not available");
            byte[] packed=new byte[(int)Math.min(PART,total-at)+OVERHEAD];
            try(RandomAccessFile in=new RandomAccessFile(f,"r")){in.seek(position(start,at));in.readFully(packed);}
            return packed;
        }
    }
    static byte[] seal(byte[] key,String job,String id,long offset,byte[] clear)throws Exception{
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE,new SecretKeySpec(key,"AES"));
        cipher.updateAAD(("vault-native-v1:"+job+":"+id+":"+offset).getBytes(StandardCharsets.UTF_8));
        byte[] iv=cipher.getIV(),data=cipher.doFinal(clear);if(iv.length!=12)throw new IOException("Invalid IV");
        byte[] out=new byte[iv.length+data.length];System.arraycopy(iv,0,out,0,iv.length);System.arraycopy(data,0,out,iv.length,data.length);return out;
    }
}
