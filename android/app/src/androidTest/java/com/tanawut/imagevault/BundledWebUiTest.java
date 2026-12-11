package com.tanawut.imagevault;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.json.JSONTokener;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

/** Runs the installed APK's actual WebView, packaged resources, CSS, encryption and IndexedDB. */
@RunWith(AndroidJUnit4.class)
public final class BundledWebUiTest {
    private static final String ORIGIN="https://vault-bundle.test";
    private ActivityScenario<MainActivity> scenario;

    @Test public void savedDraftIsOriginScopedAndRejectsStaleBatchOrMissingGrant() throws Exception {
        Context c=InstrumentationRegistry.getInstrumentation().getTargetContext();
        SharedPreferences drafts=c.getSharedPreferences("vault-upload-draft",Context.MODE_PRIVATE);
        String previous=drafts.getString("draft",null);
        android.net.Uri source=android.net.Uri.parse("content://unavailable.example/document/fixture");
        try{
            JSONObject seed=new JSONObject().put("id","fixture-draft").put("origin","https://vault.test").put("album","album-a")
                .put("uris",new org.json.JSONArray().put(source.toString())).put("owned",new org.json.JSONArray());
            assertTrue(drafts.edit().putString("draft",seed.toString()).commit());
            UploadDraft.Entry a=UploadDraft.get(c,"https://vault.test");
            assertNotNull(a);assertEquals("album-a",a.album);assertArrayEquals(new android.net.Uri[]{source},a.uris);
            assertNull(UploadDraft.get(c,"https://other.test"));
            assertFalse(UploadDraft.readable(c,a));
            assertFalse(UploadDraft.clear(c,"https://vault.test","wrong-batch"));
            assertFalse(UploadDraft.setAlbum(c,"https://other.test","fixture-draft","wrong"));
            assertTrue(UploadDraft.setAlbum(c,"https://vault.test","fixture-draft","album-b"));
            assertEquals("album-b",UploadDraft.get(c,"https://vault.test").album);
            assertNull(UploadDraft.save(c,"https://vault.test","",new android.net.Uri[]{android.net.Uri.parse("file:///not-allowed")}));
            assertEquals("fixture-draft",UploadDraft.get(c,"https://vault.test").id);
            assertTrue(UploadDraft.clear(c,"https://vault.test","fixture-draft"));
            assertNull(UploadDraft.get(c,"https://vault.test"));
        }finally{SharedPreferences.Editor edit=drafts.edit();if(previous==null)edit.remove("draft");else edit.putString("draft",previous);edit.commit();}
    }

    @Test public void transportStreamRemuxPreservesAudioVideoAndOriginal() throws Exception {
        Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        java.io.File dir=new java.io.File(context.getCacheDir(),"vault-video-imports");assertTrue(dir.isDirectory()||dir.mkdirs());
        java.io.File source=new java.io.File(dir,"fixture-source.ts");
        try(java.io.InputStream in=InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("video-import.ts");java.io.OutputStream out=new java.io.FileOutputStream(source)){
            byte[] buffer=new byte[4096];int n;while((n=in.read(buffer))!=-1)out.write(buffer,0,n);
        }
        long size=source.length();
        android.net.Uri input=androidx.core.content.FileProvider.getUriForFile(context,context.getPackageName()+".video-import",source,"recording.mp4");
        android.net.Uri[] output=null;
        try{
            output=VideoImport.prepare(context,new android.net.Uri[]{input},message->{});
            assertNotEquals(input,output[0]);assertEquals("video/mp4",context.getContentResolver().getType(output[0]));
            try(android.database.Cursor c=context.getContentResolver().query(output[0],new String[]{android.provider.OpenableColumns.DISPLAY_NAME,android.provider.OpenableColumns.SIZE},null,null,null)){assertNotNull(c);assertTrue(c.moveToFirst());assertEquals("recording.mp4",c.getString(0));assertTrue(c.getLong(1)>0);}
            android.media.MediaExtractor extractor=new android.media.MediaExtractor();
            try{extractor.setDataSource(context,output[0],null);boolean audio=false,video=false;
                for(int i=0;i<extractor.getTrackCount();i++){String mime=extractor.getTrackFormat(i).getString(android.media.MediaFormat.KEY_MIME);audio|="audio/mp4a-latm".equals(mime);video|="video/avc".equals(mime);extractor.selectTrack(i);}
                assertTrue(audio);assertTrue(video);int samples=0;while(extractor.getSampleTrackIndex()>=0){samples++;extractor.advance();}assertTrue(samples>10);
            }finally{extractor.release();}
            assertEquals(size,source.length());assertArrayEquals(new android.net.Uri[]{output[0]},VideoImport.prepare(context,output,message->{}));
        }finally{VideoImport.deletePrepared(context,output);assertTrue(source.exists());assertTrue(source.delete());}
    }

    @Test public void bundledScreenAndSettingsWorkWithoutAWebServer() throws Exception {
        Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        SharedPreferences prefs=context.getSharedPreferences("vault-config",Context.MODE_PRIVATE);
        String previous=prefs.getString("origin",null);
        assertTrue(prefs.edit().putString("origin",ORIGIN).commit());
        try(ActivityScenario<MainActivity> opened=ActivityScenario.launch(MainActivity.class)){
            scenario=opened;
            // .test has no deployed vault. The real WebView must get HTML, JS and CSS from APK assets.
            awaitTrue("location.origin==='"+ORIGIN+"' && document.readyState==='complete'"
                +" && !!window.VaultOffline && !!window.VaultGalleryCache && !!window.VaultTransfer"
                +" && typeof document.getElementById('offlineSettings')?.onclick==='function'",
                "Bundled UI did not load from the APK",30000);
            assertEquals("true",evaluate("location.pathname==='/__vault_app__/"+BuildConfig.VERSION_CODE+"/index.html'"));
            assertEquals("true",evaluate("getComputedStyle(document.querySelector('.top')).position==='sticky'"));
            assertEquals("true",evaluate("innerWidth>=280 && innerWidth<=650"));

            // Only API responses are fixtures. The production UI and local crypto remain unmodified.
            evaluate(API_FIXTURE);
            awaitTrue("window.__fixtureLogin==='submitted' && !document.getElementById('appView').classList.contains('hidden')"
                +" && !document.getElementById('loginButton').disabled && window.VaultOffline.ready()",
                "Fixture login did not open the real app UI",30000);
            assertEquals("true",evaluate("document.getElementById('offlineSettings').textContent.trim()==='ตั้งค่า'"
                +" && !!document.getElementById('offlineSettings').closest('.top')"
                +" && !document.getElementById('offlineSettings').closest('details')"));

            tap("#offlineSettings");
            awaitSettingsReady();
            geometry("#saveOfflineSettings");
            geometry(".settings-header [data-close=offlineSettingsDialog]");
            assertEquals("true",evaluate("document.getElementById('uiUpdateStatus').textContent.includes('ติดมากับ APK') || document.getElementById('uiUpdateStatus').textContent.includes('ไม่มีอินเทอร์เน็ต') || document.getElementById('uiUpdateStatus').textContent.includes('ยังรับ UI ใหม่ไม่ได้') || document.getElementById('uiUpdateStatus').textContent.includes('กำลังตรวจสอบ')"));
            assertEquals("true",evaluate("document.getElementById('appVersionStatus').textContent==='เวอร์ชัน "+BuildConfig.VERSION_NAME+" · ImageVaultUI '+document.querySelector('meta[name=vault-ui-version]').content"));
            assertEquals("true",evaluate("/^[a-f0-9]{12}$/.test(document.querySelector('meta[name=\"vault-ui-revision\"]').content)"));

            evaluate("document.getElementById('mobileDown').value='45';document.getElementById('mobileUp').value='22';"
                +"document.querySelector('#offlineSettingsDialog .settings-body').scrollTop=100000;true");
            awaitTrue("document.querySelector('#offlineSettingsDialog .settings-body').scrollTop>0","Settings body did not scroll",5000);
            // The long settings body must not push Save or Close outside the mobile viewport.
            geometry(".settings-header [data-close=offlineSettingsDialog]");
            // Wait for the programmatic scroll to settle before sending a real tap.
            SystemClock.sleep(250);
            tap("#saveOfflineSettings");
            awaitTrue("!document.getElementById('offlineSettingsDialog').open","Save did not close settings",10000);

            tap("#offlineSettings");
            awaitSettingsReady();
            assertEquals("true",evaluate("document.getElementById('mobileDown').value==='45' && document.getElementById('mobileUp').value==='22'"));
            tap(".settings-header [data-close=offlineSettingsDialog]");
            awaitTrue("!document.getElementById('offlineSettingsDialog').open","Close button did not close settings",5000);
            assertEquals("[]",decodeString(evaluate("JSON.stringify(window.__fixtureErrors)")));
            awaitTrue("document.getElementById('syncLocalLabel').textContent==='ครบแล้ว' && document.getElementById('syncLocal').disabled",
                "Empty catalog must not offer a download or create a phantom queue",10000);
            assertEquals("false",evaluate("window.__fixtureRequests.includes('/api/download-tickets')"));
        }finally{
            scenario=null;
            SharedPreferences.Editor restore=prefs.edit();
            if(previous==null)restore.remove("origin");else restore.putString("origin",previous);
            restore.commit();
        }
    }

    @Test public void verifiedUiSnapshotReusesUnchangedAssetsAndRejectsCorruption() throws Exception {
        Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        WebUiUpdate updates=new WebUiUpdate(context,"https://ui-"+java.util.UUID.randomUUID()+".test",BuildConfig.VERSION_CODE);
        java.util.Map<String,byte[]> assets=new java.util.HashMap<>();
        JSONObject entries=new JSONObject();
        for(String name:WebUiUpdate.ASSETS){
            try(java.io.InputStream in=context.getAssets().open("vault-shell/"+name);java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream()){
                byte[] buffer=new byte[8192];int n;while((n=in.read(buffer))!=-1)out.write(buffer,0,n);
                assets.put(name,out.toByteArray());
            }
        }
        JSONObject originalEntries=new JSONObject();for(String name:WebUiUpdate.ASSETS){byte[] data=assets.get(name);originalEntries.put(name,new JSONObject().put("bytes",data.length).put("sha256",WebUiUpdate.hash(data)));}
        JSONObject originalManifest=new JSONObject().put("format",1).put("versionCode",BuildConfig.VERSION_CODE).put("prefix",WebShellPolicy.prefix(BuildConfig.VERSION_CODE)).put("assets",originalEntries);
        assertEquals("unchanged",updates.stage(originalManifest.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8),(name,digest,size)->{throw new AssertionError("Packaged bytes downloaded again");}));assertNull(updates.load());
        byte[] css=(new String(assets.get("style.css"),java.nio.charset.StandardCharsets.UTF_8)+"\n/* update test */").getBytes(java.nio.charset.StandardCharsets.UTF_8);
        assets.put("style.css",css);
        for(String name:WebUiUpdate.ASSETS){byte[] data=assets.get(name);entries.put(name,new JSONObject().put("bytes",data.length).put("sha256",WebUiUpdate.hash(data)));}
        JSONObject manifest=new JSONObject().put("format",1).put("versionCode",BuildConfig.VERSION_CODE).put("prefix",WebShellPolicy.prefix(BuildConfig.VERSION_CODE)).put("assets",entries);
        byte[] metadata=manifest.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
        java.util.List<String> downloaded=new java.util.ArrayList<>();
        try{
            assertNull(updates.load());
            assertEquals("ready",updates.stage(metadata,(name,digest,size)->{downloaded.add(name);return assets.get(name);}));
            assertEquals(java.util.Collections.singletonList("style.css"),downloaded);
            WebUiUpdate.Snapshot valid=updates.load();assertNotNull(valid);assertArrayEquals(css,valid.assets.get("style.css"));
            assertEquals("unchanged",updates.stage(metadata,(name,digest,size)->{throw new AssertionError("Redundant download");}));
            entries.put("style.css",new JSONObject().put("bytes",css.length).put("sha256",WebUiUpdate.hash(new byte[]{1})));
            byte[] corrupt=manifest.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
            try{updates.stage(corrupt,(name,digest,size)->css);fail("Corrupt update was accepted");}catch(java.io.IOException expected){}
            assertEquals(valid.id,updates.load().id);
            manifest.put("versionCode",BuildConfig.VERSION_CODE+1);
            try{updates.stage(manifest.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8),(name,digest,size)->css);fail("Incompatible update was accepted");}catch(java.io.IOException expected){}
            assertEquals(valid.id,updates.load().id);
        }finally{updates.reset();}
    }

    private void awaitSettingsReady() throws Exception {
        awaitTrue("document.getElementById('offlineSettingsDialog').open"
            +" && !document.getElementById('offlineSettingsDialog').hasAttribute('aria-busy')"
            +" && !document.getElementById('saveOfflineSettings').disabled",
            "Settings did not become usable",15000);
    }

    private String evaluate(String javascript) throws Exception {
        CountDownLatch done=new CountDownLatch(1);
        AtomicReference<String> result=new AtomicReference<>();
        AtomicReference<Throwable> failure=new AtomicReference<>();
        scenario.onActivity(activity->{
            try{
                WebView view=findWebView(activity.findViewById(android.R.id.content));
                if(view==null)throw new AssertionError("MainActivity has no WebView");
                view.evaluateJavascript(javascript,value->{result.set(value);done.countDown();});
            }catch(Throwable error){failure.set(error);done.countDown();}
        });
        assertTrue("WebView JavaScript callback timed out",done.await(8,TimeUnit.SECONDS));
        if(failure.get()!=null)throw new AssertionError("WebView evaluation failed",failure.get());
        return result.get();
    }

    private void awaitTrue(String expression,String message,long timeout) throws Exception {
        long end=SystemClock.uptimeMillis()+timeout;
        String last="";
        do{
            last=evaluate("Boolean("+expression+")");
            if("true".equals(last))return;
            SystemClock.sleep(100);
        }while(SystemClock.uptimeMillis()<end);
        String state=evaluate("JSON.stringify({url:location.href,ready:document.readyState,fixture:window.__fixtureLogin,"
            +"loginError:document.getElementById('loginError')?.textContent,settingsError:document.getElementById('offlineSettingsStatus')?.textContent,saveDisabled:document.getElementById('saveOfflineSettings')?.disabled,settingsBusy:document.getElementById('offlineSettingsDialog')?.dataset.busy,mobileDown:document.getElementById('mobileDown')?.value,toast:document.getElementById('toastText')?.textContent})");
        fail(message+"; last="+last+"; page="+state);
    }

    private JSONObject geometry(String selector) throws Exception {
        String code="(()=>{const e=document.querySelector("+JSONObject.quote(selector)+"),r=e.getBoundingClientRect(),"
            +"x=r.left+r.width/2,y=r.top+r.height/2;return JSON.stringify({x,y,left:r.left,top:r.top,right:r.right,bottom:r.bottom,"
            +"width:r.width,height:r.height,viewportWidth:innerWidth,viewportHeight:innerHeight,hit:e.contains(document.elementFromPoint(x,y)),disabled:!!e.disabled});})()";
        JSONObject box=new JSONObject(decodeString(evaluate(code)));
        assertTrue(selector+" must be a visible 44px tap target: "+box,
            box.getDouble("width")>=44 && box.getDouble("height")>=44
            && box.getDouble("left")>=-1 && box.getDouble("top")>=-1
            && box.getDouble("right")<=box.getDouble("viewportWidth")+1
            && box.getDouble("bottom")<=box.getDouble("viewportHeight")+1
            && box.getBoolean("hit") && !box.getBoolean("disabled"));
        return box;
    }

    private void tap(String selector) throws Exception {
        JSONObject box=geometry(selector);
        double cssX=box.getDouble("x"),cssY=box.getDouble("y"),cssWidth=box.getDouble("viewportWidth");
        float[] point=new float[2];
        scenario.onActivity(activity->{
            WebView view=findWebView(activity.findViewById(android.R.id.content));
            assertNotNull(view);int[] position=new int[2];view.getLocationOnScreen(position);
            float scale=(float)(view.getWidth()/cssWidth);
            point[0]=position[0]+(float)cssX*scale;point[1]=position[1]+(float)cssY*scale;
        });
        long now=SystemClock.uptimeMillis();
        MotionEvent down=MotionEvent.obtain(now,now,MotionEvent.ACTION_DOWN,point[0],point[1],0);
        MotionEvent up=MotionEvent.obtain(now,now+80,MotionEvent.ACTION_UP,point[0],point[1],0);
        down.setSource(InputDevice.SOURCE_TOUCHSCREEN);up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        try{
            InstrumentationRegistry.getInstrumentation().sendPointerSync(down);
            SystemClock.sleep(80);
            InstrumentationRegistry.getInstrumentation().sendPointerSync(up);
        }finally{down.recycle();up.recycle();}
    }

    private static String decodeString(String encoded) throws Exception {
        Object value=new JSONTokener(encoded).nextValue();
        assertTrue("Expected a JavaScript string, got "+encoded,value instanceof String);
        return (String)value;
    }

    private static WebView findWebView(View view){
        if(view instanceof WebView)return (WebView)view;
        if(view instanceof ViewGroup){ViewGroup group=(ViewGroup)view;for(int i=0;i<group.getChildCount();i++){WebView found=findWebView(group.getChildAt(i));if(found!=null)return found;}}
        return null;
    }

    private static final String API_FIXTURE="""
        (()=>{
          window.__fixtureErrors=[];window.__fixtureRequests=[];window.__fixtureLogin='pending';
          addEventListener('error',event=>window.__fixtureErrors.push(String(event.message)));
          addEventListener('unhandledrejection',event=>window.__fixtureErrors.push(String(event.reason)));
          window.fetch=async(input,options={})=>{
            const path=new URL(typeof input==='string'?input:input.url,location.href).pathname;
            window.__fixtureRequests.push(path);
            let data,status=200;
            if(path==='/api/login'||path==='/api/logout')data={ok:true};
            else if(path==='/api/capabilities')data={version:'instrumentation-fixture',features:{backgroundDownloads:true,backgroundUploads:true,offlineLibrary:true}};
            else if(path==='/api/images'||path==='/api/albums')data={items:[],cursor:null};
            else if(path==='/api/storage')data={usedBytes:0,limitBytes:9990000000,remainingBytes:9990000000,reserveBytes:0,maxUploadBytes:9990000000};
            else{status=404;data={error:'Unexpected fixture endpoint: '+path};window.__fixtureErrors.push(data.error);}
            return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
          };
          (async()=>{
            await window.VaultOffline.clear();
            await window.VaultOffline.unlock('instrumentation-fixture-password',true);
            await window.VaultOffline.setSettings({auto:false,nativeBackground:false,cover:false});
            window.VaultOffline.lock();
            document.getElementById('password').value='instrumentation-fixture-password';
            document.getElementById('loginForm').requestSubmit();
            window.__fixtureLogin='submitted';
          })().catch(error=>{window.__fixtureErrors.push(String(error));window.__fixtureLogin='failed';});
          return true;
        })()
        """;
}
