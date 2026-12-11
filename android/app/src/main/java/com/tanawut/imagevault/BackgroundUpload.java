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
    private static final int ID=817, CHUNK=16*1024*1024;
    private static final int MAX_PARTS=10_000; // R2 multipart protocol
    static volatile boolean running=false;
    private static volatile BackgroundUpload instance;
    private static volatile Job[] jobs=new Job[0];
    static final class Job {
        final Uri uri;final JSONObject ticket;final String name;final long size;final String queueKey=java.util.UUID.randomUUID().toString();
        volatile long sent,inFlight;volatile int speed;volatile String status="รออัปโหลด";volatile boolean paused,removed,finished,failed,finalizing,duplicate;
        volatile long retryAt;
        Job(Uri u,JSONObject t)throws JSONException{uri=u;ticket=t;name=t.optString("name","ไฟล์");size=t.getLong("size");}
        int percent(){return size>0?(int)Math.min(100,Math.max(sent,inFlight)*100/size):0;}
        boolean terminal(){return finished||failed;}
    }
    static Job[] snapshot(){return jobs.clone();}
    static void pause(Job j,boolean value){if(j.terminal()||j.finalizing||j.removed)return;j.paused=value;j.retryAt=0;j.status=value?"พัก":"รออัปโหลด";BackgroundUpload s=instance;if(s!=null&&value&&s.current==j)s.disconnect();}
    static void remove(Job j){if(j.terminal()||j.finalizing)return;j.removed=true;j.paused=false;j.retryAt=0;j.status="กำลังยกเลิก";BackgroundUpload s=instance;if(s!=null&&s.current==j)s.disconnect();}
    static void cancelAll(){for(Job j:jobs)remove(j);}
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private volatile boolean stopping;
    private long deadline,networkChecked;private boolean cachedWifi;
    private volatile Job current;
    private volatile HttpsURLConnection active;
    private PowerManager.WakeLock wake;
    private NotificationManager notifications;
    @Override public void onCreate(){super.onCreate();instance=this;notifications=getSystemService(NotificationManager.class);notifications.createNotificationChannel(new NotificationChannel(CHANNEL,"Image Vault uploads",NotificationManager.IMPORTANCE_LOW));}
    private void notifySafe(int id,Notification n){if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED)return;notifications.notify(id,n);}
    private Notification notice(String text,int done,int total,boolean ongoing){
        Notification.Builder b=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.stat_sys_upload).setContentTitle("Image Vault").setContentText(text).setVisibility(Notification.VISIBILITY_PRIVATE).setOngoing(ongoing).setOnlyAlertOnce(true);
        b.setContentIntent(PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT));
        if(ongoing){PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,BackgroundUpload.class).setAction("cancel"),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);b.addAction(new Notification.Action.Builder(null,"ยกเลิกทั้งหมด",stop).build()).setProgress(total,done,total==0);}
        return b.build();
    }
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent!=null&&"cancel".equals(intent.getAction())){cancelAll();if(!running)stopSelf();return START_NOT_STICKY;}
        if(running)return START_NOT_STICKY;
        running=true;stopping=false;Notification n=notice("กำลังเตรียมอัปโหลด",0,0,true);
        if(Build.VERSION.SDK_INT>=29)startForeground(ID,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);else startForeground(ID,n);
        if(intent==null){stopSelf();return START_NOT_STICKY;}
        PowerManager pm=getSystemService(PowerManager.class);wake=pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"ImageVault:upload");wake.acquire(21600000L);
        worker.execute(()->runBatch(intent));return START_NOT_STICKY;
    }
    private void update(){
        long done=0,total=0;int ok=0,removed=0,duplicates=0;
        for(Job j:jobs){if(j.removed){removed++;continue;}total+=j.size;done+=j.sent;if(j.duplicate)duplicates++;else if(j.finished)ok++;}
        int pct=total==0?0:(int)Math.min(100,done*100/total);
        notifySafe(ID,notice("สำเร็จ "+ok+" · ซ้ำ "+duplicates+" · ยกเลิก "+removed+" · "+pct+"%",pct,100,true));
    }
    private void runBatch(Intent intent){
        try{
            String origin=OriginPolicy.normalize(intent.getStringExtra("origin"));
            if(origin==null||!origin.equals(getSharedPreferences("vault-config",MODE_PRIVATE).getString("origin","")))throw new IOException("Invalid origin");
            JSONArray tickets=new JSONArray(intent.getStringExtra("tickets"));ClipData clip=intent.getClipData();int total=tickets.length();
            if(clip==null||total!=clip.getItemCount()||total<1||total>30)throw new IOException("Invalid selection");
            Job[] list=new Job[total];for(int i=0;i<total;i++){Uri uri=clip.getItemAt(i).getUri();if(uri==null||!"content".equals(uri.getScheme()))throw new IOException("Invalid URI");list[i]=new Job(uri,tickets.getJSONObject(i));}jobs=list;
            deadline=SystemClock.elapsedRealtime()+21000000L;
            while(!stopping&&SystemClock.elapsedRealtime()<deadline){
                boolean pending=false,worked=false;
                for(Job j:list){
                    if(stopping)break;if(j.terminal())continue;pending=true;
                    if(j.paused||j.retryAt>SystemClock.elapsedRealtime())continue;
                    worked=true;current=j;
                    try{
                        if(j.removed){JSONObject result=call(origin,j,"cancel",-1,null,0);if(result.optBoolean("completed")){j.removed=false;finish(j);}else{j.failed=true;j.status="ยกเลิกแล้ว";}}
                        else process(origin,j);
                    }catch(Permanent ex){j.failed=true;j.status=j.removed?"ยกเลิกแล้ว (รอล้างส่วนชั่วคราว)":"ไม่สำเร็จ · HTTP "+ex.code;}
                    catch(Exception ex){if(!j.paused&&!j.removed){j.status="รอการเชื่อมต่อ · จะลองใหม่";j.retryAt=SystemClock.elapsedRealtime()+5000;}else if(j.removed){j.status="รอยกเลิกเมื่อเชื่อมต่อ";j.retryAt=SystemClock.elapsedRealtime()+5000;}}
                    finally{current=null;j.finalizing=false;j.inFlight=j.sent;j.speed=0;update();}
                }
                if(!pending)break;if(!worked)SystemClock.sleep(750);
            }
            for(Job j:list)if(!j.terminal()){j.failed=true;j.status=j.removed?"ยกเลิกแล้ว (รอล้างส่วนชั่วคราว)":"หมดเวลางานอัปโหลด";}
            boolean allFinished=true;for(Job j:list)if(!j.finished||j.removed)allFinished=false;
            String draftId=intent.getStringExtra("draftId");
            if(allFinished&&draftId!=null)UploadDraft.clear(this,origin,draftId);
        }catch(Exception ignored){}
        finally{VideoImport.deletePrepared(this,intent.getClipData());new Handler(Looper.getMainLooper()).post(()->{stopForeground(STOP_FOREGROUND_REMOVE);int ok=0,duplicates=0;for(Job j:jobs){if(j.duplicate)duplicates++;else if(j.finished)ok++;}notifySafe(ID+1,notice("อัปโหลดสำเร็จ "+ok+"/"+jobs.length+" · ข้ามไฟล์ซ้ำ "+duplicates,0,0,false));stopSelf();});}
    }
    private void process(String origin,Job j)throws Exception{
        if(j.size<1||(j.size-1)/CHUNK+1>MAX_PARTS)throw new Permanent(400);
        JSONObject status=call(origin,j,"status",-1,null,0);
        if(status.optBoolean("duplicate")){skipDuplicate(j);return;}if(status.optBoolean("completed")){finish(j);return;}
        if(status.optInt("chunkSize")!=CHUNK)throw new Permanent(400);
        int next=status.getInt("next"),count=(int)((j.size+CHUNK-1)/CHUNK);
        if(next<0||next>count)throw new Permanent(400);
        j.sent=Math.min(j.size,(long)next*CHUNK);j.inFlight=j.sent;j.status="กำลังอัปโหลด";update();
        try(InputStream in=getContentResolver().openInputStream(j.uri)){
            if(in==null)throw new Permanent(400);
            long skip=j.sent;while(skip>0){long n=in.skip(skip);if(n<=0){if(in.read()==-1)throw new Permanent(400);n=1;}skip-=n;}
            while(next<count&&!stopping&&!j.paused&&!j.removed){
                int len=(int)Math.min(CHUNK,j.size-(long)next*CHUNK);
                if(j.paused||j.removed||stopping)return;
                // R2 still uses 16 MiB parts; stream a small buffer from the original URI.
                // A failed request reopens the URI at the server-confirmed offset.
                JSONObject result=call(origin,j,"part",next,in,len);if(result.optBoolean("duplicate")){skipDuplicate(j);return;}int confirmed=result.getInt("next");
                if(confirmed!=next+1)throw new IOException("Unexpected confirmation");next=confirmed;j.sent=Math.min(j.size,(long)next*CHUNK);j.inFlight=j.sent;j.speed=0;update();
            }
        }
        if(stopping||j.paused||j.removed)return;
        j.finalizing=true;j.status="กำลังบันทึก";JSONObject result=call(origin,j,"finish",-1,null,0);
        if(result.optBoolean("duplicate")){skipDuplicate(j);return;}if(!result.optBoolean("completed"))throw new IOException("Not finalized");finish(j);
    }
    private void skipDuplicate(Job j){j.duplicate=true;j.sent=j.size;j.inFlight=j.size;j.speed=0;j.finished=true;j.status="ข้าม · ชื่อไฟล์ซ้ำ";}
    private void finish(Job j){j.sent=j.size;j.inFlight=j.size;j.speed=0;j.finished=true;j.status="บันทึกแล้ว";}
    private static final class Permanent extends IOException{final int code;Permanent(int c){code=c;}}
    private int currentRate(){long now=SystemClock.elapsedRealtime();if(networkChecked==0||now-networkChecked>=1000){cachedWifi=TransferPolicy.wifi(this);networkChecked=now;}return TransferPolicy.uploadRate(this,cachedWifi);}
    private boolean mayWrite(Job j){return !stopping&&!j.paused&&!j.removed&&SystemClock.elapsedRealtime()<deadline;}
    private JSONObject call(String origin,Job j,String action,int index,InputStream source,int length)throws Exception{
        if(stopping)throw new IOException("Stopped");
        String path="/api/background-upload-chunks?action="+action+(index>=0?"&index="+index:"");
        HttpsURLConnection c=(HttpsURLConnection)new URL(origin+path).openConnection();active=c;
        try{
            c.setInstanceFollowRedirects(false);c.setConnectTimeout(15000);c.setReadTimeout(180000);c.setRequestMethod("POST");c.setDoOutput(true);c.setFixedLengthStreamingMode(length);c.setRequestProperty("Content-Type","application/octet-stream");c.setRequestProperty("X-Vault-Upload-Ticket",j.ticket.getString("ticket"));
            if(!action.equals("cancel")&&(j.paused||j.removed))throw new IOException("Paused");
            try(OutputStream out=c.getOutputStream()){
                if(source!=null){long sampleAt=SystemClock.elapsedRealtime(),sampleBytes=0;j.inFlight=j.sent;j.speed=0;
                    byte[] buffer=new byte[8192];
                    for(int p=0;p<length;){
                        if(!mayWrite(j))throw new IOException("Paused");
                        int cap=currentRate(),want=Math.min(length-p,cap==0?buffer.length:Math.max(256,Math.min(4096,cap*200)));
                        int n=source.read(buffer,0,want);if(n<0)throw new Permanent(400);if(n==0)throw new IOException("Document returned no bytes");
                        TransferPacer.await(n,this::currentRate,SystemClock::elapsedRealtime,SystemClock::sleep,()->mayWrite(j));
                        out.write(buffer,0,n);p+=n;j.inFlight=Math.min(j.size,j.sent+p);sampleBytes+=n;
                        long now=SystemClock.elapsedRealtime();if(now-sampleAt>=1000){j.speed=(int)Math.round(sampleBytes/(double)(now-sampleAt));sampleAt=now;sampleBytes=0;}
                    }
                }
            }
            int code=c.getResponseCode();InputStream stream=code>=400?c.getErrorStream():c.getInputStream();String body="";
            if(stream!=null)try(InputStream in=stream;ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] buf=new byte[4096];int n;while((n=in.read(buf))!=-1){if(out.size()+n>65536)throw new IOException("Response too large");out.write(buf,0,n);}body=out.toString("UTF-8");}
            if(code>=200&&code<300)return new JSONObject(body);
            if(code==409&&action.equals("cancel")){JSONObject result=new JSONObject(body);if(result.optBoolean("completed"))return result;}
            if(code==409||code==408||code==429||code>=500&&code!=507)throw new IOException("Retry");
            throw new Permanent(code);
        }finally{active=null;c.disconnect();}
    }
    private void disconnect(){HttpsURLConnection c=active;if(c!=null)new Thread(c::disconnect,"vault-cancel").start();}
    @Override public void onTimeout(int startId,int fgsType){stopping=true;disconnect();stopSelf();}
    @Override public void onDestroy(){stopping=true;disconnect();worker.shutdownNow();if(wake!=null&&wake.isHeld())wake.release();running=false;instance=null;jobs=new Job[0];super.onDestroy();}
    @Override public IBinder onBind(Intent intent){return null;}
}
