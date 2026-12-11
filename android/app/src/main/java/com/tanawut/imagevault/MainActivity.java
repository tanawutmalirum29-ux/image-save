package com.tanawut.imagevault;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;
import android.os.SystemClock;
import android.util.Base64;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import org.json.JSONObject;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final int PICK=701, PICK_MEDIA=702;
    private static final long PICKER_GRACE_MS=15*60*1000L;
    private static final int BG=Color.rgb(17,19,23);
    private WebView web;
    private FrameLayout root;
    private View cover, fullScreenView;
    private WebChromeClient.CustomViewCallback fullScreenCallback;
    private String origin;
    private String bundledHome;
    private boolean picking=false, reopen=false, mainError=false;
    private long pickerStarted;
    private int generation;
    private ValueCallback<Uri[]> picker;
    private Uri[] uploadSelection;
    private boolean mediaPicker;
    private String activeDraftId, pickerAlbum="";
    private android.app.AlertDialog draftDialog;
    private java.util.concurrent.Future<?> videoPreparation;
    private final ExecutorService videoImports=Executors.newSingleThreadExecutor();
    private SharedPreferences prefs;
    private final ExecutorService exports=Executors.newSingleThreadExecutor();
    private volatile int exportEpoch;
    private GalleryExport activeExport;
    private String activeExportId;
    private volatile boolean foreground;
    private boolean exportBusy;

    private boolean allowed(Uri u){return u!=null&&OriginPolicy.allows(origin,u.toString());}
    private int dp(int value){return Math.round(value*getResources().getDisplayMetrics().density);}
    private TextView text(String value,int size){TextView t=new TextView(this);t.setText(value);t.setTextColor(Color.WHITE);t.setTextSize(size);return t;}
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        prefs=getSharedPreferences("vault-config",MODE_PRIVATE);
        VideoImport.cleanStaleOnce(this);
        if(saved!=null){picking=saved.getBoolean("vaultPicking");pickerStarted=saved.getLong("vaultPickerStarted");}
        pickerAlbum=prefs.getString("picker-album","");
        root=new FrameLayout(this);root.setBackgroundColor(BG);setContentView(root);
        if(Build.VERSION.SDK_INT>=30)root.setOnApplyWindowInsetsListener((v,insets)->{
            android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
            android.graphics.Insets ime=insets.getInsets(WindowInsets.Type.ime());
            if(fullScreenView!=null)v.setPadding(0,0,0,0);else v.setPadding(bars.left,bars.top,bars.right,Math.max(bars.bottom,ime.bottom));return insets;
        });
        origin=OriginPolicy.normalize(prefs.getString("origin",""));
        if(origin==null) showSetup();else openVault();
    }
    private void showSetup(){
        root.removeAllViews();
        LinearLayout box=new LinearLayout(this);box.setOrientation(LinearLayout.VERTICAL);box.setPadding(dp(24),dp(24),dp(24),dp(24));box.setGravity(Gravity.CENTER_VERTICAL);
        box.addView(text("Image Vault",30));box.addView(text("ตั้งค่าที่อยู่คลังส่วนตัวครั้งแรก\nใช้ URL HTTPS ของ Cloudflare ที่คุณเป็นเจ้าของ",15));
        EditText url=new EditText(this);url.setSingleLine(true);url.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_URI);url.setHint("https://image-save.…workers.dev");url.setTextColor(Color.WHITE);box.addView(url);
        Button enter=new Button(this);enter.setText("เปิดคลัง");box.addView(enter);
        enter.setOnClickListener(v->{String value=OriginPolicy.normalize(url.getText().toString());if(value==null){url.setError("กรอก URL HTTPS แบบไม่มี path, query หรือ port");return;}origin=value;prefs.edit().putString("origin",origin).apply();openVault();});
        root.addView(box,new FrameLayout.LayoutParams(-1,-1));
    }
    private void openVault(){
        root.removeAllViews();cover=null;
        web=new WebView(this);web.setBackgroundColor(BG);root.addView(web,new FrameLayout.LayoutParams(-1,-1));
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);s.setAllowContentAccess(false);s.setAllowFileAccessFromFileURLs(false);s.setAllowUniversalAccessFromFileURLs(false);s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);s.setSupportMultipleWindows(false);s.setMediaPlaybackRequiresUserGesture(true);
        s.setUserAgentString(s.getUserAgentString()+" ImageVaultAndroid/3");s.setSafeBrowsingEnabled(true);
        CookieManager cookies=CookieManager.getInstance();cookies.setAcceptCookie(true);cookies.setAcceptThirdPartyCookies(web,false);
        final BundledWebShell shell=new BundledWebShell(getApplicationContext(),origin,BuildConfig.VERSION_CODE);
        bundledHome=shell.home();
        // Older installations can have a root-scoped worker. Its pass-through requests
        // must resolve the APK's reserved URLs too, without changing API requests.
        ServiceWorkerController workers=ServiceWorkerController.getInstance();
        workers.getServiceWorkerWebSettings().setAllowFileAccess(false);
        workers.getServiceWorkerWebSettings().setAllowContentAccess(false);
        workers.setServiceWorkerClient(new ServiceWorkerClient(){
            @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest req){return shell.intercept(req);}
        });
        web.setWebViewClient(new WebViewClient(){
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest req){return shell.intercept(req);}
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return !allowed(request.getUrl());}
            @Override public void onReceivedSslError(WebView v,SslErrorHandler h,SslError e){h.cancel();mainError=true;showError("การเชื่อมต่อไม่ปลอดภัย");}
            @Override public void onReceivedError(WebView v,WebResourceRequest req,WebResourceError err){if(req.isForMainFrame()){mainError=true;showError("เปิดคลังไม่ได้ · ตรวจสอบอินเทอร์เน็ต หรือเข้าออนไลน์ครั้งแรกก่อน");}}
            @Override public void onReceivedHttpError(WebView v,WebResourceRequest req,WebResourceResponse response){if(req.isForMainFrame()&&WebShellPolicy.isBundlePath(req.getUrl().toString())){mainError=true;showError("เปิดหน้าจอแอปไม่ได้ กรุณาตรวจสอบไฟล์ APK ที่ติดตั้ง");}}
            @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){if(!allowed(Uri.parse(url))){mainError=true;v.stopLoading();showError("ไม่อนุญาตให้ออกจากโดเมนคลัง");}}
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail){
                if(v!=web)return true;
                // A terminated renderer cannot be reused. Preserve the native draft and lock the replacement.
                generation++;invalidateExport();hideFullScreenView();
                if(videoPreparation!=null){videoPreparation.cancel(true);videoPreparation=null;}
                picker=null;activeDraftId=null;web=null;root.removeView(v);v.destroy();releaseSelection();
                if(draftDialog!=null){draftDialog.dismiss();draftDialog=null;}
                reopen=true;showCover();
                if(foreground&&!picking){reopen=false;openVault();}
                return true;
            }
            @Override public void onPageFinished(WebView v,String url){if(v==web&&!mainError&&!reopen&&allowed(Uri.parse(url))){hideCover();if(bundledHome.equals(url)){if(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))v.evaluateJavascript("window.vaultAutoCheckUi?.()",null);else shell.updates.check(false,null);}}}
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onShowCustomView(View view, CustomViewCallback callback){showFullScreenView(view,callback);}
            @Override public void onHideCustomView(){hideFullScreenView();}
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
                if(!foreground||!allowed(Uri.parse(view.getUrl())))return false;
                if(videoPreparation!=null||picking||draftDialog!=null)return false;
                if(picker!=null)picker.onReceiveValue(null);
                picker=callback;
                Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("*/*");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                String[] types=params.getAcceptTypes();
                mediaPicker=types!=null&&String.join(",",types).contains("video/");
                if(!mediaPicker&&types!=null&&types.length>0&&!java.util.Arrays.asList(types).contains("")&&!java.util.Arrays.asList(types).contains("*/*")){
                    intent.putExtra(Intent.EXTRA_MIME_TYPES,types);
                }
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
                if(!mediaPicker){launchPicker(intent,PICK);return true;}
                if(BackgroundUpload.running){finishPicker(null);Toast.makeText(MainActivity.this,"กรุณารอคิวอัปโหลดเดิมก่อนเลือกชุดใหม่",Toast.LENGTH_LONG).show();return true;}
                UploadDraft.Entry draft=UploadDraft.get(MainActivity.this,origin);
                Runnable chooseNew=()->view.evaluateJavascript("document.getElementById('uploadAlbum')?.value||''",value->{
                    if(view!=web||picker!=callback||!foreground)return;
                    try{pickerAlbum=new org.json.JSONArray("["+value+"]").getString(0);}catch(Exception e){pickerAlbum="";}
                    prefs.edit().putString("picker-album",pickerAlbum).commit();
                    launchPicker(intent,PICK_MEDIA);
                });
                if(draft!=null){
                    draftDialog=new android.app.AlertDialog.Builder(MainActivity.this)
                        .setTitle("พบรายการอัปโหลดที่บันทึกไว้").setMessage("กู้คืน "+draft.uris.length+" ไฟล์ โดยไม่ต้องเลือกใหม่ หรือเลือกไฟล์ชุดใหม่")
                        .setPositiveButton("กู้คืน",(d,w)->{
                            if(view!=web||picker!=callback||!foreground)return;
                            if(!UploadDraft.readable(MainActivity.this,draft)){finishPicker(null);Toast.makeText(MainActivity.this,"สิทธิ์เข้าถึงไฟล์หมดแล้ว กรุณาเลือกไฟล์ใหม่",Toast.LENGTH_LONG).show();return;}
                            activeDraftId=draft.id;
                            view.evaluateJavascript("window.vaultRestoreUploadAlbum?.("+JSONObject.quote(draft.album)+")",null);
                            prepareSelection(draft.uris);
                        })
                        .setNeutralButton("เลือกใหม่",(d,w)->chooseNew.run()).setNegativeButton("ยกเลิก",(d,w)->finishPicker(null))
                        .setOnCancelListener(d->finishPicker(null)).create();
                    draftDialog.setOnDismissListener(d->draftDialog=null);draftDialog.show();
                }else chooseNew.run();
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest request){request.deny();}
        });
        // Origin-scoped message channel; no unrestricted JavascriptInterface.
        if(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)){
            WebViewCompat.addWebMessageListener(web,"VaultUiUpdate",Collections.singleton(origin),(view,message,sourceOrigin,isMainFrame,reply)->{
                if(view!=web||!foreground||!isMainFrame||!allowed(sourceOrigin)||!bundledHome.equals(view.getUrl()))return;
                String op=message.getData();
                if("status".equals(op)){reply.postMessage(uiUpdateMessage(shell,shell.snapshot==null?"bundled":"cached",null));return;}
                if("reset".equals(op)){reply.postMessage(uiUpdateMessage(shell,shell.updates.reset()?"reset":"busy",null));return;}
                if(!"check".equals(op)&&!"auto".equals(op))return;
                reply.postMessage(uiUpdateMessage(shell,"checking",null));
                shell.updates.check("check".equals(op),status->{
                    WebUiUpdate.Snapshot staged=shell.updates.load();
                    boolean pending=staged!=null&&(shell.snapshot==null||!staged.id.equals(shell.snapshot.id));
                    String result=pending&&("unchanged".equals(status)||"throttled".equals(status))?"ready":status;
                    String data=uiUpdateMessage(shell,result,staged);
                    runOnUiThread(()->{if(view==web&&foreground&&bundledHome.equals(view.getUrl()))reply.postMessage(data);});
                });
            });
        }
        if(Build.VERSION.SDK_INT>=29&&WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)){
            WebViewCompat.addWebMessageListener(web,"VaultGallery",Collections.singleton(origin),(view,message,sourceOrigin,isMainFrame,reply)->{
                if(view!=web||!foreground||!isMainFrame||!allowed(sourceOrigin)||!allowed(Uri.parse(view.getUrl()))){
                    reply.postMessage("{\"ok\":false,\"error\":\"แอปถูกล็อกหรือโดเมนไม่ถูกต้อง\"}");return;
                }
                final String data=message.getData();
                if(data==null||data.length()>200000||exportBusy){reply.postMessage("{\"ok\":false,\"error\":\"ข้อมูลไม่ถูกต้องหรือกำลังบันทึก\"}");return;}
                exportBusy=true;final int epoch=exportEpoch;
                exports.execute(()->{
                    String result;
                    try{if(epoch!=exportEpoch||!foreground)throw new IllegalStateException("แอปถูกล็อก");if(Build.VERSION.SDK_INT<29)throw new IllegalStateException("Android 10 required");result=galleryMessage(data,epoch);}
                    catch(Exception e){abortExport();result=errorJSON(e.getMessage());}
                    final String response=result;
                    runOnUiThread(()->{exportBusy=false;if(view==web&&epoch==exportEpoch)try{reply.postMessage(response);}catch(Exception ignored){}});
                });
            });
        }
        if(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)){
            WebViewCompat.addWebMessageListener(web,"VaultNetwork",Collections.singleton(origin),(view,message,sourceOrigin,isMainFrame,reply)->{
                if(view!=web||!foreground||!isMainFrame||!allowed(sourceOrigin)||!allowed(Uri.parse(view.getUrl()))){reply.postMessage(errorJSON("แอปถูกล็อก"));return;}
                try{
                    String raw=message.getData();if(raw==null||raw.length()>4096)throw new IllegalArgumentException("ข้อมูลไม่ถูกต้อง");
                    JSONObject request=new JSONObject(raw);
                    JSONObject rates=request.optJSONObject("rates");if(rates!=null)TransferPolicy.save(this,rates);
                    boolean wifi=TransferPolicy.wifi(this);
                    reply.postMessage(new JSONObject().put("ok",true).put("wifi",wifi).put("limiter",true).put("uploading",BackgroundUpload.running).put("uploadRate",TransferPolicy.uploadRate(this,wifi)).toString());
                }catch(Exception e){reply.postMessage(errorJSON("ตรวจสอบเครือข่ายไม่ได้"));}
            });
            WebViewCompat.addWebMessageListener(web,"VaultDownload",Collections.singleton(origin),(view,message,sourceOrigin,isMainFrame,reply)->{
                if(view!=web||!foreground||!isMainFrame||!allowed(sourceOrigin)||!allowed(Uri.parse(view.getUrl()))){reply.postMessage(errorJSON("แอปถูกล็อก"));return;}
                try{
                    String raw=message.getData();if(raw==null||raw.length()>350000)throw new IllegalArgumentException("ข้อมูลไม่ถูกต้อง");
                    JSONObject q=new JSONObject(raw);String op=q.getString("op");JSONObject result;
                    switch(op){
                        case "status":result=BackgroundDownload.status(this,origin,q.optJSONArray("jobs"));break;
                        case "start":BackgroundDownload.enqueue(this,origin,q.getJSONArray("jobs"));result=new JSONObject().put("ok",true);break;
                        case "pause":BackgroundDownload.pause(this,q.optBoolean("paused",true));result=new JSONObject().put("ok",true);break;
                        case "read":{
                            long start=q.getLong("start"),total=q.getLong("total");DownloadSpool.validate(start,total);
                            byte[] packed=DownloadSpool.read(DownloadSpool.file(this,origin,q.getString("jobId")),start,total,q.getLong("offset"));
                            result=new JSONObject().put("ok",true).put("data",Base64.encodeToString(packed,Base64.NO_WRAP));break;
                        }
                        case "delete":BackgroundDownload.delete(this,origin,q.getString("jobId"));result=new JSONObject().put("ok",true);break;
                        case "clear":BackgroundDownload.clear(this,origin);result=new JSONObject().put("ok",true);break;
                        default:throw new IllegalArgumentException("คำสั่งไม่ถูกต้อง");
                    }
                    reply.postMessage(result.toString());
                }catch(Exception e){reply.postMessage(errorJSON(e.getMessage()));}
            });
            WebViewCompat.addWebMessageListener(web,"VaultDraft",Collections.singleton(origin),(view,message,sourceOrigin,isMainFrame,reply)->{
                if(view!=web||!foreground||!isMainFrame||!allowed(sourceOrigin)||!bundledHome.equals(view.getUrl())){reply.postMessage(errorJSON("แอปถูกล็อก"));return;}
                try{
                    String raw=message.getData();if(raw==null||raw.length()>2048)throw new IllegalArgumentException("ข้อมูลไม่ถูกต้อง");
                    JSONObject msg=new JSONObject(raw);String op=msg.optString("op");
                    UploadDraft.Entry d=UploadDraft.get(this,origin);
                    if("album".equals(op)&&d!=null&&d.id.equals(activeDraftId)){
                        String album=msg.optString("album");if(album.length()>128)throw new IllegalArgumentException("อัลบั้มไม่ถูกต้อง");
                        if(!UploadDraft.setAlbum(this,origin,d.id,album))throw new IllegalStateException("บันทึกอัลบั้มไม่สำเร็จ");
                    }else if("complete".equals(op)&&d!=null&&d.id.equals(activeDraftId)){
                        if(!UploadDraft.clear(this,origin,d.id))throw new IllegalStateException("ล้างรายการไม่สำเร็จ");
                        activeDraftId=null;releaseSelection();
                    }else if("discard".equals(op)){
                        if(BackgroundUpload.running)throw new IllegalStateException("มีคิวอัปโหลดอยู่");
                        if(d!=null&&!UploadDraft.clear(this,origin,d.id))throw new IllegalStateException("ล้างรายการไม่สำเร็จ");
                        activeDraftId=null;releaseSelection();
                    }else if("detach".equals(op)){activeDraftId=null;releaseSelection();}
                    else if(!"status".equals(op)&&!"album".equals(op)&&!"complete".equals(op))throw new IllegalArgumentException("คำสั่งไม่ถูกต้อง");
                    d=UploadDraft.get(this,origin);
                    JSONObject result=new JSONObject().put("ok",true).put("count",d==null?0:d.uris.length).put("busy",BackgroundUpload.running);
                    if(d!=null)result.put("album",d.album).put("active",d.id.equals(activeDraftId));
                    reply.postMessage(result.toString());
                }catch(Exception e){reply.postMessage(errorJSON(e.getMessage()));}
            });
            WebViewCompat.addWebMessageListener(web,"VaultUpload",Collections.singleton(origin),(view,message,sourceOrigin,isMainFrame,reply)->{
                if(view!=web||!foreground||!isMainFrame||!allowed(sourceOrigin)||!allowed(Uri.parse(view.getUrl()))){reply.postMessage(errorJSON("แอปถูกล็อก"));return;}
                try{
                    String raw=message.getData();if(raw==null||raw.length()>100000)throw new IllegalArgumentException("ข้อมูลไม่ถูกต้อง");
                    JSONObject msg=new JSONObject(raw);
                    if(msg.optBoolean("cancel")){BackgroundUpload.cancelAll();reply.postMessage("{\"ok\":true}");return;}
                    if(msg.has("queueOp")){reply.postMessage(uploadQueueMessage(msg));return;}
                    if(msg.optBoolean("queue")){showUploadQueue();reply.postMessage("{\"ok\":true}");return;}
                    org.json.JSONArray tickets=msg.getJSONArray("tickets");
                    if(uploadSelection==null||tickets.length()!=uploadSelection.length||tickets.length()==0||tickets.length()>30)throw new IllegalArgumentException("กรุณาเลือกไฟล์จากเครื่องใหม่");
                    if(BackgroundUpload.running)throw new IllegalStateException("มีงานอัปโหลดอยู่แล้ว");
                    android.content.ClipData clip=android.content.ClipData.newRawUri("upload",uploadSelection[0]);
                    for(int i=1;i<uploadSelection.length;i++)clip.addItem(new android.content.ClipData.Item(uploadSelection[i]));
                    Intent task=new Intent(this,BackgroundUpload.class).putExtra("origin",origin).putExtra("tickets",tickets.toString()).putExtra("draftId",activeDraftId);
                    task.setClipData(clip);task.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startForegroundService(task);uploadSelection=null;activeDraftId=null;
                    reply.postMessage("{\"ok\":true}");
                    // Do not request permissions here: the permission activity can pause and destroy the WebView before its reply is rendered. Foreground service works without the optional notification permission.
                }catch(Exception e){reply.postMessage(errorJSON(e.getMessage()));}
            });
        }
        web.setDownloadListener((url,agent,disposition,mime,size)->{
            Uri uri=Uri.parse(url);
            if(allowed(uri)&&uri.getPath()!=null&&uri.getPath().matches("/api/projects/[0-9a-fA-F-]{36}/files/[0-9a-fA-F-]{36}")&&uri.getQuery()==null){
                if(Build.VERSION.SDK_INT<29){Toast.makeText(this,"ดาวน์โหลดไฟล์โปรเจกต์ผ่านเว็บสำหรับ Android รุ่นนี้",Toast.LENGTH_LONG).show();return;}
                try{
                    String session=CookieManager.getInstance().getCookie(url);
                    if(session==null||session.isEmpty())throw new IllegalStateException("กรุณาเข้าสู่ระบบ");
                    String filename=URLUtil.guessFileName(url,disposition,"application/octet-stream");
                    if(disposition!=null){int marker=disposition.indexOf("filename*=UTF-8''");if(marker>=0)filename=Uri.decode(disposition.substring(marker+17).split(";",2)[0].trim());}
                    filename=filename.replaceAll("[\\p{Cntrl}/\\\\:*?\"<>|]","_");
                    if(filename.isEmpty()||filename.equals(".")||filename.equals(".."))filename="project-file";
                    android.app.DownloadManager.Request request=new android.app.DownloadManager.Request(uri);
                    request.addRequestHeader("Cookie",session);request.setMimeType("application/octet-stream");
                    request.setTitle(filename);request.setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    request.setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS,filename);
                    ((android.app.DownloadManager)getSystemService(DOWNLOAD_SERVICE)).enqueue(request);
                    Toast.makeText(this,"กำลังดาวน์โหลดไฟล์ไปยัง Downloads",Toast.LENGTH_SHORT).show();
                }catch(Exception e){Toast.makeText(this,"เริ่มดาวน์โหลดไม่สำเร็จ",Toast.LENGTH_LONG).show();}
                return;
            }
            // Old web versions must not silently export into Downloads.
            Toast.makeText(this,Build.VERSION.SDK_INT<29?"บันทึกเข้าแกลเลอรีรองรับ Android 10 ขึ้นไป":"กรุณาอัปเดตหน้าเว็บ Image Vault ก่อนบันทึกเข้าแกลเลอรี",Toast.LENGTH_LONG).show();
        });
        showCover();
        loadLockedHome();
    }
    private void showFullScreenView(View view,WebChromeClient.CustomViewCallback callback){
        if(!foreground||web==null||!allowed(Uri.parse(web.getUrl()))||fullScreenView!=null){callback.onCustomViewHidden();return;}
        fullScreenView=view;fullScreenCallback=callback;web.setVisibility(View.INVISIBLE);root.setPadding(0,0,0,0);root.addView(view,new FrameLayout.LayoutParams(-1,-1));
        if(Build.VERSION.SDK_INT>=30&&getWindow().getInsetsController()!=null){
            getWindow().getInsetsController().setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            getWindow().getInsetsController().hide(WindowInsets.Type.systemBars());
        }else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN|View.SYSTEM_UI_FLAG_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY|View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN|View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }
    private void hideFullScreenView(){
        if(fullScreenView==null)return;
        View old=fullScreenView;WebChromeClient.CustomViewCallback callback=fullScreenCallback;fullScreenView=null;fullScreenCallback=null;root.removeView(old);
        if(Build.VERSION.SDK_INT>=30&&getWindow().getInsetsController()!=null)getWindow().getInsetsController().show(WindowInsets.Type.systemBars());
        else getWindow().getDecorView().setSystemUiVisibility(0);
        root.requestApplyInsets();if(web!=null)web.setVisibility(View.VISIBLE);if(callback!=null)callback.onCustomViewHidden();
    }
    private String uploadQueueMessage(JSONObject message)throws Exception{
        String op=message.getString("queueOp");
        if(!"status".equals(op)){
            if(!"pause".equals(op)&&!"resume".equals(op)&&!"remove".equals(op))throw new IllegalArgumentException("คำสั่งคิวไม่ถูกต้อง");
            String key=message.getString("key");BackgroundUpload.Job target=null;
            for(BackgroundUpload.Job job:BackgroundUpload.snapshot())if(job.queueKey.equals(key)){target=job;break;}
            if(target==null)throw new IllegalArgumentException("ไม่พบไฟล์ในคิว");
            if("remove".equals(op))BackgroundUpload.remove(target);else BackgroundUpload.pause(target,"pause".equals(op));
        }
        org.json.JSONArray jobs=new org.json.JSONArray();
        for(BackgroundUpload.Job job:BackgroundUpload.snapshot())jobs.put(new JSONObject().put("key",job.queueKey).put("name",job.name).put("status",job.status).put("percent",job.percent()).put("speed",job.speed).put("paused",job.paused).put("editable",!job.terminal()&&!job.finalizing&&!job.removed));
        boolean wifi=TransferPolicy.wifi(this);
        return new JSONObject().put("ok",true).put("wifi",wifi).put("rate",TransferPolicy.uploadRate(this,wifi)).put("jobs",jobs).toString();
    }
    private android.app.AlertDialog queueDialog;
    private final android.os.Handler queueHandler=new android.os.Handler(android.os.Looper.getMainLooper());
    private void showUploadQueue(){
        if(queueDialog!=null&&queueDialog.isShowing())return;
        LinearLayout list=new LinearLayout(this);list.setOrientation(LinearLayout.VERTICAL);list.setPadding(dp(16),dp(8),dp(16),dp(8));
        ScrollView scroll=new ScrollView(this);scroll.addView(list);
        queueDialog=new android.app.AlertDialog.Builder(this).setTitle("คิวอัปโหลด").setView(scroll).setPositiveButton("ปิด",null).create();
        Runnable refresh=new Runnable(){public void run(){
            if(queueDialog==null||!queueDialog.isShowing()||!foreground)return;
            list.removeAllViews();
            BackgroundUpload.Job[] jobs=BackgroundUpload.snapshot();
            boolean wifi=TransferPolicy.wifi(MainActivity.this);int cap=TransferPolicy.uploadRate(MainActivity.this,wifi);
            list.addView(text((wifi?"Wi-Fi":"เน็ตมือถือ / ไม่ทราบเครือข่าย")+" · "+(cap==0?"ไม่จำกัดความเร็ว":"สูงสุด "+cap+" KB/s"),14));
            if(jobs.length==0)list.addView(text("ไม่มีงานอัปโหลด",15));
            for(BackgroundUpload.Job job:jobs){
                LinearLayout row=new LinearLayout(MainActivity.this);row.setOrientation(LinearLayout.VERTICAL);row.setPadding(0,dp(8),0,dp(8));
                row.addView(text(job.name,15));row.addView(text(job.status+" · "+job.percent()+"%"+(job.speed>0?" · "+job.speed+" KB/s":""),13));
                ProgressBar progress=new ProgressBar(MainActivity.this,null,android.R.attr.progressBarStyleHorizontal);progress.setMax(100);progress.setProgress(job.percent());row.addView(progress);
                if(!job.terminal()&&!job.finalizing&&!job.removed){
                    LinearLayout actions=new LinearLayout(MainActivity.this);Button pause=new Button(MainActivity.this);pause.setText(job.paused?"ทำต่อ":"พัก");pause.setOnClickListener(v->BackgroundUpload.pause(job,!job.paused));actions.addView(pause);
                    Button remove=new Button(MainActivity.this);remove.setText("ลบจากคิว");remove.setOnClickListener(v->new android.app.AlertDialog.Builder(MainActivity.this).setMessage("ยกเลิกไฟล์นี้เท่านั้น?").setNegativeButton("ไม่",null).setPositiveButton("ยกเลิกไฟล์",(d,w)->BackgroundUpload.remove(job)).show());actions.addView(remove);row.addView(actions);
                }
                list.addView(row);
            }
            queueHandler.postDelayed(this,1500);
        }};
        queueDialog.setOnDismissListener(d->{queueHandler.removeCallbacks(refresh);queueDialog=null;});
        queueDialog.show();refresh.run();
    }
    private static String errorJSON(String msg){
        try{return new JSONObject().put("ok",false).put("error",msg==null?"บันทึกไม่สำเร็จ":msg).toString();}
        catch(Exception ignored){return "{\"ok\":false}";}
    }
    @androidx.annotation.RequiresApi(29)
    private String galleryMessage(String data,int epoch)throws Exception{
        JSONObject m=new JSONObject(data);String type=m.getString("type"),id=m.getString("id");
        if(!id.matches("[a-zA-Z0-9-]{1,64}"))throw new IllegalArgumentException("รหัสการบันทึกไม่ถูกต้อง");
        if("start".equals(type)){
            if(activeExport!=null)throw new IllegalStateException("กำลังบันทึกไฟล์อื่น");
            activeExport=new GalleryExport(getContentResolver(),m.optString("name"),m.getString("mime"),m.getLong("size"));activeExportId=id;
        }else{
            if(activeExport==null||!id.equals(activeExportId))throw new IllegalStateException("ไม่พบรายการบันทึก");
            if("chunk".equals(type))activeExport.append(Base64.decode(m.getString("data"),Base64.NO_WRAP));
            else if("finish".equals(type)){
                if(epoch!=exportEpoch||!foreground)throw new IllegalStateException("แอปถูกล็อก");
                activeExport.finish();abortExport();
            }else if("cancel".equals(type))abortExport();
            else throw new IllegalArgumentException("คำสั่งไม่ถูกต้อง");
        }
        return "{\"ok\":true}";
    }
    private void abortExport(){if(Build.VERSION.SDK_INT>=29&&activeExport!=null){activeExport.close();activeExport=null;activeExportId=null;}}
    private void invalidateExport(){exportEpoch++;exports.execute(this::abortExport);}
    private String uiUpdateMessage(BundledWebShell shell,String status,WebUiUpdate.Snapshot staged){
        try{
            JSONObject data=new JSONObject().put("status",status).put("apkVersion",BuildConfig.VERSION_NAME).put("source",shell.snapshot==null?"bundled":"cached");
            if(staged!=null){
                boolean pending=shell.snapshot==null||!staged.id.equals(shell.snapshot.id);
                data.put("pending",pending);
                if(pending)data.put("pendingVersion",staged.uiVersion).put("pendingRevision",staged.uiRevision);
            }else if("reset".equals(status)||"unchanged".equals(status)||"throttled".equals(status))data.put("pending",false);
            return data.toString();
        }catch(Exception e){return "{\"status\":\"unavailable\"}";}
    }
    private void loadLockedHome(){
        final WebView target=web;final int g=++generation;mainError=false;
        CookieManager.getInstance().setCookie(origin,"image_vault_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",ok->{
            if(target!=web||g!=generation||reopen||isFinishing())return;
            if(!Boolean.TRUE.equals(ok)){showError("ล้างเซสชันเดิมไม่สำเร็จ กรุณาลองอีกครั้ง");return;}
            CookieManager.getInstance().flush();target.loadUrl(bundledHome);
        });
    }
    private void releaseSelection(){VideoImport.deletePrepared(this,uploadSelection);uploadSelection=null;}
    private void cancelVideoPreparation(){
        if(videoPreparation!=null){videoPreparation.cancel(true);videoPreparation=null;}
        if(picker!=null){picker.onReceiveValue(null);picker=null;}
    }
    private void disposeWeb(){hideFullScreenView();generation++;if(draftDialog!=null){draftDialog.dismiss();draftDialog=null;}activeDraftId=null;cancelVideoPreparation();if(web!=null){WebView old=web;web=null;old.stopLoading();old.onPause();root.removeView(old);old.destroy();}releaseSelection();}

    private void hideCover(){if(cover!=null){root.removeView(cover);cover=null;}}
    private void showCover(){hideCover();TextView t=text("Image Vault",22);t.setGravity(Gravity.CENTER);t.setBackgroundColor(BG);cover=t;root.addView(t,new FrameLayout.LayoutParams(-1,-1));}
    private void showError(String message){
        hideCover();LinearLayout box=new LinearLayout(this);box.setOrientation(LinearLayout.VERTICAL);box.setGravity(Gravity.CENTER);box.setPadding(dp(24),dp(24),dp(24),dp(24));box.setBackgroundColor(BG);
        box.addView(text(message,16));Button retry=new Button(this);retry.setText("ลองอีกครั้ง");box.addView(retry);
        retry.setOnClickListener(v->{showCover();loadLockedHome();});
        cover=box;root.addView(box,new FrameLayout.LayoutParams(-1,-1));
    }
    @Override protected void onPause(){hideFullScreenView();if(queueDialog!=null)queueDialog.dismiss();foreground=false;invalidateExport();super.onPause();if(web!=null){showCover();if(!picking){reopen=true;web.evaluateJavascript("window.dispatchEvent(new Event('vault-native-lock'))",null);disposeWeb();}else web.onPause();}}
    @Override protected void onResume(){super.onResume();foreground=true;if(reopen&&!picking){reopen=false;openVault();}else if(web!=null)web.onResume();}
    private void launchPicker(Intent intent,int request){
        picking=true;pickerStarted=SystemClock.elapsedRealtime();
        try{startActivityForResult(intent,request);}catch(ActivityNotFoundException ex){picking=false;finishPicker(null);}
    }
    private void finishPicker(Uri[] result){
        if(picker!=null){ValueCallback<Uri[]> cb=picker;picker=null;cb.onReceiveValue(result);}
    }
    @Override protected void onSaveInstanceState(Bundle out){
        out.putBoolean("vaultPicking",picking);out.putLong("vaultPickerStarted",pickerStarted);super.onSaveInstanceState(out);
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);if(request!=PICK&&request!=PICK_MEDIA)return;
        boolean expired=pickerStarted<=0||SystemClock.elapsedRealtime()-pickerStarted>PICKER_GRACE_MS;picking=false;
        Uri[] uris=null;
        if(result==RESULT_OK&&data!=null){
            if(data.getClipData()!=null){uris=new Uri[data.getClipData().getItemCount()];for(int i=0;i<uris.length;i++)uris[i]=data.getClipData().getItemAt(i).getUri();}
            else if(data.getData()!=null)uris=new Uri[]{data.getData()};
        }
        if(uris!=null)for(Uri u:uris)if(u==null||!"content".equals(u.getScheme())){uris=null;break;}
        if(request==PICK_MEDIA&&uris!=null){
            if(uris.length>30){finishPicker(null);hideCover();Toast.makeText(this,"เลือกได้สูงสุด 30 ไฟล์ต่อชุด",Toast.LENGTH_LONG).show();return;}
            // Commit grants and original URI references BEFORE calling the renderer or preparing a video.
            UploadDraft.Entry d=UploadDraft.save(this,origin,prefs.getString("picker-album",pickerAlbum),uris);
            activeDraftId=d==null?null:d.id;
            if(d==null)Toast.makeText(this,"ผู้ให้บริการไฟล์นี้ไม่อนุญาตให้กู้คืนหลังแอปปิด · กรุณาเก็บต้นฉบับ",Toast.LENGTH_LONG).show();
        }
        if(expired&&picker!=null){finishPicker(null);reopen=true;disposeWeb();return;}
        if(web==null||picker==null){if(reopen&&foreground){reopen=false;openVault();}return;}
        hideCover();
        if(uris==null){finishPicker(null);return;}
        if(request==PICK){releaseSelection();activeDraftId=null;finishPicker(uris);return;}
        prepareSelection(uris);
    }
    private void prepareSelection(Uri[] uris){
        if(picker==null||web==null)return;
        final Uri[] selected=uris;final int g=generation;final ValueCallback<Uri[]> callback=picker;
        LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setGravity(Gravity.CENTER);panel.setPadding(dp(24),dp(24),dp(24),dp(24));panel.setBackgroundColor(BG);
        ProgressBar progress=new ProgressBar(this);panel.addView(progress);TextView status=text("กำลังตรวจรูปแบบวิดีโอ…",16);status.setGravity(Gravity.CENTER);panel.addView(status);
        Button cancel=new Button(this);cancel.setText("ยกเลิก");panel.addView(cancel);cover=panel;root.addView(panel,new FrameLayout.LayoutParams(-1,-1));
        cancel.setOnClickListener(v->{cancelVideoPreparation();hideCover();});
        videoPreparation=videoImports.submit(()->{
            Uri[] prepared=null;String error=null;
            try{prepared=VideoImport.prepare(getApplicationContext(),selected,info->runOnUiThread(()->{if(g==generation&&picker==callback)status.setText(info);}));}
            catch(Exception ex){error=ex.getMessage()==null?"เตรียมวิดีโอไม่สำเร็จ":ex.getMessage();}
            final Uri[] ready=prepared;final String failure=error;
            runOnUiThread(()->{
                if(g!=generation||picker!=callback||isFinishing()||isDestroyed()){VideoImport.deletePrepared(this,ready);return;}
                videoPreparation=null;picker=null;hideCover();
                if(failure!=null){callback.onReceiveValue(null);Toast.makeText(this,failure,Toast.LENGTH_LONG).show();if(web!=null&&foreground)web.evaluateJavascript("window.vaultVideoImportError?.("+JSONObject.quote(failure)+")",null);return;}
                releaseSelection();uploadSelection=ready.clone();callback.onReceiveValue(ready);
            });
        });
    }
    @Override public void onBackPressed(){if(videoPreparation!=null){cancelVideoPreparation();hideCover();return;}if(fullScreenView!=null){hideFullScreenView();return;}if(web!=null){web.evaluateJavascript("if(window.vaultHandleBack){if(!window.vaultHandleBack())window.dispatchEvent(new Event('vault-native-lock'))}else{const d=document.querySelector('dialog[open]');if(d){if(d.dataset.busy!=='1')d.close()}else window.dispatchEvent(new Event('vault-native-lock'))}",null);}else super.onBackPressed();}
    @Override protected void onDestroy(){if(picker!=null){picker.onReceiveValue(null);picker=null;}disposeWeb();foreground=false;invalidateExport();exports.shutdown();videoImports.shutdownNow();super.onDestroy();}
}
