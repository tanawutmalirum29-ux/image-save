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
            .putInt("wifiUp",valid(p.optInt("wifiUp",0),0)).apply();
    }
    static int uploadRate(Context c,boolean wifi){return valid(prefs(c).getInt(wifi?"wifiUp":"mobileUp",wifi?0:15),wifi?0:15);}
}
