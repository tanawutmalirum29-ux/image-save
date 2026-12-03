package com.tanawut.imagevault;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import org.json.JSONObject;

/** Non-secret, device-local preferences. Unknown networks use the mobile profile. */
final class TransferPolicy {
    private static SharedPreferences prefs(Context c){return c.getSharedPreferences("vault-transfer",Context.MODE_PRIVATE);}
    static int valid(int n,int fallback){return n>=0&&n<=100000?n:fallback;}
    static boolean wifi(Context c){
        try{ConnectivityManager m=c.getSystemService(ConnectivityManager.class);Network n=m.getActiveNetwork();NetworkCapabilities caps=n==null?null:m.getNetworkCapabilities(n);
            return caps!=null&&caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)&&!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)&&caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        }catch(Exception ignored){return false;}
    }
    static void save(Context c,JSONObject p){
        prefs(c).edit().putInt("mobileUp",valid(p.optInt("mobileUp",15),15))
            .putInt("wifiUp",valid(p.optInt("wifiUp",0),0))
            .putInt("mobileDown",valid(p.optInt("mobileDown",30),30))
            .putInt("wifiDown",valid(p.optInt("wifiDown",0),0))
            .putBoolean("wifiOnly",p.optBoolean("wifiOnly",true))
            .putBoolean("background",p.optBoolean("background",true))
            .putBoolean("auto",p.optBoolean("auto",false))
            .putBoolean("parallel",p.optBoolean("parallel",false)).apply();
    }
    static boolean online(Context c){try{ConnectivityManager m=c.getSystemService(ConnectivityManager.class);Network n=m.getActiveNetwork();NetworkCapabilities caps=n==null?null:m.getNetworkCapabilities(n);return caps!=null&&caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);}catch(Exception ignored){return false;}}
    static int downloadRate(Context c,boolean wifi){return valid(prefs(c).getInt(wifi?"wifiDown":"mobileDown",wifi?0:30),wifi?0:30);}
    static boolean paused(Context c){return prefs(c).getBoolean("downloadPaused",false);}
    static void pause(Context c,boolean value){prefs(c).edit().putBoolean("downloadPaused",value).apply();}
    static String waitReason(Context c,boolean wifi,boolean online,boolean manual){
        SharedPreferences p=prefs(c);
        if(paused(c))return "พักโดยผู้ใช้";
        if(!p.getBoolean("background",true)||(!manual&&!p.getBoolean("auto",false)))return "พักตามการตั้งค่า";
        if(!online)return "รออินเทอร์เน็ต";
        if(p.getBoolean("wifiOnly",true)&&!wifi)return "รอ Wi-Fi";
        if(!p.getBoolean("parallel",false)&&BackgroundUpload.running)return "พักระหว่างอัปโหลด";
        return "";
    }
    static int uploadRate(Context c,boolean wifi){return valid(prefs(c).getInt(wifi?"wifiUp":"mobileUp",wifi?0:15),wifi?0:15);}
}
