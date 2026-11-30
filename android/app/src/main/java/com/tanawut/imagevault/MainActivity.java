package com.tanawut.imagevault;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;
import android.os.SystemClock;

public final class MainActivity extends Activity {
    private static final int PICK=701;
    private static final int BG=Color.rgb(17,19,23);
    private WebView web;
    private FrameLayout root;
    private View cover;
    private String origin;
    private boolean picking=false, reopen=false, mainError=false;
    private long pickerStarted;
    private int generation;
    private ValueCallback<Uri[]> picker;
    private SharedPreferences prefs;

    private boolean allowed(Uri u){return u!=null&&OriginPolicy.allows(origin,u.toString());}
    private int dp(int value){return Math.round(value*getResources().getDisplayMetrics().density);}
    private TextView text(String value,int size){TextView t=new TextView(this);t.setText(value);t.setTextColor(Color.WHITE);t.setTextSize(size);return t;}
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        prefs=getSharedPreferences("vault-config",MODE_PRIVATE);
        root=new FrameLayout(this);root.setBackgroundColor(BG);setContentView(root);
        if(Build.VERSION.SDK_INT>=30)root.setOnApplyWindowInsetsListener((v,insets)->{
            android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
            android.graphics.Insets ime=insets.getInsets(WindowInsets.Type.ime());
            v.setPadding(bars.left,bars.top,bars.right,Math.max(bars.bottom,ime.bottom));return insets;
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
        s.setAllowFileAccess(false);s.setAllowContentAccess(false);s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);s.setSupportMultipleWindows(false);s.setMediaPlaybackRequiresUserGesture(true);
        s.setUserAgentString(s.getUserAgentString()+" ImageVaultAndroid/1");s.setSafeBrowsingEnabled(true);
        CookieManager cookies=CookieManager.getInstance();cookies.setAcceptCookie(true);cookies.setAcceptThirdPartyCookies(web,false);
        web.setWebViewClient(new WebViewClient(){
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest req){if(!allowed(req.getUrl()))return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",java.util.Collections.emptyMap(),new java.io.ByteArrayInputStream(new byte[0]));return null;}
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return !allowed(request.getUrl());}
            @Override public void onReceivedSslError(WebView v,SslErrorHandler h,SslError e){h.cancel();mainError=true;showError("การเชื่อมต่อไม่ปลอดภัย");}
            @Override public void onReceivedError(WebView v,WebResourceRequest req,WebResourceError err){if(req.isForMainFrame()){mainError=true;showError("เปิดคลังไม่ได้ · ตรวจสอบอินเทอร์เน็ต หรือเข้าออนไลน์ครั้งแรกก่อน");}}
            @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){if(!allowed(Uri.parse(url))){mainError=true;v.stopLoading();showError("ไม่อนุญาตให้ออกจากโดเมนคลัง");}}
            @Override public void onPageFinished(WebView v,String url){if(v==web&&!mainError&&!reopen&&allowed(Uri.parse(url)))hideCover();}
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
                if(!allowed(Uri.parse(view.getUrl())))return false;
                if(picker!=null)picker.onReceiveValue(null);
                picker=callback;Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/png","image/jpeg","image/webp","video/mp4","video/webm","video/quicktime"});
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,true);picking=true;pickerStarted=SystemClock.elapsedRealtime();
                try{startActivityForResult(intent,PICK);}catch(ActivityNotFoundException ex){picking=false;picker.onReceiveValue(null);picker=null;}
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest request){request.deny();}
        });
        web.setDownloadListener((url,agent,disposition,mime,size)->{
            if(!allowed(Uri.parse(url))){Toast.makeText(this,"ดาวน์โหลดไฟล์ออฟไลน์ออกนอกแอปยังไม่รองรับ",Toast.LENGTH_LONG).show();return;}
            Uri uri=Uri.parse(url);String path=uri.getPath();
            if(path==null||!path.startsWith("/api/images/")||!"1".equals(uri.getQueryParameter("download")))return;
            if(Build.VERSION.SDK_INT<29){Toast.makeText(this,"ส่งออกไฟล์รองรับ Android 10 ขึ้นไปในรุ่นทดสอบ",Toast.LENGTH_LONG).show();return;}
            try{
                DownloadManager.Request req=new DownloadManager.Request(uri);
                String cookie=CookieManager.getInstance().getCookie(url);if(cookie!=null)req.addRequestHeader("Cookie",cookie);
                req.addRequestHeader("User-Agent",agent);req.setMimeType(mime);req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                String name=URLUtil.guessFileName(url,disposition,mime).replaceAll("[^a-zA-Z0-9._-]","_");
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,name);
                ((DownloadManager)getSystemService(DOWNLOAD_SERVICE)).enqueue(req);
                Toast.makeText(this,"ไฟล์ Downloads ไม่ได้เข้ารหัสโดย Image Vault",Toast.LENGTH_LONG).show();
            }catch(Exception e){Toast.makeText(this,"ดาวน์โหลดไม่ได้บนอุปกรณ์นี้",Toast.LENGTH_SHORT).show();}
        });
        showCover();
        loadLockedHome();
    }
    private void loadLockedHome(){
        final WebView target=web;final int g=++generation;mainError=false;
        CookieManager.getInstance().setCookie(origin,"image_vault_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",ok->{
            if(target!=web||g!=generation||reopen||isFinishing())return;
            if(!Boolean.TRUE.equals(ok)){showError("ล้างเซสชันเดิมไม่สำเร็จ กรุณาลองอีกครั้ง");return;}
            CookieManager.getInstance().flush();target.loadUrl(origin+"/");
        });
    }
    private void disposeWeb(){generation++;if(web!=null){WebView old=web;web=null;old.stopLoading();old.onPause();root.removeView(old);old.destroy();}}

    private void hideCover(){if(cover!=null){root.removeView(cover);cover=null;}}
    private void showCover(){hideCover();TextView t=text("Image Vault",22);t.setGravity(Gravity.CENTER);t.setBackgroundColor(BG);cover=t;root.addView(t,new FrameLayout.LayoutParams(-1,-1));}
    private void showError(String message){
        hideCover();LinearLayout box=new LinearLayout(this);box.setOrientation(LinearLayout.VERTICAL);box.setGravity(Gravity.CENTER);box.setPadding(dp(24),dp(24),dp(24),dp(24));box.setBackgroundColor(BG);
        box.addView(text(message,16));Button retry=new Button(this);retry.setText("ลองอีกครั้ง");box.addView(retry);
        retry.setOnClickListener(v->{showCover();loadLockedHome();});
        cover=box;root.addView(box,new FrameLayout.LayoutParams(-1,-1));
    }
    @Override protected void onPause(){super.onPause();if(web!=null){showCover();if(!picking){reopen=true;disposeWeb();}else web.onPause();}}
    @Override protected void onResume(){super.onResume();if(reopen){reopen=false;openVault();}else if(web!=null)web.onResume();}
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);if(request!=PICK)return;boolean expired=SystemClock.elapsedRealtime()-pickerStarted>120000;picking=false;
        if(expired){if(picker!=null){picker.onReceiveValue(null);picker=null;}reopen=true;disposeWeb();return;}
        hideCover();
        if(picker!=null){Uri[] uris=null;if(result==RESULT_OK&&data!=null){if(data.getClipData()!=null){uris=new Uri[data.getClipData().getItemCount()];for(int i=0;i<uris.length;i++)uris[i]=data.getClipData().getItemAt(i).getUri();}else if(data.getData()!=null)uris=new Uri[]{data.getData()};}
            if(uris!=null)for(Uri u:uris)if(u==null||!"content".equals(u.getScheme())){uris=null;break;}picker.onReceiveValue(uris);picker=null;}
    }
    @Override public void onBackPressed(){if(web!=null){web.evaluateJavascript("if(document.querySelector('dialog[open]')){document.querySelector('dialog[open]').close()}else{window.dispatchEvent(new Event('vault-native-lock'))}",null);}else super.onBackPressed();}
    @Override protected void onDestroy(){if(picker!=null){picker.onReceiveValue(null);picker=null;}disposeWeb();super.onDestroy();}
}