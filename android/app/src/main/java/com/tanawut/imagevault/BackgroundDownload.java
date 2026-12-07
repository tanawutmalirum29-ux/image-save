package com.tanawut.imagevault;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;
import android.util.Base64;
import org.json.*;
import java.io.*;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;
import java.util.Arrays;
import java.util.concurrent.*;

/** Native foreground service: independent of the Activity and destroyed WebView. */
public final class BackgroundDownload extends Service {
    private static final int ID=818;
    private static final String CHANNEL="vault_download";
    static volatile boolean running=false;
    private static volatile BackgroundDownload instance;
    private static volatile Job[] jobs=new Job[0];
    private static volatile String batchOrigin="";
    private static final class Job {
        final String jobId,id,etag,ticket;final long start,total;final boolean manual;final byte[] key;
        volatile long done;volatile int speed;volatile boolean finished,failed;volatile String state="รอคิว";
        Job(JSONObject j)throws Exception{
            jobId=DownloadSpool.uuid(j.getString("jobId"));id=DownloadSpool.uuid(j.getString("id"));start=j.getLong("start");total=j.getLong("total");DownloadSpool.validate(start,total);
            etag=j.getString("etag");ticket=j.getString("ticket");if(etag.isEmpty()||etag.length()>256||ticket.isEmpty()||ticket.length()>2048)throw new IllegalArgumentException("Invalid ticket");
            key=Base64.decode(j.getString("secret"),Base64.NO_WRAP);if(key.length!=32)throw new IllegalArgumentException("Invalid key");manual=j.optBoolean("manual");
        }
        boolean terminal(){return finished||failed;}
    }
    static synchronized void enqueue(Context c,String origin,JSONArray input)throws Exception{
        if(running)throw new IllegalStateException("มีคิวดาวน์โหลดอยู่แล้ว");
        if(!origin.equals(OriginPolicy.normalize(origin))||!origin.equals(c.getSharedPreferences("vault-config",MODE_PRIVATE).getString("origin","")))throw new IOException("Invalid origin");
        if(input.length()<1||input.length()>100)throw new IllegalArgumentException("Invalid queue");
        Job[] list=new Job[input.length()];java.util.HashSet<String> seen=new java.util.HashSet<>();
        try{
            for(int i=0;i<list.length;i++){Job j=new Job(input.getJSONObject(i));list[i]=j;if(!seen.add(j.jobId))throw new IllegalArgumentException("Duplicate job");j.done=DownloadSpool.offset(DownloadSpool.file(c,origin,j.jobId),j.start,j.total);}
            jobs=list;batchOrigin=origin;running=true;TransferPolicy.pause(c,false);
            c.startForegroundService(new Intent(c,BackgroundDownload.class));
        }catch(Exception e){for(Job j:list)if(j!=null)Arrays.fill(j.key,(byte)0);jobs=new Job[0];batchOrigin="";running=false;throw e;}
    }
    private static Job find(String id){for(Job j:jobs)if(j.jobId.equals(id))return j;return null;}
    static JSONObject status(Context c,String origin,JSONArray specs)throws Exception{
        JSONArray rows=new JSONArray();
        if(specs!=null){if(specs.length()>100)throw new IllegalArgumentException("Too many jobs");
            for(int i=0;i<specs.length();i++){
                JSONObject s=specs.getJSONObject(i);String job=DownloadSpool.uuid(s.getString("jobId"));long start=s.getLong("start"),total=s.getLong("total");DownloadSpool.validate(start,total);
                long done; synchronized(DownloadSpool.LOCK){done=DownloadSpool.offset(DownloadSpool.file(c,origin,job),start,total);}Job active=origin.equals(batchOrigin)?find(job):null;
                rows.put(new JSONObject().put("jobId",job).put("offset",done).put("active",running&&active!=null&&!active.terminal()).put("state",done==total?"พร้อมนำเข้าคลัง":active!=null?active.state:"พัก · เปิดคลังเพื่อทำต่อ").put("speed",active!=null?active.speed:0));
            }
        }
        return new JSONObject().put("ok",true).put("running",running).put("paused",TransferPolicy.paused(c)).put("jobs",rows);
    }
    static void pause(Context c,boolean value){TransferPolicy.pause(c,value);BackgroundDownload s=instance;if(value&&s!=null)s.disconnect();}
    static void delete(Context c,String origin,String id)throws Exception{
        String job=DownloadSpool.uuid(id);Job j=origin.equals(batchOrigin)?find(job):null;
        if(j!=null&&!j.terminal()&&DownloadSpool.offset(DownloadSpool.file(c,origin,job),j.start,j.total)<j.total)throw new IOException("งานยังทำอยู่");
        synchronized(DownloadSpool.LOCK){File f=DownloadSpool.file(c,origin,job);if(f.exists()&&!f.delete())throw new IOException("ลบส่วนดาวน์โหลดไม่ได้");}
    }
    static void clear(Context c,String origin)throws Exception{
        if(origin.equals(batchOrigin)){BackgroundDownload s=instance;if(s!=null){s.stopping=true;s.disconnect();}else{for(Job j:jobs)Arrays.fill(j.key,(byte)0);jobs=new Job[0];batchOrigin="";}}
        synchronized(DownloadSpool.LOCK){File[] files=DownloadSpool.root(c,origin).listFiles();if(files!=null)for(File f:files)if(f.isFile()&&!f.delete())throw new IOException("ลบส่วนดาวน์โหลดไม่ได้");}
    }
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private volatile boolean stopping;
    private volatile HttpsURLConnection active;
    private PowerManager.WakeLock wake;
    private NotificationManager notifications;
    private boolean started,cachedWifi,cachedOnline;
    private long networkAt,deadline;
    @Override public void onCreate(){super.onCreate();instance=this;notifications=getSystemService(NotificationManager.class);notifications.createNotificationChannel(new NotificationChannel(CHANNEL,"Image Vault downloads",NotificationManager.IMPORTANCE_LOW));}
    private Notification notice(String message,int progress,boolean ongoing){
        Notification.Builder b=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("Image Vault · ดาวน์โหลดออฟไลน์").setContentText(message).setVisibility(Notification.VISIBILITY_PRIVATE).setOngoing(ongoing).setOnlyAlertOnce(true).setContentIntent(PendingIntent.getActivity(this,8,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT));
        if(ongoing){boolean paused=TransferPolicy.paused(this);PendingIntent action=PendingIntent.getService(this,9,new Intent(this,BackgroundDownload.class).setAction(paused?"resume":"pause"),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);b.addAction(new Notification.Action.Builder(null,paused?"ทำต่อ":"พัก",action).build()).setProgress(100,progress,false);}
        return b.build();
    }
    private void notifySafe(Notification n){if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED)return;notifications.notify(ID,n);}
    private void update(String message){long done=0,total=0;int count=0;for(Job j:jobs){done+=Math.max(0,j.done-j.start);total+=j.total-j.start;if(j.finished)count++;}int pct=total>0?(int)Math.min(100,done*100.0/total):0;notifySafe(notice(message+" · "+count+"/"+jobs.length+" ไฟล์ · "+pct+"%",pct,true));}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent!=null&&intent.getAction()!=null){if(started){pause(this,"pause".equals(intent.getAction()));update(TransferPolicy.paused(this)?"พัก":"กำลังทำงาน");}else stopSelf();return START_NOT_STICKY;}
        if(started)return START_NOT_STICKY;started=true;stopping=false;
        Notification n=notice("กำลังเตรียมคิว",0,true);if(Build.VERSION.SDK_INT>=29)startForeground(ID,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);else startForeground(ID,n);
        if(!running||jobs.length==0){stopSelf();return START_NOT_STICKY;}
        PowerManager pm=getSystemService(PowerManager.class);wake=pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"ImageVault:download");wake.acquire(21600000L);
        deadline=SystemClock.elapsedRealtime()+21000000L;final Job[] list=jobs;final String origin=batchOrigin;worker.execute(()->runBatch(origin,list));return START_NOT_STICKY;
    }
    private void network(){long now=SystemClock.elapsedRealtime();if(networkAt==0||now-networkAt>=1000){cachedWifi=TransferPolicy.wifi(this);cachedOnline=TransferPolicy.online(this);networkAt=now;}}
    private int rate(){network();return TransferPolicy.downloadRate(this,cachedWifi);}
    private String reason(Job j){network();return TransferPolicy.waitReason(this,cachedWifi,cachedOnline,j.manual);}
    private boolean mayRead(Job j){return !stopping&&SystemClock.elapsedRealtime()<deadline&&reason(j).isEmpty();}
    private void runBatch(String origin,Job[] list){
        try{
            for(Job j:list){
                if(stopping||SystemClock.elapsedRealtime()>=deadline)break;
                File f=DownloadSpool.file(this,origin,j.jobId);j.done=DownloadSpool.offset(f,j.start,j.total);
                while(j.done<j.total&&!stopping&&SystemClock.elapsedRealtime()<deadline){
                    String why=reason(j);if(!why.isEmpty()){j.state=why;j.speed=0;update(why);SystemClock.sleep(1500);continue;}
                    try{
                        j.state="กำลังดาวน์โหลด";long offset=j.done;int len=(int)Math.min(DownloadSpool.PART,j.total-offset);
                        if(f.getParentFile().getUsableSpace()<len+DownloadSpool.OVERHEAD){j.state="พื้นที่เครื่องไม่พอ";j.speed=0;update(j.state);SystemClock.sleep(15000);continue;}
                        byte[] clear=readPart(origin,j,offset,len);
                        try{
                            byte[] packed=DownloadSpool.seal(j.key,j.jobId,j.id,offset,clear);
                            synchronized(DownloadSpool.LOCK){if(!mayRead(j))throw new IOException("Paused");DownloadSpool.append(f,j.start,j.total,offset,packed);}
                        }finally{Arrays.fill(clear,(byte)0);}
                        j.done=offset+len;update("กำลังดาวน์โหลด");
                    }catch(Permanent e){j.failed=true;j.state="ต้องเปิดคลังเพื่อต่อสิทธิ์ (HTTP "+e.code+")";j.speed=0;break;}
                    catch(Exception e){j.speed=0;j.state=reason(j);if(j.state.isEmpty())j.state="รอเชื่อมต่อใหม่";update(j.state);SystemClock.sleep(2500);}
                }
                if(j.done==j.total){j.finished=true;j.state="พร้อมนำเข้าคลัง";j.speed=0;}Arrays.fill(j.key,(byte)0);
            }
        }catch(Exception ignored){}
        finally{for(Job j:list)Arrays.fill(j.key,(byte)0);new Handler(Looper.getMainLooper()).post(()->{int complete=0;for(Job j:list)if(j.finished)complete++;stopForeground(STOP_FOREGROUND_REMOVE);notifySafe(notice(complete==list.length?"ดาวน์โหลดครบ · เปิดคลังเพื่อดูไฟล์":"บันทึกส่วนที่โหลดแล้ว · เปิดคลังเพื่อทำต่อ",100,false));stopSelf();});}
    }
    private static final class Permanent extends IOException{final int code;Permanent(int c){code=c;}}
    private byte[] readPart(String origin,Job j,long offset,int len)throws Exception{
        byte[] clear=new byte[len];int at=0;long sampleAt=SystemClock.elapsedRealtime(),sampleBytes=0;
        try{while(at<len){
            if(!mayRead(j))throw new IOException("Paused");
            int cap=rate(),requestSize=Math.min(len-at,cap==0?DownloadSpool.PART:Math.max(1000,cap*1000));
            long start=offset+at,end=start+requestSize-1;
            HttpsURLConnection c=(HttpsURLConnection)new URL(origin+"/api/background-download").openConnection();active=c;
            try{
                c.setInstanceFollowRedirects(false);c.setUseCaches(false);c.setConnectTimeout(15000);c.setReadTimeout(20000);c.setRequestProperty("Range","bytes="+start+"-"+end);c.setRequestProperty("Accept-Encoding","identity");c.setRequestProperty("X-Vault-Download-Ticket",j.ticket);
                int code=c.getResponseCode();if(code==401||code==403||code==404||code==409||code==416)throw new Permanent(code);
                if(code!=206||!j.etag.equals(c.getHeaderField("ETag"))||!("bytes "+start+"-"+end+"/"+j.total).equals(c.getHeaderField("Content-Range")))throw new IOException("Invalid range");
                int got=0;try(InputStream in=c.getInputStream()){
                    while(got<requestSize){if(!mayRead(j))throw new IOException("Paused");int n=in.read(clear,at+got,Math.min(4096,requestSize-got));if(n<0)throw new IOException("Incomplete range");if(n==0)continue;
                        TransferPacer.await(n,this::rate,SystemClock::elapsedRealtime,SystemClock::sleep,()->mayRead(j));got+=n;sampleBytes+=n;long now=SystemClock.elapsedRealtime();if(now-sampleAt>=1000){j.speed=(int)Math.round(sampleBytes/(double)(now-sampleAt));sampleAt=now;sampleBytes=0;}
                    }
                }
                at+=got;
            }finally{active=null;c.disconnect();}
        }
        return clear;
        }catch(Exception e){Arrays.fill(clear,(byte)0);throw e;}
    }
    private void disconnect(){HttpsURLConnection c=active;if(c!=null)new Thread(c::disconnect,"vault-download-pause").start();}
    @Override public void onTimeout(int startId,int fgsType){stopping=true;disconnect();stopSelf();}
    @Override public void onDestroy(){stopping=true;disconnect();worker.shutdownNow();if(wake!=null&&wake.isHeld())wake.release();for(Job j:jobs)Arrays.fill(j.key,(byte)0);jobs=new Job[0];batchOrigin="";running=false;instance=null;super.onDestroy();}
    @Override public IBinder onBind(Intent intent){return null;}
}
