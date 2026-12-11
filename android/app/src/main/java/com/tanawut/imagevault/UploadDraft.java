package com.tanawut.imagevault;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.net.Uri;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

/** Private, origin-scoped references to user-selected originals; never stores passwords, cookies or media bytes. */
final class UploadDraft {
    private static final String STORE="vault-upload-draft";
    private static SharedPreferences prefs(Context c){return c.getSharedPreferences(STORE,Context.MODE_PRIVATE);}
    static final class Entry {
        final String id,origin,album;
        final Uri[] uris;
        final Set<Uri> owned;
        Entry(String id,String origin,String album,Uri[] uris,Set<Uri> owned){
            this.id=id;this.origin=origin;this.album=album;this.uris=uris;this.owned=owned;
        }
    }
    private static Entry read(Context c){
        try {
            JSONObject j=new JSONObject(prefs(c).getString("draft",""));
            JSONArray a=j.getJSONArray("uris"),o=j.getJSONArray("owned");
            if(a.length()<1||a.length()>30)return null;
            Uri[] uris=new Uri[a.length()];Set<Uri> owned=new HashSet<>();
            for(int i=0;i<a.length();i++){uris[i]=Uri.parse(a.getString(i));if(!"content".equals(uris[i].getScheme()))return null;}
            for(int i=0;i<o.length();i++){Uri u=Uri.parse(o.getString(i));if("content".equals(u.getScheme()))owned.add(u);}
            return new Entry(j.getString("id"),j.getString("origin"),j.optString("album",""),uris,owned);
        }catch(Exception e){return null;}
    }
    static synchronized Entry get(Context c,String origin){
        Entry e=read(c);return e!=null&&e.origin.equals(origin)?e:null;
    }
    private static boolean write(Context c,Entry e){
        try {
            JSONArray a=new JSONArray(),o=new JSONArray();
            for(Uri u:e.uris)a.put(u.toString());for(Uri u:e.owned)o.put(u.toString());
            return prefs(c).edit().putString("draft",new JSONObject().put("id",e.id).put("origin",e.origin)
                .put("album",e.album).put("uris",a).put("owned",o).toString()).commit();
        }catch(Exception ex){return false;}
    }
    private static void release(Context c,Set<Uri> uris){
        for(Uri uri:uris)try{c.getContentResolver().releasePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION);}catch(Exception ignored){}
    }
    static synchronized Entry save(Context c,String origin,String album,Uri[] uris){
        if(origin==null||uris==null||uris.length<1||uris.length>30)return null;
        Entry old=read(c);
        Set<Uri> existing=new HashSet<>(),owned=new HashSet<>(),acquired=new HashSet<>();
        for(UriPermission p:c.getContentResolver().getPersistedUriPermissions())if(p.isReadPermission())existing.add(p.getUri());
        try{
            for(Uri u:uris){
                if(u==null||!"content".equals(u.getScheme()))throw new IllegalArgumentException("Invalid document URI");
                if(!existing.contains(u)&&!acquired.contains(u)){
                    c.getContentResolver().takePersistableUriPermission(u,Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    acquired.add(u);
                }
                if(acquired.contains(u)||old!=null&&old.owned.contains(u))owned.add(u);
            }
            Entry next=new Entry(UUID.randomUUID().toString(),origin,album==null?"":album,uris.clone(),owned);
            if(!write(c,next))throw new IllegalStateException("Draft write failed");
            if(old!=null){Set<Uri> unused=new HashSet<>(old.owned);unused.removeAll(owned);release(c,unused);}
            return next;
        }catch(Exception ex){release(c,acquired);return null;}
    }
    static synchronized boolean setAlbum(Context c,String origin,String id,String album){
        Entry e=get(c,origin);
        if(e==null||!e.id.equals(id))return false;
        return write(c,new Entry(e.id,e.origin,album==null?"":album,e.uris,e.owned));
    }
    static synchronized boolean clear(Context c,String origin,String id){
        Entry e=get(c,origin);
        if(e==null||!e.id.equals(id))return false;
        if(!prefs(c).edit().remove("draft").commit())return false;
        release(c,e.owned);return true;
    }
    static synchronized boolean readable(Context c,Entry e){
        Set<Uri> granted=new HashSet<>();
        for(UriPermission p:c.getContentResolver().getPersistedUriPermissions())if(p.isReadPermission())granted.add(p.getUri());
        for(Uri u:e.uris)if(!granted.contains(u))return false;
        return true;
    }
}
