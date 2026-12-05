package com.tanawut.imagevault;

import java.io.IOException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicInteger;

public final class TransferPacerCheck {
    public static void main(String[] args)throws Exception{
        AtomicLong time=new AtomicLong();AtomicInteger rate=new AtomicInteger(15);
        TransferPacer.await(15000,rate::get,time::get,time::addAndGet,()->true);
        if(time.get()!=1000)throw new AssertionError("15 KB/s");
        rate.set(0);long old=time.get();
        TransferPacer.await(100000,rate::get,time::get,time::addAndGet,()->true);
        if(time.get()!=old)throw new AssertionError("unlimited");
        rate.set(10);time.set(0);
        TransferPacer.await(10000,rate::get,time::get,ms->{time.addAndGet(ms);if(time.get()>=500)rate.set(20);},()->true);
        if(time.get()<700||time.get()>800)throw new AssertionError("live cap change "+time.get());
        time.set(0);
        try{TransferPacer.await(10000,()->5,time::get,time::addAndGet,()->time.get()<200);throw new AssertionError("cancel");}
        catch(IOException expected){}
    }
}
