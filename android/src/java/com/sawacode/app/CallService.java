package com.sawacode.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Keeps an active call alive when the screen is off or the app is in the background.
 * WebRTC runs inside the WebView, so the process must stay in the foreground; this service shows the
 * required ongoing notification and lets Android treat the app as an active call.
 */
public class CallService extends Service {
    private static final String CHANNEL = "persistlink_call";
    private static final int ID = 7;

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm != null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "المكالمات", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("استمرار المكالمة أثناء إطفاء الشاشة");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_menu_call)
         .setContentTitle("sawa")
         .setContentText("مكالمة نشطة — الصوت والفيديو يعملان")
         .setOngoing(true)
         .setPriority(Notification.PRIORITY_LOW)
         .setCategory(Notification.CATEGORY_CALL);
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(ID, b.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(ID, b.build());
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) { return START_STICKY; }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
