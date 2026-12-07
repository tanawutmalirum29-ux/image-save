package com.tanawut.imagevault;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

public final class DownloadSpoolCheck {
    public static void main(String[] args)throws Exception{
        int p=DownloadSpool.PART;
        long large=12_000_000_000L;DownloadSpool.validate(0,large);
        if(DownloadSpool.checkpoint(DownloadSpool.packedLength(0,large),0,large)!=large)throw new AssertionError("large checkpoint");
        if(DownloadSpool.position(0,((large/p)-1)*p)<=Integer.MAX_VALUE)throw new AssertionError("large file offset");
        if(DownloadSpool.checkpoint(0,0,p+17)!=0||DownloadSpool.checkpoint(p+28,0,p+17)!=p||DownloadSpool.checkpoint(p+33,0,p+17)!=p||DownloadSpool.checkpoint(p+73,0,p+17)!=p+17)throw new AssertionError("checkpoint");
        if(DownloadSpool.checkpoint(0,p,p+17)!=p||DownloadSpool.checkpoint(45,p,p+17)!=p+17)throw new AssertionError("resume prefix");
        File f=Files.createTempFile("vault-download-check",".enc").toFile();
        try{
            byte[] key=new byte[32],plain=new byte[p];Arrays.fill(plain,(byte)7);String job="12345678-1234-1234-1234-123456789abc",id="87654321-1234-1234-1234-123456789abc";
            byte[] packed=DownloadSpool.seal(key,job,id,0,plain);
            if(packed.length!=p+28||Arrays.equals(packed,plain))throw new AssertionError("ciphertext");
            DownloadSpool.append(f,0,p+17,0,packed);
            try(RandomAccessFile out=new RandomAccessFile(f,"rw")){out.seek(out.length());out.write(new byte[5]);}
            if(DownloadSpool.offset(f,0,p+17)!=p)throw new AssertionError("torn write");
            byte[] last=DownloadSpool.seal(key,job,id,p,new byte[17]);DownloadSpool.append(f,0,p+17,p,last);
            if(DownloadSpool.offset(f,0,p+17)!=p+17)throw new AssertionError("completion");
            byte[] read=DownloadSpool.read(f,0,p+17,0);Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,new SecretKeySpec(key,"AES"),new GCMParameterSpec(128,Arrays.copyOf(read,12)));
            cipher.updateAAD(("vault-native-v1:"+job+":"+id+":0").getBytes(StandardCharsets.UTF_8));
            if(!Arrays.equals(plain,cipher.doFinal(Arrays.copyOfRange(read,12,read.length))))throw new AssertionError("wrong plaintext");
            try{DownloadSpool.read(f,0,p+17,1);throw new AssertionError("invalid offset");}catch(IOException expected){}
        }finally{if(!f.delete())throw new AssertionError("cleanup");}
    }
}
