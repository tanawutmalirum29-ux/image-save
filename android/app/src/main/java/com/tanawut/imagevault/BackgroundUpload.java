package com.tanawut.imagevault;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.*;
import org.json.*;
import java.io.*;
import java.net.*;
import javax.net.ssl.HttpsURLConnection;
import java.util.concurrent.*;

public final class BackgroundUpload extends Service {
    private static final String CHANNEL="vault_upload";
    private static final int ID=817;
    static volatile boolean running=false;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private volatile boolean cancelled;
    private volatile HttpsURLConnection active;
    private PowerManager.WakeLock wake;
    private NotificationManager notifications;
    @Override public void onCreate(){
        super.onCreate();
        notifications=getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL,"Image Vault uploads",NotificationManager.IMPORTANCE_LOW));
    }
    private void notifySafe(int id,Notification n){
        if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED)return;
        notifications.notify(id,n);
    }
    private Notification notice(String text,int done,int total,boolean ongoing){
        Notification.Builder b=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("Image Vault").setContentText(text).setVisibility(Notification.VISIBILITY_PRIVATE).setOngoing(ongoing).setOnlyAlertOnce(true);
        if(ongoing){
            PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,BackgroundUpload.class).setAction("cancel"),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
            b.addAction(new Notification.Action.Builder(null,"ยกเลิก",stop).build()).setProgress(total,done,total==0);
        }
        return b.build();
    }
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent!=null&&"cancel".equals(intent.getAction())){cancel();return START_NOT_STICKY;}
        if(running)return START_NOT_STICKY;
        running=true;cancelled=false;
        Notification initial=notice("กำลังเตรียมอัปโหลด",0,0,true);
        if(Build.VERSION.SDK_INT>=29)startForeground(ID,initial,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);else startForeground(ID,initial);
        if(intent==null){stopSelf();return START_NOT_STICKY;}
        PowerManager pm=getSystemService(PowerManager.class);wake=pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"ImageVault:upload");wake.acquire(7200000L);
        worker.execute(()->runBatch(intent));return START_NOT_STICKY;
    }
    private void runBatch(Intent intent){
        int ok=0,total=0,failed=0;
        try{
            String origin=OriginPolicy.normalize(intent.getStringExtra("origin"));
            if(origin==null||!origin.equals(getSharedPreferences("vault-config",MODE_PRIVATE).getString("origin","")))throw new IOException("Invalid origin");
            JSONArray tickets=new JSONArray(intent.getStringExtra("tickets"));ClipData clip=intent.getClipData();total=tickets.length();
            if(clip==null||total!=clip.getItemCount()||total<1||total>30)throw new IOException("Invalid selection");
            for(int i=0;i<total&&!cancelled;i++){
                try{JSONObject ticket=tickets.getJSONObject(i);Uri uri=clip.getItemAt(i).getUri();if(uri==null||!"content".equals(uri.getScheme()))throw new IOException("Invalid URI");
                    if(upload(origin,uri,ticket))ok++;else failed++;
                }catch(Exception ignored){failed++;}
                if(!cancelled)notifySafe(ID,notice("อัปโหลด "+ok+" สำเร็จ · "+failed+" ไม่สำเร็จ",i+1,total,true));
            }
        }catch(Exception ignored){failed++;}
        finally{
            final String summary=cancelled?"ยกเลิกอัปโหลด · สำเร็จ "+ok:"อัปโหลดสำเร็จ "+ok+"/"+total+" · ไม่สำเร็จ "+failed;
            new Handler(Looper.getMainLooper()).post(()->{stopForeground(STOP_FOREGROUND_REMOVE);if(!cancelled)notifySafe(ID+1,notice(summary,0,0,false));stopSelf();});
        }
    }
    private boolean upload(String origin,Uri uri,JSONObject t)throws Exception{
        long size=t.getLong("size");String mime=t.getString("mime"),ticket=t.getString("ticket");
        if(size<1||size>50L*1024*1024||!mime.matches("image/(png|jpeg|webp)|video/(mp4|webm|quicktime)")||ticket.length()>2048)return false;
        HttpsURLConnection c=(HttpsURLConnection)new URL(origin+"/api/background-upload").openConnection();
        active=c;
        try{
            c.setInstanceFollowRedirects(false);c.setConnectTimeout(20000);c.setReadTimeout(120000);c.setRequestMethod("POST");c.setDoOutput(true);c.setFixedLengthStreamingMode(size);c.setRequestProperty("Content-Type",mime);c.setRequestProperty("X-Vault-Upload-Ticket",ticket);
            try(InputStream in=getContentResolver().openInputStream(uri);OutputStream out=c.getOutputStream()){
                if(in==null)throw new IOException("Cannot open file");
                byte[] buf=new byte[65536];long sent=0;int n;
                while((n=in.read(buf))!=-1){if(cancelled||sent+n>size)throw new IOException("Cancelled or size mismatch");out.write(buf,0,n);sent+=n;}
                if(sent!=size)throw new IOException("Size mismatch");
            }
            int status=c.getResponseCode();return status==201;
        }finally{active=null;c.disconnect();}
    }
    private void cancel(){cancelled=true;HttpsURLConnection c=active;if(c!=null)workerCancel(c);stopSelf();}
    private void workerCancel(HttpsURLConnection c){new Thread(c::disconnect,"vault-cancel").start();}
    @Override public void onTimeout(int startId,int fgsType){cancel();}
    @Override public void onDestroy(){cancelled=true;HttpsURLConnection c=active;if(c!=null)workerCancel(c);worker.shutdownNow();if(wake!=null&&wake.isHeld())wake.release();running=false;super.onDestroy();}
    @Override public IBinder onBind(Intent intent){return null;}
}
