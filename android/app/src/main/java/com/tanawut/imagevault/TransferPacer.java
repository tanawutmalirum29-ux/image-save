package com.tanawut.imagevault;

import java.io.IOException;
import java.util.function.BooleanSupplier;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;

/** Pace writes with a monotonic clock. Rate is decimal KB/s; zero means unlimited. */
final class TransferPacer {
    interface Sleeper { void sleep(long millis)throws IOException; }
    static void await(int bytes,IntSupplier rate,LongSupplier clock,Sleeper sleep,BooleanSupplier active)throws IOException{
        double remaining=bytes;long last=clock.getAsLong();
        while(remaining>0){
            if(!active.getAsBoolean())throw new IOException("Paused");
            int cap=rate.getAsInt();if(cap<=0)return;
            long now=clock.getAsLong();remaining-=Math.max(0,now-last)*(double)cap;last=now;
            if(remaining>0)sleep.sleep(Math.min(100,Math.max(1,(long)Math.ceil(remaining/cap))));
        }
        if(!active.getAsBoolean())throw new IOException("Paused");
    }
}
